'use strict';

const express = require('express');
const request = require('supertest');

const mockData = {
  getUserByEmail: jest.fn(async () => null),
  getUserById: jest.fn(),
  createUser: jest.fn(async (user) => ({ _id: 'new', ...user })),
  updateUser: jest.fn(async (id, updates) => ({ _id: id, ...updates })),
  listUsers: jest.fn(async () => ({ users: [], total: 2 })),
  refreshMysqlAvailability: jest.fn(async () => {}),
};
const mockSystemConfig = {
  getSystemConfig: jest.fn(),
  getMysqlPoolConfig: jest.fn(async () => null),
  upsertMysqlPoolConfig: jest.fn(async () => {}),
};
const mockDbModule = { reinitPool: jest.fn(), closePool: jest.fn(async () => {}) };
const mockConfig = { api: {}, security: {}, worker: {}, db: {} };
const mockConnection = { query: jest.fn(async () => {}), release: jest.fn() };
const mockCreatePool = jest.fn();
const mockSyncAdapters = jest.fn(async () => {});

jest.mock('../../src/data', () => mockData);
jest.mock('../../src/data/system-config', () => mockSystemConfig);
jest.mock('../../src/db', () => mockDbModule);
jest.mock('../../src/config', () => mockConfig);
jest.mock('mysql2/promise', () => ({ createPool: mockCreatePool }));
jest.mock('../../src/processor/delivery-worker-manager', () => ({
  getDeliveryWorkerManager: () => ({ _syncAdapters: mockSyncAdapters }),
}));
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn(), isConnected: jest.fn(() => true), toObjectId: jest.fn() }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/middleware/rate-limiter', () => ({ resetRateLimit: jest.fn(), checkRateLimit: jest.fn() }));
jest.mock('../../src/services/memory-monitor', () => ({ MemoryMonitor: jest.fn() }));
jest.mock('../../src/middleware/auth', () => ({ requireRole: () => (_req, _res, next) => next() }));
jest.mock('../../src/middleware/audit', () => ({
  auditUser: { created: jest.fn(), updated: jest.fn() },
  auditOrg: {},
  auditConfig: { systemConfigUpdated: jest.fn() },
  auditAdmin: {},
  auditData: {},
}));

let actorRole;
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { id: 'me', role: actorRole };
  next();
});
app.use('/admin', require('../../src/routes/admin'));
app.use(require('../../src/middleware/error-handler'));

beforeEach(() => {
  jest.clearAllMocks();
  actorRole = 'SUPER_ADMIN';
});

describe('users that work across every organization', () => {
  const person = { email: 'pat@example.test', password: 'Made-up-value-1' };

  it('creates an Admin without an organization', async () => {
    const res = await request(app).post('/admin/users').send({ ...person, role: 'ADMIN' });
    expect(res.status).toBe(201);
    expect(mockData.createUser).toHaveBeenCalledWith(expect.objectContaining({ role: 'ADMIN', orgId: null }));
  });

  it.each(['VIEWER', 'INTEGRATION_EDITOR', 'ORG_ADMIN'])('still needs an organization for %s', async (role) => {
    expect((await request(app).post('/admin/users').send({ ...person, role })).status).toBe(400);
    expect((await request(app).post('/admin/users').send({ ...person, role, orgId: 3 })).status).toBe(201);
  });

  it('refuses a weak password when an admin creates a user', async () => {
    const res = await request(app).post('/admin/users').send({ ...person, password: 'short', role: 'ADMIN' });
    expect(res.status).toBe(400);
    expect(mockData.createUser).not.toHaveBeenCalled();
  });

  it('edits an Admin without an organization, and clears it when someone becomes one', async () => {
    mockData.getUserById.mockResolvedValue({ _id: 'a', role: 'ADMIN', orgId: null });
    expect((await request(app).put('/admin/users/a').send({ email: 'new@example.test' })).status).toBe(200);

    mockData.getUserById.mockResolvedValue({ _id: 'b', role: 'ORG_ADMIN', orgId: 4 });
    expect((await request(app).put('/admin/users/b').send({ role: 'ADMIN' })).status).toBe(200);
    expect(mockData.updateUser).toHaveBeenLastCalledWith('b', { role: 'ADMIN', orgId: null });
    // Back to one organization needs that organization.
    mockData.getUserById.mockResolvedValue({ _id: 'b', role: 'ADMIN', orgId: null });
    expect((await request(app).put('/admin/users/b').send({ role: 'VIEWER' })).status).toBe(400);
  });

  it('lets only a super admin hand out the Admin role', async () => {
    actorRole = 'ADMIN';
    expect((await request(app).post('/admin/users').send({ ...person, role: 'ADMIN' })).status).toBe(403);
    mockData.getUserById.mockResolvedValue({ _id: 'b', role: 'ORG_ADMIN', orgId: 4 });
    expect((await request(app).put('/admin/users/b').send({ role: 'ADMIN' })).status).toBe(403);
    expect(mockData.updateUser).not.toHaveBeenCalled();
  });
});

describe('shared MySQL connection', () => {
  const saved = { host: 'old.example.test', port: 3306, user: 'app', password: 'old-made-up', database: 'main' };
  const next = { host: 'new.example.test', port: 3306, user: 'app', password: 'new-made-up', database: 'main' };
  const put = (body) => request(app).put('/admin/mysql-pool').send(body);

  beforeEach(() => {
    mockConfig.db = { ...saved };
    mockSystemConfig.getSystemConfig.mockResolvedValue({ db: saved });
    mockDbModule.reinitPool.mockReset().mockResolvedValue({ success: true });
    mockCreatePool.mockReset().mockReturnValue({ getConnection: async () => mockConnection, end: async () => {} });
  });

  it('tests, switches, then stores', async () => {
    expect((await put(next)).status).toBe(200);
    expect(mockCreatePool).toHaveBeenCalledWith(expect.objectContaining({ host: next.host }));
    expect(mockDbModule.reinitPool).toHaveBeenCalledWith(next);
    expect(mockSystemConfig.upsertMysqlPoolConfig).toHaveBeenCalledWith(next);
  });

  it('touches nothing when the new details do not work', async () => {
    mockCreatePool.mockReturnValue({
      getConnection: async () => {
        throw new Error('no answer');
      },
      end: async () => {},
    });
    const res = await put(next);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/old connection is still used/);
    expect(mockDbModule.reinitPool).not.toHaveBeenCalled();
    expect(mockSystemConfig.upsertMysqlPoolConfig).not.toHaveBeenCalled();
  });

  it('goes back to the old connection when the switch or the save fails', async () => {
    mockDbModule.reinitPool.mockResolvedValueOnce({ success: false, error: 'lost' });
    expect((await put(next)).status).toBe(400);
    expect(mockDbModule.reinitPool).toHaveBeenLastCalledWith(saved);
    expect(mockSystemConfig.upsertMysqlPoolConfig).not.toHaveBeenCalled();

    mockSystemConfig.upsertMysqlPoolConfig.mockRejectedValueOnce(new Error('store is down'));
    expect((await put(next)).status).toBe(500);
    expect(mockDbModule.reinitPool).toHaveBeenLastCalledWith(saved);
  });

  it('uses the saved password for the same login only', async () => {
    const { password: _password, ...sameLogin } = saved;
    expect((await put({ ...sameLogin, connectionLimit: 5 })).status).toBe(200);
    expect(mockSystemConfig.upsertMysqlPoolConfig).toHaveBeenCalledWith({ ...saved, connectionLimit: 5 });

    mockCreatePool.mockClear();
    for (const change of [{ host: 'other.example.test' }, { port: 3307 }, { user: 'other' }]) {
      expect((await put({ ...sameLogin, ...change })).status).toBe(400);
      const test = await request(app).post('/admin/mysql-pool/test').send({ ...sameLogin, ...change });
      expect(test.status).toBe(400);
    }
    expect(mockCreatePool).not.toHaveBeenCalled();
  });
});
