'use strict';

const express = require('express');
const request = require('supertest');

const mockIntegrationCollection = {
  updateOne: jest.fn(),
  findOne: jest.fn(),
  find: jest.fn(),
};

const mockAdminAuditCollection = {
  insertOne: jest.fn(),
};

const mockDb = {
  collection: jest.fn((name) => {
    if (name === 'integration_configs') return mockIntegrationCollection;
    if (name === 'admin_audit') return mockAdminAuditCollection;
    return {
      find: jest.fn(() => ({
        toArray: jest.fn().mockResolvedValue([]),
      })),
      updateMany: jest.fn().mockResolvedValue({ matchedCount: 0, modifiedCount: 0 }),
      insertOne: jest.fn().mockResolvedValue({ acknowledged: true }),
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
      aggregate: jest.fn(() => ({
        toArray: jest.fn().mockResolvedValue([]),
      })),
      countDocuments: jest.fn().mockResolvedValue(0),
    };
  }),
};

jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn().mockResolvedValue(mockDb),
  isConnected: jest.fn(() => true),
  toObjectId: jest.fn((id) => (id ? { toString: () => String(id) } : null)),
}));

jest.mock('../../src/db', () => ({
  isConfigured: jest.fn(() => false),
  ping: jest.fn(async () => false),
}));

jest.mock('../../src/data/store', () => ({
  initStore: jest.fn(async () => {}),
  getTenant: jest.fn(() => null),
  findTenantByChildRid: jest.fn(() => null),
}));

jest.mock('../../src/logger', () => ({
  log: jest.fn(),
  logError: jest.fn(),
  requestLogger: (_req, _res, next) => next(),
  setDb: jest.fn(),
  closeLogStreams: jest.fn(),
}));

jest.mock('../../src/config', () => ({
  api: { basePrefix: '/api/v1' },
  security: { jwtSecret: 'test-secret', apiKey: 'test-api-key' },
  frontendUrl: 'http://localhost:5174',
  dailyReports: { apiKey: 'test-api-key' },
  worker: {},
}));

jest.mock('../../src/middleware/rate-limit', () => (_req, _res, next) => next());
jest.mock('../../src/middleware/request-id', () => (req, _res, next) => {
  req.id = 'req-test-id';
  next();
});

jest.mock('../../src/middleware/rate-limiter', () => ({
  getRateLimitStatus: jest.fn(async () => null),
  resetRateLimit: jest.fn(async () => ({})),
}));

jest.mock('../../src/services/memory-monitor', () => ({
  MemoryMonitor: jest.fn().mockImplementation(() => ({
    forceGC: jest.fn(() => null),
  })),
}));

const mockAuditConfig = {
  rateLimitBulkApplied: jest.fn(async () => {}),
  rateLimitUpdated: jest.fn(async () => {}),
};

jest.mock('../../src/middleware/audit', () => ({
  auditUser: { created: jest.fn(), updated: jest.fn(), deleted: jest.fn() },
  auditOrg: { created: jest.fn(), updated: jest.fn(), deleted: jest.fn() },
  auditConfig: mockAuditConfig,
  auditAdmin: { passwordChanged: jest.fn() },
  auditData: { exported: jest.fn(async () => {}) },
}));

jest.mock('../../src/data', () => ({
  listUsers: jest.fn(async () => ({ users: [], total: 0 })),
  getUserById: jest.fn(async () => null),
  getSystemConfig: jest.fn(async () => null),
  updateSystemConfig: jest.fn(async () => ({})),
}));

function buildApp(userOverride = { id: 'admin-1', role: 'SUPER_ADMIN', orgId: null }) {
  const app = express();
  app.use(express.json());

  if (userOverride) {
    app.use((req, _res, next) => {
      req.user = userOverride;
      next();
    });
  }

  const adminRouter = require('../../src/routes/admin');
  const errorHandler = require('../../src/middleware/error-handler');

  app.use('/api/v1/admin', adminRouter);
  app.use(errorHandler);
  return app;
}

const id = (value) => ({ toString: () => value });
const given = (...docs) =>
  mockIntegrationCollection.find.mockReturnValue({ toArray: jest.fn().mockResolvedValue(docs) });
const writes = () => mockIntegrationCollection.updateOne.mock.calls.map(([, update]) => update.$set);

describe('Admin Rate Limits Routes', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    mockIntegrationCollection.updateOne.mockReset().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
    mockIntegrationCollection.findOne.mockReset();
    mockIntegrationCollection.find.mockReset();
  });

  it('bulk disable reaches the limit each kind of traffic uses and keeps the other values', async () => {
    given(
      { _id: id('out'), orgId: 1, direction: 'OUTBOUND', rateLimits: null },
      {
        _id: id('in'),
        orgId: 2,
        direction: 'INBOUND',
        rateLimits: { enabled: false, maxRequests: 1, windowSeconds: 1 },
        requestPolicy: {
          allowedIpCidrs: ['10.0.0.0/8'],
          rateLimit: { enabled: true, maxRequests: 7, windowSeconds: 30 },
        },
      }
    );
    const res = await request(buildApp()).post('/api/v1/admin/rate-limits/bulk-apply').send({
      filters: { enabled: true },
      rateLimits: { enabled: false },
      mode: 'merge',
      confirmAll: true,
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ matched: 2, modified: 2, organizations: 2, mode: 'merge' });
    const [outbound, inbound] = writes();
    expect(outbound.rateLimits).toEqual({ enabled: false, maxRequests: 100, windowSeconds: 60 });
    expect(outbound).not.toHaveProperty(['requestPolicy.rateLimit']);
    const off = { enabled: false, maxRequests: 7, windowSeconds: 30 };
    expect(inbound).toMatchObject({ rateLimits: off, 'requestPolicy.rateLimit': off });
    expect(inbound).not.toHaveProperty('requestPolicy');
    expect(mockAuditConfig.rateLimitBulkApplied).toHaveBeenCalledWith(expect.anything(), ['out', 'in'], {
      enabled: false,
    });
  });

  it.each([
    ['/rate-limits/bulk-apply', { rateLimits: { enabled: true } }],
    ['/rate-limits/bulk-reset', {}],
    ['/request-policies/bulk-apply', { requestPolicy: { rateLimit: { enabled: true } } }],
  ])('%s refuses to reach every organization unless told to', async (path, body) => {
    const app = buildApp();
    for (const filters of [{}, { enabled: true }, { orgId: 'abc' }]) {
      const res = await request(app).post(`/api/v1/admin${path}`).send({ ...body, filters });
      expect(res.status).toBe(400);
    }
    expect(mockIntegrationCollection.find).not.toHaveBeenCalled();
  });

  it('changes the limit an inbound integration is really checked against', async () => {
    const stored = {
      _id: id('in'),
      orgId: 2,
      direction: 'INBOUND',
      requestPolicy: { rateLimit: { enabled: false, maxRequests: 5, windowSeconds: 10 } },
    };
    mockIntegrationCollection.findOne.mockResolvedValue(stored);
    const res = await request(buildApp())
      .patch('/api/v1/admin/rate-limits/in')
      .send({ rateLimits: { enabled: true } });
    const next = { enabled: true, maxRequests: 5, windowSeconds: 10 };
    expect(res.body.rateLimits).toEqual(next);

    const { getEffectiveRequestPolicy } = require('../../src/services/request-policy');
    const [saved] = writes();
    const after = {
      ...stored,
      rateLimits: saved.rateLimits,
      requestPolicy: { ...stored.requestPolicy, rateLimit: saved['requestPolicy.rateLimit'] },
    };
    expect(getEffectiveRequestPolicy(after).rateLimit).toEqual(next);
  });

  describe('request policy', () => {
    const inbound = {
      _id: id('in'),
      orgId: 2,
      direction: 'INBOUND',
      requestPolicy: {
        allowedIpCidrs: ['10.0.0.0/8'],
        allowedBrowserOrigins: ['https://portal.example.test'],
        rateLimit: { enabled: false, maxRequests: 5, windowSeconds: 10 },
      },
    };
    const apply = (requestPolicy, mode = 'override') =>
      request(buildApp())
        .post('/api/v1/admin/request-policies/bulk-apply')
        .send({ requestPolicy, mode, filters: { orgId: 2 } });

    it.each(['override', 'merge'])('leaves allowlists that were not sent alone (%s)', async (mode) => {
      given(inbound);
      const res = await apply({ rateLimit: { enabled: true, maxRequests: 9, windowSeconds: 60 } }, mode);
      expect(res.status).toBe(200);
      expect(writes()[0].requestPolicy).toEqual({
        ...inbound.requestPolicy,
        rateLimit: { enabled: true, maxRequests: 9, windowSeconds: 60 },
      });
      expect(mockAuditConfig.rateLimitBulkApplied).toHaveBeenCalledTimes(1);
    });

    it('clears an allowlist only for an explicit empty list', async () => {
      given(inbound);
      await apply({ allowedIpCidrs: [] });
      expect(writes()[0].requestPolicy).toEqual({ ...inbound.requestPolicy, allowedIpCidrs: [] });
    });

    it.each([[['not-an-ip']], [['']]])('refuses %j instead of opening the integration to everyone', async (list) => {
      given(inbound);
      expect((await apply({ allowedIpCidrs: list })).status).toBe(400);
      expect(mockIntegrationCollection.updateOne).not.toHaveBeenCalled();
    });
  });
});
