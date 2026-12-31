'use strict';

const express = require('express');
const request = require('supertest');

const passwordLinks = [];
const users = new Map();
const config = {
  frontendUrl: 'https://console.example.test/',
  communicationServiceUrl: 'https://mail.example.test',
  sending: { paused: false },
  security: { jwtSecret: 'test-secret', jwtExpiresIn: '12h' },
};

function matches(document, query) {
  return Object.entries(query).every(([key, expected]) => {
    const actual = document[key];
    if (expected && typeof expected === 'object' && expected.$gt) return actual > expected.$gt;
    return actual === expected;
  });
}

const passwordLinkCollection = {
  deleteMany: jest.fn(async (query) => {
    const before = passwordLinks.length;
    for (let index = passwordLinks.length - 1; index >= 0; index -= 1) {
      if (matches(passwordLinks[index], query)) passwordLinks.splice(index, 1);
    }
    return { deletedCount: before - passwordLinks.length };
  }),
  insertOne: jest.fn(async (document) => {
    passwordLinks.push({ ...document });
    return { insertedId: `link-${passwordLinks.length}` };
  }),
  findOne: jest.fn(async (query) => passwordLinks.find((document) => matches(document, query)) || null),
  findOneAndDelete: jest.fn(async (query) => {
    const index = passwordLinks.findIndex((document) => matches(document, query));
    if (index === -1) return { value: null };
    return { value: passwordLinks.splice(index, 1)[0] };
  }),
};

const mockDb = {
  collection: jest.fn((name) => name === 'password_links' ? passwordLinkCollection : {
    findOne: jest.fn().mockResolvedValue(null),
  }),
};

const mockData = {
  getUserByEmail: jest.fn(),
  getUserById: jest.fn(),
  createUser: jest.fn(),
  updateUser: jest.fn(),
};

const mockEmailService = {
  isConfigured: true,
  initialize: jest.fn(),
  sendEmail: jest.fn().mockResolvedValue({ success: true }),
};

jest.mock('../../src/config', () => config);
jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn().mockResolvedValue(mockDb),
  toObjectId: jest.fn((id) => id && ({ toString: () => String(id) })),
}));
jest.mock('../../src/data', () => mockData);
jest.mock('../../src/services/email-service', () => mockEmailService);
jest.mock('../../src/services/notifications/communication-service', () => ({
  COMMUNICATION_SERVICE_URL: 'https://mail.example.test',
}));
jest.mock('../../src/services/notifications/integration-mailer', () => ({
  isIntegrationMailConfigured: jest.fn(() => false),
}));
jest.mock('../../src/logger', () => ({
  log: jest.fn(),
  logError: jest.fn(),
}));
jest.mock('../../src/middleware/audit', () => ({
  auditAuth: {
    login: jest.fn().mockReturnValue(jest.fn().mockResolvedValue(undefined)),
    ssoLogin: jest.fn().mockReturnValue(jest.fn().mockResolvedValue(undefined)),
    passwordSet: jest.fn().mockResolvedValue(undefined),
  },
  auditAdmin: {
    passwordChanged: jest.fn().mockResolvedValue(undefined),
    passwordReset: jest.fn().mockResolvedValue(undefined),
    userCreated: jest.fn().mockReturnValue(jest.fn().mockResolvedValue(undefined)),
    userUpdated: jest.fn().mockReturnValue(jest.fn().mockResolvedValue(undefined)),
  },
  auditUser: {
    created: jest.fn().mockResolvedValue(undefined),
    updated: jest.fn().mockResolvedValue(undefined),
    deleted: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('../../src/middleware/auth', () => {
  const middleware = (req, _res, next) => {
    req.user = { id: 'admin-id', role: 'SUPER_ADMIN', orgId: 1 };
    next();
  };
  middleware.requireRole = () => middleware;
  return middleware;
});
jest.mock('../../src/middleware/rate-limit', () => (_req, _res, next) => next());
jest.mock('../../src/middleware/rate-limiter', () => ({ resetRateLimit: jest.fn() }));
jest.mock('../../src/services/memory-monitor', () => ({ MemoryMonitor: jest.fn() }));

function user(id = 'user-1', overrides = {}) {
  return {
    _id: { toString: () => id },
    email: `${id}@example.test`,
    name: 'A <b> User',
    role: 'ORG_USER',
    orgId: 1,
    isActive: true,
    passwordHash: '$2b$10$old-password-hash',
    ...overrides,
  };
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/auth', require('../../src/routes/auth'));
  app.use('/api/v1/admin', require('../../src/routes/admin'));
  app.use(require('../../src/middleware/error-handler'));
  return app;
}

function tokenFromLastEmail() {
  const html = mockEmailService.sendEmail.mock.calls.at(-1)[0].html;
  return html.match(/#token=([^"&<]+)/)[1];
}

beforeEach(() => {
  passwordLinks.length = 0;
  users.clear();
  config.frontendUrl = 'https://console.example.test/';
  config.sending.paused = false;
  mockEmailService.isConfigured = true;
  mockEmailService.sendEmail.mockReset().mockResolvedValue({ success: true });
  mockData.createUser.mockClear();
  mockData.updateUser.mockClear();
  mockData.getUserByEmail.mockImplementation(async (email) => users.get(String(email).trim().toLowerCase()) || null);
  mockData.getUserById.mockImplementation(async (id) => users.get(String(id)) || users.values().next().value || null);
  mockData.createUser.mockImplementation(async (created) => {
    const createdUser = user(`user-${users.size + 1}`, created);
    users.set(createdUser.email, createdUser);
    return createdUser;
  });
  mockData.updateUser.mockImplementation(async (id, updates) => {
    const existing = users.get(String(id)) || users.values().next().value;
    if (existing) Object.assign(existing, updates);
    return existing;
  });
});

describe('account email flows', () => {
  it('is off when no way to send mail has been configured', async () => {
    const configured = config.communicationServiceUrl;
    config.communicationServiceUrl = '';
    expect((await request(buildApp()).get('/api/v1/auth/password-emails')).body).toEqual({ enabled: false });
    config.communicationServiceUrl = configured;
  });

  it('reports whether password emails are enabled', async () => {
    const app = buildApp();
    expect((await request(app).get('/api/v1/auth/password-emails')).body).toEqual({ enabled: true });
    config.sending.paused = true;
    expect((await request(app).get('/api/v1/auth/password-emails')).body).toEqual({ enabled: false });
  });

  it('returns the same forgot-password response for an unknown email and sends nothing', async () => {
    const response = await request(buildApp()).post('/api/v1/auth/forgot-password').send({ email: 'unknown@example.test' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ message: 'If an account exists for that address, we have emailed a link.' });
    expect(mockEmailService.sendEmail).not.toHaveBeenCalled();
  });

  it('does not email a disabled user', async () => {
    const inactive = user('inactive', { email: 'inactive@example.test', isActive: false });
    users.set(inactive.email, inactive);

    const response = await request(buildApp()).post('/api/v1/auth/forgot-password').send({ email: inactive.email });

    expect(response.status).toBe(200);
    expect(mockEmailService.sendEmail).not.toHaveBeenCalled();
  });

  it('uses a link once and rejects it after consumption', async () => {
    const account = user();
    users.set(account.email, account);
    const app = buildApp();
    await require('../../src/services/account-emails').sendPasswordLink(account, 'reset');
    const token = tokenFromLastEmail();

    expect((await request(app).post('/api/v1/auth/set-password').send({ token, password: 'StrongPassword1!' })).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/set-password').send({ token, password: 'StrongPassword2!' })).body.code).toBe('LINK_INVALID');
  });

  it('rejects an expired link', async () => {
    const account = user();
    users.set(account.email, account);
    await require('../../src/services/account-emails').sendPasswordLink(account, 'reset');
    const token = tokenFromLastEmail();
    passwordLinks[0].expiresAt = new Date(Date.now() - 1);

    const response = await request(buildApp()).post('/api/v1/auth/set-password').send({ token, password: 'StrongPassword1!' });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('LINK_INVALID');
  });

  it('keeps a link usable when the password is weak', async () => {
    const account = user();
    users.set(account.email, account);
    await require('../../src/services/account-emails').sendPasswordLink(account, 'reset');
    const token = tokenFromLastEmail();

    const response = await request(buildApp()).post('/api/v1/auth/set-password').send({ token, password: 'weak' });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/12 and 128 characters/);
    expect(passwordLinks).toHaveLength(1);
  });

  it('cancels an earlier link and stores only its hash', async () => {
    const account = user();
    users.set(account.email, account);
    const service = require('../../src/services/account-emails');
    await service.sendPasswordLink(account, 'invite');
    const oldToken = tokenFromLastEmail();
    await service.sendPasswordLink(account, 'reset');
    const newToken = tokenFromLastEmail();

    expect(passwordLinks).toHaveLength(1);
    expect(passwordLinks[0].tokenHash).not.toBe(oldToken);
    expect(passwordLinks[0].tokenHash).not.toBe(newToken);
    expect(passwordLinks[0].tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(passwordLinks)).not.toContain(newToken);
  });

  it('creates an invited admin user without a password', async () => {
    const response = await request(buildApp()).post('/api/v1/admin/users').send({
      email: 'invite@example.test',
      role: 'ORG_USER',
      orgId: 1,
      sendInvite: true,
    });

    expect(response.status).toBe(201);
    expect(response.body.inviteSent).toBe(true);
    expect(mockData.createUser).toHaveBeenCalledWith(expect.objectContaining({ passwordHash: expect.stringMatching(/^\$2[abiy]\$/) }));
  });

  it('does not create an invited user when account email is unavailable', async () => {
    config.frontendUrl = '';

    const response = await request(buildApp()).post('/api/v1/admin/users').send({
      email: 'invite@example.test',
      role: 'ORG_USER',
      orgId: 1,
      sendInvite: true,
    });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('EMAIL_NOT_AVAILABLE');
    expect(mockData.createUser).not.toHaveBeenCalled();
  });

  it('sends an admin reset link without changing the password', async () => {
    const account = user('reset-user', { email: 'reset@example.test', passwordHash: 'keep-this-hash' });
    users.set(account.email, account);

    const response = await request(buildApp()).post('/api/v1/admin/users/reset-user/reset-password').send({ sendLink: true });

    expect(response.status).toBe(200);
    expect(response.body.linkSent).toBe(true);
    expect(mockData.updateUser).not.toHaveBeenCalled();
    expect(account.passwordHash).toBe('keep-this-hash');
  });
});
