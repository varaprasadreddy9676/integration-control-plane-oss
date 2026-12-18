'use strict';

// Characterisation (issue #14): POST /logs/:id/replay (backend/src/routes/logs.js ~493-508).
// Mock preamble mirrors routes-logs.test.js. KNOWN BUG: #17 (replay tells the truth).

const express = require('express');
const request = require('supertest');

const mockCollection = {
  find: jest.fn().mockReturnValue({
    hint: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    toArray: jest.fn().mockResolvedValue([]),
  }),
  findOne: jest.fn().mockResolvedValue(null),
  insertOne: jest.fn().mockResolvedValue({ insertedId: 'x' }),
  updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1, matchedCount: 1 }),
  updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
  countDocuments: jest.fn().mockResolvedValue(1),
  distinct: jest.fn().mockResolvedValue([]),
  aggregate: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
  createIndex: jest.fn().mockResolvedValue('ok'),
};
const mockDb = { collection: jest.fn().mockReturnValue(mockCollection) };

jest.mock('../../src/mongodb', () => ({
  connect: jest.fn().mockResolvedValue(undefined),
  getDb: jest.fn().mockReturnValue(mockDb),
  getDbSafe: jest.fn().mockResolvedValue(mockDb),
  isConnected: jest.fn().mockReturnValue(true),
  toObjectId: jest.fn((id) => (id ? { toString: () => String(id), _bsontype: 'ObjectId' } : null)),
  ObjectId: class MockObjectId {
    constructor(id) { this.id = id; }
    toString() { return String(this.id); }
  },
}));
jest.mock('../../src/db', () => ({ isConfigured: jest.fn().mockReturnValue(false), ping: jest.fn().mockResolvedValue(false) }));
jest.mock('../../src/data/store', () => ({
  initStore: jest.fn().mockResolvedValue(undefined),
  getTenant: jest.fn().mockReturnValue(null),
  findTenantByChildRid: jest.fn().mockReturnValue(null),
}));
jest.mock('../../src/logger', () => ({
  log: jest.fn(), logError: jest.fn(), requestLogger: (_req, _res, next) => next(), setDb: jest.fn(), closeLogStreams: jest.fn(),
}));
jest.mock('../../src/config', () => ({
  api: { basePrefix: '/api/v1' },
  security: { jwtSecret: 'test-secret', jwtExpiresIn: '12h', apiKey: 'test-api-key-xyz' },
  worker: {},
  sending: { paused: false },
}));
jest.mock('../../src/middleware/rate-limit', () => (_req, _res, next) => next());
jest.mock('../../src/middleware/request-id', () => (req, _res, next) => { req.id = 'req-test-id'; next(); });
jest.mock('../../src/data/delivery-follow-ups', () => ({ getStats: jest.fn() }));
jest.mock('../../src/processor/retry-handler', () => ({ replayEvent: jest.fn() }));

const failedLog = {
  _id: { toString: () => 'log-id-1' },
  orgId: 1,
  integrationConfigId: { toString: () => 'integration-id-1' },
  integrationName: 'Partner webhook',
  eventType: 'ORDER_SHIPPED',
  direction: 'OUTBOUND',
  triggerType: 'EVENT',
  status: 'FAILED',
  responseStatus: 503,
  attemptCount: 3,
  createdAt: new Date(),
  targetUrl: 'https://partner.example.test/hooks',
  httpMethod: 'POST',
  originalPayload: { orderId: 'order-1' },
};
const integrationDoc = {
  _id: { toString: () => 'integration-id-1' },
  name: 'Partner webhook',
  orgId: 1,
  eventType: 'ORDER_SHIPPED',
  direction: 'OUTBOUND',
  isActive: true,
  targetUrl: 'https://partner.example.test/hooks',
  httpMethod: 'POST',
};

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 'user-1', role: 'ORG_ADMIN', orgId: 1 };
    req.orgId = 1;
    req.entityParentRid = 1;
    next();
  });
  app.use('/api/v1/logs', require('../../src/routes/logs'));
  app.use(require('../../src/middleware/error-handler'));
  return app;
}

describe('characterisation: POST /logs/:id/replay', () => {
  const { replayEvent } = require('../../src/processor/retry-handler');

  beforeEach(() => {
    jest.clearAllMocks();
    mockDb.collection.mockImplementation((name) => {
      if (name === 'execution_logs') return { ...mockCollection, findOne: jest.fn().mockResolvedValue(failedLog) };
      if (name === 'integration_configs') return { ...mockCollection, findOne: jest.fn().mockResolvedValue(integrationDoc) };
      if (name === 'delivery_attempts') {
        return { find: jest.fn().mockReturnValue({ sort: jest.fn().mockReturnThis(), toArray: jest.fn().mockResolvedValue([]) }) };
      }
      return mockCollection;
    });
  });

  it('current: answers status "queued" even though replayEvent resolved a failed delivery', async () => {
    replayEvent.mockResolvedValue({ success: false, result: 'FAILED', logId: 'log-id-1' });
    const res = await request(buildApp()).post('/api/v1/logs/log-id-1/replay').send({});
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('queued');
    expect(replayEvent).toHaveBeenCalled();
  });

  // KNOWN BUG: #17. The route should report what happened, or an operation id to check.
  test.failing('should not say "queued" when the replay failed', async () => {
    replayEvent.mockResolvedValue({ success: false, result: 'FAILED', logId: 'log-id-1' });
    const res = await request(buildApp()).post('/api/v1/logs/log-id-1/replay').send({});
    expect(res.body.status).not.toBe('queued');
  });

  // Issue #16: a delivery whose destination cannot be identified is refused, with the reason.
  it('answers 409 with the reason when the destination cannot be identified', async () => {
    const { DestinationChangedError } = require('../../src/processor/resolve-destination');
    replayEvent.mockRejectedValue(new DestinationChangedError('Destination changed since this delivery: review before sending'));
    const res = await request(buildApp()).post('/api/v1/logs/log-id-1/replay').send({});
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'DESTINATION_CHANGED', error: 'Destination changed since this delivery: review before sending' });
  });
});
