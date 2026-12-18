'use strict';

// Issue #18: every replay entry point asks the one policy (processor/replay-eligibility) and respects
// "blocked", and the preview endpoint is read only. The policy itself: replay-eligibility.test.js.
// Mock preamble copied from characterisation-replay-route.test.js.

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


jest.mock('../../src/processor/replay-eligibility', () => ({
  ...jest.requireActual('../../src/processor/replay-eligibility'),
  replayEligibility: jest.fn(),
  assertReplayAllowed: jest.fn(),
}));
const eligibility = require('../../src/processor/replay-eligibility');
const { ReplayBlockedError } = jest.requireActual('../../src/processor/replay-eligibility');
const { replayEvent } = require('../../src/processor/retry-handler');
const data = require('../../src/data');
const replayOps = require('../../src/data/replay-operations');

const SAFE = { eligible: true, verdict: 'safe', reasons: [], reasonCodes: [], requires: [], original: null, current: null };
const BLOCKED = { eligible: false, verdict: 'blocked', reasons: ['The partner already accepted this delivery'], reasonCodes: ['ALREADY_ACCEPTED'], requires: [], original: null, current: null };
const blockedError = () => new ReplayBlockedError('REPLAY_BLOCKED', BLOCKED.reasons[0], { reasons: BLOCKED.reasons, eligibility: BLOCKED });

describe('replay entry points use the one policy', () => {
  const failedLog = { _id: 'log-id-1', status: 'FAILED', integrationConfigId: 'int-1', orgId: 1 };

  beforeEach(() => {
    jest.clearAllMocks();
    mockOps.clear();
    jest.spyOn(data, 'getLogById').mockResolvedValue(failedLog);
    jest.spyOn(data, 'getIntegrationById').mockResolvedValue({ id: 'int-1', isActive: true });
    jest.spyOn(data, 'bulkRetryLogs').mockResolvedValue({ retriedCount: 1, failedIds: [] });
    eligibility.replayEligibility.mockResolvedValue(SAFE);
    eligibility.assertReplayAllowed.mockResolvedValue(SAFE);
    replayEvent.mockResolvedValue({ outcome: { state: 'completed', partner: 'accepted', httpStatus: 200 }, logId: 'log-id-1' });
  });

  describe('log replay (list row, detail, canvas failure panel)', () => {
    it('asks the policy, with the user and what the person confirmed', async () => {
      await request(buildApp()).post('/api/v1/logs/log-id-1/replay').send({ confirmChangedTarget: true, payload: { a: 1 } });
      expect(eligibility.assertReplayAllowed).toHaveBeenCalledWith(1, failedLog, expect.objectContaining({ role: 'ORG_ADMIN' }), expect.objectContaining({ satisfied: ['confirm_changed_target'], payload: { a: 1 } }));
    });

    it('blocked: nothing is sent, the answer says refused with the reasons, and the key is free again', async () => {
      eligibility.assertReplayAllowed.mockRejectedValue(blockedError());
      const res = await request(buildApp()).post('/api/v1/logs/log-id-1/replay').set('Idempotency-Key', 'k1').send({});
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ state: 'refused', code: 'REPLAY_BLOCKED', verdict: 'blocked', reasons: BLOCKED.reasons, operationId: expect.any(String) });
      expect(replayEvent).not.toHaveBeenCalled();
      expect(replayOps.abandonReplay).toHaveBeenCalled();
    });

    it('check first, not yet done: refused with what is required', async () => {
      eligibility.assertReplayAllowed.mockRejectedValue(new ReplayBlockedError('REPLAY_NEEDS_CHECK', 'x', { reasons: ['x'], requires: ['partner_check'], eligibility: { verdict: 'check_first' } }));
      const res = await request(buildApp()).post('/api/v1/logs/log-id-1/replay').send({});
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'REPLAY_NEEDS_CHECK', requires: ['partner_check'] });
      expect(replayEvent).not.toHaveBeenCalled();
    });
  });

  describe('bulk retry', () => {
    it('marks only the logs the policy calls safe, and reports the rest with reasons', async () => {
      eligibility.replayEligibility
        .mockResolvedValueOnce(SAFE)
        .mockResolvedValueOnce(BLOCKED)
        .mockResolvedValueOnce({ ...SAFE, verdict: 'check_first', reasons: ['Check partner status first'], requires: ['partner_check'] });
      const res = await request(buildApp()).post('/api/v1/logs/bulk/retry').send({ ids: ['a', 'b', 'c'] });
      expect(data.bulkRetryLogs).toHaveBeenCalledWith(1, ['a']);
      expect(res.body.skipped).toEqual([
        { id: 'b', verdict: 'blocked', reasons: BLOCKED.reasons, requires: [] },
        { id: 'c', verdict: 'check_first', reasons: ['Check partner status first'], requires: ['partner_check'] },
      ]);
      expect(eligibility.replayEligibility).toHaveBeenCalledWith(1, failedLog, expect.anything(), { permission: 'dlq:retry' });
    });

    it('all blocked: nothing is marked at all', async () => {
      eligibility.replayEligibility.mockResolvedValue(BLOCKED);
      const res = await request(buildApp()).post('/api/v1/logs/bulk/retry').send({ ids: ['a', 'b'] });
      expect(data.bulkRetryLogs).not.toHaveBeenCalled();
      expect(res.body).toMatchObject({ retriedCount: 0 });
      expect(res.body.skipped).toHaveLength(2);
    });
  });

  describe('GET /logs/:id/replay-eligibility (preview)', () => {
    it('returns the policy answer', async () => {
      eligibility.replayEligibility.mockResolvedValue(BLOCKED);
      const res = await request(buildApp()).get('/api/v1/logs/log-id-1/replay-eligibility');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ logId: 'log-id-1', verdict: 'blocked', eligible: false, reasons: BLOCKED.reasons });
    });

    it('has no side effects: nothing is sent, marked, remembered or written', async () => {
      await request(buildApp()).get('/api/v1/logs/log-id-1/replay-eligibility');
      expect(replayEvent).not.toHaveBeenCalled();
      expect(data.bulkRetryLogs).not.toHaveBeenCalled();
      expect(replayOps.beginReplay).not.toHaveBeenCalled();
      expect(eligibility.assertReplayAllowed).not.toHaveBeenCalled();
      for (const method of ['insertOne', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany', 'findOneAndUpdate', 'replaceOne']) {
        if (mockCollection[method]) expect(mockCollection[method]).not.toHaveBeenCalled();
      }
    });

    it('404 for a log that does not exist', async () => {
      data.getLogById.mockResolvedValue(null);
      expect((await request(buildApp()).get('/api/v1/logs/nope/replay-eligibility')).status).toBe(404);
    });
  });
});
