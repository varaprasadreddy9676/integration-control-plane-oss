'use strict';

const express = require('express');
const request = require('supertest');

const executionCollection = {
  aggregate: jest.fn(),
  findOne: jest.fn(),
};

const integrationConfigCollection = {
  find: jest.fn(),
};

const rollupMetaCollection = {
  findOne: jest.fn(),
};

const mockDb = {
  collection: jest.fn((name) => {
    if (name === 'execution_logs') return executionCollection;
    if (name === 'integration_configs') return integrationConfigCollection;
    if (name === 'dashboard_analytics_rollup_meta') return rollupMetaCollection;
    throw new Error(`Unexpected collection: ${name}`);
  }),
};

jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn().mockResolvedValue(mockDb),
  isConnected: jest.fn(() => true),
  toObjectId: jest.fn((id) => (id ? { toString: () => String(id), _bsontype: 'ObjectId' } : null)),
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
  worker: {},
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

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.orgId = 1;
    req.user = { id: 'test-org-admin', role: 'ORG_ADMIN', orgId: 1 };
    next();
  });

  const analyticsRouter = require('../../src/routes/analytics');
  const errorHandler = require('../../src/middleware/error-handler');
  app.use('/api/v1/analytics', analyticsRouter);
  app.use(errorHandler);
  return app;
}

describe('Analytics Routes', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    app = buildApp();
    rollupMetaCollection.findOne.mockResolvedValue(null);

    executionCollection.aggregate.mockReturnValue({
      toArray: jest.fn().mockResolvedValue([
        {
          statusAgg: [
            { _id: 'SUCCESS', count: 2 },
            { _id: 'FAILED', count: 1 },
          ],
          totalAgg: [{ total: 3 }],
          eventTypeAgg: [
            {
              _id: 'APPOINTMENT_CONFIRMATION',
              total: 3,
              successful: 2,
              failed: 1,
              responseTimeSum: 120,
              responseTimeCount: 2,
            },
          ],
          integrationAgg: [
            {
              _id: { toString: () => 'integration-1' },
              integrationName: null,
              total: 3,
              successful: 2,
              failed: 1,
              responseTimeSum: 120,
              responseTimeCount: 2,
            },
          ],
          responseAgg: [{ avgResponseTime: 60, responseTimeCount: 2 }],
          bucketAgg: [],
        },
      ]),
    });

    integrationConfigCollection.find.mockReturnValue({
      toArray: jest.fn().mockResolvedValue([
        { _id: { toString: () => 'integration-1' }, name: 'Resolved Integration Name' },
      ]),
    });
  });

  it('resolves integration names from integration_configs when analytics rows are missing names', async () => {
    const res = await request(app).get('/api/v1/analytics/overview?days=1');

    expect(res.status).toBe(200);
    // What a count means (issue #19): successful is the partner accepting the delivery.
    expect(res.body.unit).toBe('partner_accepted');
    expect(res.body.summaryUnit).toBe('destination_deliveries');
    expect(res.body.counts).toEqual({ messages: 0, destinationDeliveries: 0, attempts: 0 });
    expect(res.body.integrationPerformance).toHaveLength(1);
    expect(res.body.integrationPerformance[0]).toMatchObject({
      integrationConfigId: 'integration-1',
      integrationName: 'Resolved Integration Name',
      total: 3,
      successful: 2,
      failed: 1,
    });
    expect(res.body.eventTypes).toMatchObject({
      APPOINTMENT_CONFIRMATION: {
        total: 3,
        successful: 2,
        failed: 1,
        avgResponseTime: 60,
      },
    });
    expect(executionCollection.aggregate).toHaveBeenCalledTimes(3); // the overview, the unit counts, then the previous window
    expect(integrationConfigCollection.find).toHaveBeenCalled();
  });

  it('does not keep serving an empty overview once the first deliveries arrive', async () => {
    const emptyAgg = [{ statusAgg: [], totalAgg: [], eventTypeAgg: [], integrationAgg: [], responseAgg: [], bucketAgg: [] }];
    executionCollection.aggregate.mockReturnValueOnce({ toArray: jest.fn().mockResolvedValue(emptyAgg) });

    const first = await request(app).get('/api/v1/analytics/overview?days=3');
    expect(first.body.summary.total).toBe(0);

    // A delivery happens; the next dashboard refresh must see it, not a cached zero.
    const second = await request(app).get('/api/v1/analytics/overview?days=3');
    expect(second.body.summary.total).toBe(3);
  });

  it('keeps the raw path available for a wide range before rollup coverage exists', async () => {
    const res = await request(app).get('/api/v1/analytics/overview?days=90');

    expect(res.status).toBe(200);
    expect(executionCollection.aggregate).toHaveBeenCalledTimes(3); // the overview, the unit counts, then the previous window
    expect(rollupMetaCollection.findOne).toHaveBeenCalled();
  });

  it('filters analytics by the provider tag on integration configurations', async () => {
    const providerIntegrationId = { toString: () => 'provider-integration-1', _bsontype: 'ObjectId' };
    integrationConfigCollection.find
      .mockReturnValueOnce({ toArray: jest.fn().mockResolvedValue([{ _id: providerIntegrationId }]) })
      .mockReturnValueOnce({ toArray: jest.fn().mockResolvedValue([]) });

    const res = await request(app).get('/api/v1/analytics/overview?days=1&provider=ClevrTap');

    expect(res.status).toBe(200);
    const matchStage = executionCollection.aggregate.mock.calls[0][0][0].$match;
    expect(matchStage.$and).toEqual(
      expect.arrayContaining([
        {
          integrationConfigId: {
            $in: expect.arrayContaining([providerIntegrationId, 'provider-integration-1']),
          },
        },
      ])
    );
    expect(integrationConfigCollection.find.mock.calls[0][0]).toMatchObject({
      orgId: 1,
      provider: { $options: 'i' },
    });
  });

  describe('comparison with the previous window (issue #21)', () => {
    const agg = (statuses, total) => ({
      toArray: jest.fn().mockResolvedValue([
        { statusAgg: statuses, totalAgg: [{ total }], eventTypeAgg: [], integrationAgg: [], responseAgg: [], bucketAgg: [] },
      ]),
    });
    const unitRows = { toArray: jest.fn().mockResolvedValue([]) };
    // overview, unit counts, then the previous window
    const arrange = ({ previous, earliest }) => {
      executionCollection.aggregate.mockReset();
      executionCollection.aggregate
        .mockReturnValueOnce(agg([{ _id: 'SUCCESS', count: 90 }, { _id: 'FAILED', count: 10 }], 100))
        .mockReturnValueOnce(unitRows)
        .mockReturnValueOnce(previous);
      executionCollection.findOne.mockResolvedValue(earliest === undefined ? { startedAt: new Date('2020-01-01') } : earliest);
    };

    it('a real previous window gives changes: volume in percent, success rate in points', async () => {
      arrange({ previous: agg([{ _id: 'SUCCESS', count: 40 }, { _id: 'FAILED', count: 10 }], 50) });
      const res = await request(app).get('/api/v1/analytics/overview?days=11');
      expect(res.body.comparison).toMatchObject({ available: true, reason: null });
      expect(res.body.comparison.changes.total).toEqual({ kind: 'percent', value: 100 });
      expect(res.body.comparison.changes.successRate).toEqual({ kind: 'points', value: 10 });
      expect(res.body.comparison.previous).toMatchObject({ total: 50, successful: 40, failed: 10 });
    });

    it('a zero baseline is not a comparison (no "+100%")', async () => {
      arrange({ previous: agg([], 0) });
      const res = await request(app).get('/api/v1/analytics/overview?days=12');
      expect(res.body.comparison).toMatchObject({ available: false, reason: 'no_data', previous: null, changes: {} });
    });

    it('a previous window the history only partly covers is not a comparison', async () => {
      arrange({ previous: agg([{ _id: 'SUCCESS', count: 5 }], 5), earliest: { startedAt: new Date() } });
      const res = await request(app).get('/api/v1/analytics/overview?days=13');
      expect(res.body.comparison).toMatchObject({ available: false, reason: 'incomplete', changes: {} });
    });

    it('the previous window is the same length, ending where the current one starts, and uses the same filters', async () => {
      arrange({ previous: agg([{ _id: 'SUCCESS', count: 5 }], 5) });
      const res = await request(app).get('/api/v1/analytics/overview?days=14&direction=OUTBOUND');
      const [current, , previous] = executionCollection.aggregate.mock.calls.map((call) => call[0][0].$match);
      expect(previous.direction).toBe('OUTBOUND');
      expect(previous.startedAt.$lte.getTime()).toBe(current.startedAt.$gte.getTime() - 1);
      const length = current.startedAt.$lte - current.startedAt.$gte;
      expect(previous.startedAt.$lte - previous.startedAt.$gte).toBe(length - 1);
      expect(res.body.comparison.window.end).toBe(previous.startedAt.$lte.toISOString());
    });

    it('a failure reading the previous window is "no comparison", not an error', async () => {
      arrange({ previous: { toArray: jest.fn().mockRejectedValue(new Error('boom')) } });
      const res = await request(app).get('/api/v1/analytics/overview?days=15');
      expect(res.status).toBe(200);
      expect(res.body.comparison.available).toBe(false);
    });
  });
});
