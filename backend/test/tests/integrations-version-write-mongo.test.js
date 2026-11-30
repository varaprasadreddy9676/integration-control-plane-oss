'use strict';

/**
 * The v2 write path and the health aggregate, against a real MongoDB.
 *
 * Gated like the other real-database suites: it runs only with
 * RUN_REAL_DB_TESTS=1 and a database it may own. It never uses the configured
 * production URI — point TEST_MONGODB_URI at a disposable database (the default
 * is a local one, `integration_gateway_test`), and it drops the collections it
 * touches before and after.
 */

const enabled = process.env.RUN_REAL_DB_TESTS === '1';

jest.mock('../../src/mongodb', () => {
  const { ObjectId } = require('mongodb');
  return {
    getDbSafe: jest.fn(),
    getDb: jest.fn(),
    connect: jest.fn(),
    isConnected: () => true,
    toObjectId: (value) => (value === null || value === undefined ? null : new ObjectId(String(value))),
    ObjectId,
  };
});

jest.mock('../../src/db', () => ({
  isConfigured: jest.fn().mockReturnValue(false),
  ping: jest.fn().mockResolvedValue(false),
  query: jest.fn().mockResolvedValue([[]]),
  getConnection: jest.fn().mockResolvedValue({ execute: jest.fn().mockResolvedValue([[]]), release: jest.fn() }),
}));

jest.mock('../../src/data/store', () => ({
  initStore: jest.fn().mockResolvedValue(undefined),
  getTenant: jest.fn().mockReturnValue({ entityParentRid: 1, entityName: 'Test Clinic' }),
  findTenantByChildRid: jest.fn().mockReturnValue(null),
}));

const { MongoClient } = require('mongodb');
const mongodb = require('../../src/mongodb');
const data = require('../../src/data/integrations');
const delivery = require('../../src/data/delivery');
const { integrationHealth, classifyHealth } = require('../../src/data/integration-health');
const { assertParity } = require('../../src/services/integration-contract');

const URI = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/integration_gateway_test';
const ORG = 990001;
const COLLECTIONS = ['integration_configs', 'integration_revisions', 'execution_logs'];

let client;
let db;

const describeDb = enabled ? describe : describe.skip;

describeDb('v2 write path and integration health (real MongoDB)', () => {
  beforeAll(async () => {
    if (/13\.127\.106\.100|:27030/.test(URI)) {
      throw new Error('Refusing to run against the configured remote database; set TEST_MONGODB_URI to a disposable one');
    }
    client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    db = client.db();
    mongodb.getDbSafe.mockImplementation(async () => db);
    mongodb.getDb.mockReturnValue(db);
  }, 20000);

  beforeEach(async () => {
    for (const name of COLLECTIONS) await db.collection(name).deleteMany({ orgId: ORG }).catch(() => {});
  });

  afterAll(async () => {
    for (const name of COLLECTIONS) await db.collection(name).deleteMany({ orgId: ORG }).catch(() => {});
    if (client) await client.close();
  });

  const create = (overrides = {}) =>
    data.addIntegration(ORG, {
      name: 'Visits to Analytics',
      eventType: 'VISIT_COMPLETED',
      direction: 'OUTBOUND',
      targetUrl: 'https://analytics.example.test/events',
      httpMethod: 'POST',
      outgoingAuthType: 'NONE',
      scope: 'ENTITY_ONLY',
      isActive: true,
      ...overrides,
    });

  it('stores the derived v2 shape beside the legacy fields', async () => {
    const created = await create();
    const stored = await db.collection('integration_configs').findOne({ _id: mongodb.toObjectId(created.id) });

    expect(stored.schemaVersion).toBe(2);
    expect(stored.deliveries).toEqual([
      {
        target: { url: 'https://analytics.example.test/events', method: 'POST', authType: 'NONE' },
        stages: [],
      },
    ]);
    expect(assertParity(stored)).toEqual({ ok: true, differences: [] });
  });

  it('initializes and persists circuit breaker state and timing on create', async () => {
    const created = await create({ circuitBreakerThreshold: 3, circuitRecoveryTimeMs: 15000 });
    const stored = await db.collection('integration_configs').findOne({ _id: mongodb.toObjectId(created.id) });
    expect(stored).toMatchObject({
      circuitState: 'CLOSED',
      consecutiveFailures: 0,
      circuitBreakerThreshold: 3,
      circuitRecoveryTimeMs: 15000,
    });
  });

  it('opens a CLOSED circuit after threshold failures when legacy state is absent', async () => {
    const created = await create({ circuitBreakerThreshold: 3 });
    const id = mongodb.toObjectId(created.id);
    await db.collection('integration_configs').updateOne({ _id: id }, { $unset: { circuitState: '' } });
    await delivery.recordDeliveryFailure(created.id);
    await delivery.recordDeliveryFailure(created.id);
    await delivery.recordDeliveryFailure(created.id);
    const stored = await db.collection('integration_configs').findOne({ _id: id });
    expect(stored).toMatchObject({ circuitState: 'OPEN', consecutiveFailures: 3, circuitBreakerThreshold: 3 });
  });

  it('stores one delivery per action for a multi-action integration', async () => {
    const created = await create({
      targetUrl: undefined,
      actions: [
        { name: 'Schedule', targetUrl: 'https://a.example.test/hook', httpMethod: 'POST', stages: [] },
        { name: 'Notify', targetUrl: 'https://b.example.test/hook', httpMethod: 'POST', stages: [] },
      ],
    });
    const stored = await db.collection('integration_configs').findOne({ _id: mongodb.toObjectId(created.id) });

    expect(stored.deliveries).toHaveLength(2);
    expect(stored.deliveries[1]).toMatchObject({ name: 'Notify', target: { url: 'https://b.example.test/hook' } });
    expect(assertParity(stored).ok).toBe(true);
  });

  it('keeps the shape in step when the target changes', async () => {
    const created = await create();
    await data.updateIntegration(ORG, created.id, { targetUrl: 'https://elsewhere.example.test/events' });
    const stored = await db.collection('integration_configs').findOne({ _id: mongodb.toObjectId(created.id) });

    expect(stored.deliveries[0].target.url).toBe('https://elsewhere.example.test/events');
    expect(assertParity(stored).ok).toBe(true);
  });

  it('finds the integration a retried create made, by its idempotency key', async () => {
    const created = await create({ idempotencyKey: 'create-abc' });

    const found = await data.findIntegrationByIdempotencyKey(ORG, 'create-abc');

    expect(found).toBeTruthy();
    expect(String(found.id || found._id)).toBe(String(created.id));
    expect(await data.findIntegrationByIdempotencyKey(ORG, 'never-used')).toBeUndefined();
  });

  it('reads health from real log rows', async () => {
    const created = await create();
    const recent = new Date(Date.now() - 60 * 60 * 1000);
    const rows = [
      { status: 'SUCCESS', createdAt: new Date(Date.now() - 5 * 60 * 60 * 1000), responseStatus: 200 },
      ...Array.from({ length: 4 }, (_value, index) => ({
        status: 'FAILED',
        createdAt: new Date(recent.getTime() - index * 60 * 1000),
        responseStatus: 503,
      })),
    ];
    await db.collection('execution_logs').insertMany(
      rows.map((row) => ({
        ...row,
        orgId: ORG,
        integrationConfigId: mongodb.toObjectId(created.id),
        eventType: 'VISIT_COMPLETED',
      }))
    );

    const health = await integrationHealth(ORG);
    const mine = health.find((row) => row.integrationId === String(created.id));

    expect(mine).toBeTruthy();
    expect(mine).toMatchObject({ status: 'failing', attempts24h: 5, failures24h: 4, attempts7d: 5 });
    expect(mine.reason).toBe('4 of 5 attempts in the last 24 hours failed.');
    expect(classifyHealth({ attempts7d: mine.attempts7d, failures7d: mine.failures7d, attempts24h: mine.attempts24h, failures24h: mine.failures24h, lastAttemptAt: mine.lastAttemptAt, lastResponseStatus: 503 }, { now: Date.now() }).status).toBe(
      'failing'
    );
  });
});
