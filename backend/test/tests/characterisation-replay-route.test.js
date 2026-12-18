'use strict';

// POST /logs/:id/replay (backend/src/routes/logs.js). First written as a characterisation test
// in #14; issue #17 made the answer true: the real result, an operation id, no "queued".
// Mock preamble mirrors routes-logs.test.js.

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
const mockOps = new Map();
jest.mock('../../src/data/replay-operations', () => {
  const real = jest.requireActual('../../src/data/replay-operations');
  return {
    ...real,
    beginReplay: jest.fn(async (orgId, logId, key) => {
      if (!key) return { started: true, tracked: false, operationId: 'op_untracked' };
      const id = `${orgId}:${logId}:${key}`;
      if (mockOps.has(id)) return { started: false, operationId: mockOps.get(id).operationId, state: mockOps.get(id).state, ...(mockOps.get(id).response ? { response: mockOps.get(id).response } : {}) };
      mockOps.set(id, { operationId: `op_${mockOps.size + 1}`, state: 'running' });
      return { started: true, tracked: true, operationId: mockOps.get(id).operationId };
    }),
    completeReplay: jest.fn(async (orgId, logId, key, response) => { if (key) Object.assign(mockOps.get(`${orgId}:${logId}:${key}`), { state: 'done', response }); }),
    abandonReplay: jest.fn(async (orgId, logId, key) => { mockOps.delete(`${orgId}:${logId}:${key}`); }),
  };
});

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

describe('POST /logs/:id/replay', () => {
  const { replayEvent } = require('../../src/processor/retry-handler');

  beforeEach(() => {
    jest.clearAllMocks();
    mockOps.clear();
    mockDb.collection.mockImplementation((name) => {
      if (name === 'execution_logs') return { ...mockCollection, findOne: jest.fn().mockResolvedValue(failedLog) };
      if (name === 'integration_configs') return { ...mockCollection, findOne: jest.fn().mockResolvedValue(integrationDoc) };
      if (name === 'delivery_attempts') {
        return { find: jest.fn().mockReturnValue({ sort: jest.fn().mockReturnThis(), toArray: jest.fn().mockResolvedValue([]) }) };
      }
      return mockCollection;
    });
  });

  const outcomeOf = (outcome, extra = {}) => ({
    success: outcome.state === 'completed', logId: 'log-id-1', integrationId: 'integration-id-1', outcome,
    destination: { id: 'act_aaaaaaaaaaaa', name: 'Partner A', target: 'a.partner.example.test' }, revision: '2026-03-01T10:00:00.000Z', ...extra,
  });
  const post = (key, body = {}) => {
    const req = request(buildApp()).post('/api/v1/logs/log-id-1/replay');
    if (key) req.set('Idempotency-Key', key);
    return req.send(body);
  };

  it('reports the partner\'s answer, with an operation id and the destination, and never says queued', async () => {
    replayEvent.mockResolvedValue(outcomeOf({ state: 'completed', partner: 'accepted', httpStatus: 202 }));
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      operationId: 'op_untracked',
      state: 'completed',
      result: {
        partner: 'accepted', httpStatus: 202, logId: 'log-id-1',
        destination: { id: 'act_aaaaaaaaaaaa', name: 'Partner A', target: 'a.partner.example.test' },
        revision: '2026-03-01T10:00:00.000Z',
      },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/queued/i);
  });

  it('says failed, with the partner\'s status, when the partner rejected it', async () => {
    replayEvent.mockResolvedValue(outcomeOf({ state: 'failed', partner: 'rejected', httpStatus: 422 }, { success: false }));
    const res = await post();
    expect(res.body).toMatchObject({ state: 'failed', result: { partner: 'rejected', httpStatus: 422 } });
  });

  it('says outcome_unknown, with "Check partner status", when the answer was lost', async () => {
    replayEvent.mockResolvedValue(outcomeOf({ state: 'outcome_unknown', partner: 'unknown', reason: 'Check partner status' }, { success: false }));
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: 'outcome_unknown', reason: 'Check partner status', result: { partner: 'unknown' } });
  });

  it('the same Idempotency-Key twice sends once and returns the first answer', async () => {
    replayEvent.mockResolvedValue(outcomeOf({ state: 'completed', partner: 'accepted', httpStatus: 200 }));
    const first = await post('key-1');
    const second = await post('key-1');
    expect(replayEvent).toHaveBeenCalledTimes(1);
    expect(second.status).toBe(first.status);
    expect(second.body).toEqual(first.body);
    expect(second.headers['idempotent-replay']).toBe('true');
  });

  it('accepts the key in the body as operationKey', async () => {
    replayEvent.mockResolvedValue(outcomeOf({ state: 'completed', partner: 'accepted', httpStatus: 200 }));
    await post(null, { operationKey: 'body-key' });
    await post(null, { operationKey: 'body-key' });
    expect(replayEvent).toHaveBeenCalledTimes(1);
  });

  it('a different key sends again', async () => {
    replayEvent.mockResolvedValue(outcomeOf({ state: 'completed', partner: 'accepted', httpStatus: 200 }));
    await post('key-1');
    await post('key-2');
    expect(replayEvent).toHaveBeenCalledTimes(2);
  });

  it('while the first request with a key is still sending, the second gets state running and no second send', async () => {
    let release;
    replayEvent.mockImplementation(() => new Promise((resolve) => { release = () => resolve(outcomeOf({ state: 'completed', partner: 'accepted', httpStatus: 200 })); }));
    const first = post('key-1').then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = await post('key-1');
    expect(second.status).toBe(202);
    expect(second.body).toMatchObject({ state: 'running', operationId: expect.any(String) });
    release();
    await first;
    expect(replayEvent).toHaveBeenCalledTimes(1);
  });

  it('a request that sent nothing because it failed early can be retried with the same key', async () => {
    replayEvent.mockRejectedValueOnce(new Error('database down'));
    const failed = await post('key-1');
    expect(failed.status).toBe(500);
    replayEvent.mockResolvedValue(outcomeOf({ state: 'completed', partner: 'accepted', httpStatus: 200 }));
    const again = await post('key-1');
    expect(again.body.state).toBe('completed');
  });

  // A delivery whose destination cannot be identified is refused, with the reason (#16), in the same shape (#17).
  it('refused: 409 with state refused, the reason and an operation id', async () => {
    const { DestinationChangedError } = require('../../src/processor/resolve-destination');
    replayEvent.mockRejectedValue(new DestinationChangedError('Destination changed since this delivery: review before sending'));
    const res = await post('key-1');
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      state: 'refused', code: 'DESTINATION_CHANGED', reason: 'Destination changed since this delivery: review before sending', operationId: expect.any(String),
    });
  });
});
