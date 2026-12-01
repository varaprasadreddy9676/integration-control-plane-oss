'use strict';

const express = require('express');
const request = require('supertest');

const mockData = {
  getUserByEmail: jest.fn(),
  setUserLastLogin: jest.fn().mockResolvedValue(undefined),
};
const mockAudit = jest.fn().mockResolvedValue(undefined);

jest.mock('../../src/data', () => mockData);
jest.mock('../../src/logger', () => ({ log: jest.fn() }));
jest.mock('../../src/middleware/audit', () => ({ auditAuth: { login: jest.fn(() => mockAudit) } }));
jest.mock('../../src/routes/auth', () => ({
  signAccessToken: jest.fn(() => 'signed-token'),
  buildUserResponse: jest.fn((user) => ({ id: user._id.toString(), email: user.email, role: user.role, orgId: user.orgId, isActive: user.isActive !== false })),
}));

const router = require('../../src/routes/demo-login');
const auth = require('../../src/routes/auth');
const { auditAuth } = require('../../src/middleware/audit');

function app() {
  const instance = express();
  instance.use(express.json());
  instance.use('/demo-login', router);
  return instance;
}

const viewer = { _id: { toString: () => 'user-1' }, email: 'demo@example.com', role: 'VIEWER', orgId: 1, isActive: true };

beforeEach(() => {
  delete process.env.DEMO_VIEWER_EMAIL;
  mockData.getUserByEmail.mockReset();
  mockData.setUserLastLogin.mockClear();
  mockAudit.mockClear();
  auth.signAccessToken.mockClear();
  router._attempts.clear();
});

describe('demo login route', () => {
  test('is disabled without the configured email', async () => {
    const server = app();
    expect((await request(server).get('/demo-login')).body).toEqual({ enabled: false });
    expect((await request(server).post('/demo-login')).status).toBe(404);
  });

  test.each([
    ['non-VIEWER', { ...viewer, role: 'ORG_ADMIN' }],
    ['inactive', { ...viewer, isActive: false }],
    ['without an org', { ...viewer, orgId: null }],
  ])('refuses configured user who is %s', async (_label, user) => {
    process.env.DEMO_VIEWER_EMAIL = viewer.email;
    mockData.getUserByEmail.mockResolvedValue(user);
    expect((await request(app()).post('/demo-login')).status).toBe(403);
  });

  test('returns 404 when the configured account is missing', async () => {
    process.env.DEMO_VIEWER_EMAIL = viewer.email;
    mockData.getUserByEmail.mockResolvedValue(null);
    expect((await request(app()).post('/demo-login')).status).toBe(404);
  });

  test('ignores request email, returns login response plus demo flag and audits the method', async () => {
    process.env.DEMO_VIEWER_EMAIL = ` ${viewer.email.toUpperCase()} `;
    mockData.getUserByEmail.mockResolvedValue(viewer);
    const response = await request(app()).post('/demo-login').send({ email: 'attacker@example.com' });
    expect(mockData.getUserByEmail).toHaveBeenCalledWith(viewer.email);
    expect(response.body).toEqual({
      accessToken: 'signed-token',
      user: { id: 'user-1', email: viewer.email, role: 'VIEWER', orgId: 1, isActive: true, isDemo: true },
    });
    expect(auth.signAccessToken).toHaveBeenCalledWith({ sub: 'user-1', email: viewer.email, role: 'VIEWER', orgId: 1 });
    expect(auditAuth.login).toHaveBeenCalledWith(true, viewer, null, { method: 'demo' });
    expect(mockAudit).toHaveBeenCalled();
  });

  test('limits each IP to 20 requests per minute', async () => {
    process.env.DEMO_VIEWER_EMAIL = viewer.email;
    mockData.getUserByEmail.mockResolvedValue(viewer);
    const server = app();
    for (let index = 0; index < 20; index += 1) expect((await request(server).post('/demo-login')).status).toBe(200);
    expect((await request(server).post('/demo-login')).status).toBe(429);
  });
});
