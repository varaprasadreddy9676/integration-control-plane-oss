'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
const DB_NAME = `redact_backfill_test_${process.pid}_${Date.now()}`;

const { MongoClient } = require('mongodb');
const { scanAndRedact } = require('../../src/scripts/redact-stored-secrets');
const { createRecoveryJobs } = require('../../src/services/ops-recovery-jobs');

describeMongo('stored-secret redaction backfill on throwaway MongoDB', () => {
  let client;
  let db;

  beforeAll(async () => {
    client = new MongoClient(TEST_URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    db = client.db(DB_NAME);
  });

  afterAll(async () => {
    if (db) await db.dropDatabase();
    if (client) await client.close();
  });

  it('emits review counts and redacts the test document when applied only to this isolated database', async () => {
    const secret = `throwaway-secret-${process.pid}`;
    await db.collection('integration_configs').insertOne({ _id: 'redaction-integration', outgoingAuthConfig: { headers: { 'X-Partner-Token': secret } } });
    await db.collection('execution_logs').insertOne({
      _id: 'redaction-log', integrationConfigId: 'redaction-integration',
      request: { headers: { 'X-Partner-Token': secret }, body: { echo: secret } },
      targetUrl: `https://partner.test/?token=${secret}`,
    });

    const dryRun = await scanAndRedact(db);
    expect(dryRun.collections.execution_logs).toMatchObject({ scanned: 1, changed: 1, updated: 0 });
    expect(JSON.stringify(await db.collection('execution_logs').findOne({ _id: 'redaction-log' }))).toContain(secret);

    const applied = await scanAndRedact(db, { apply: true });
    expect(applied.collections.execution_logs).toMatchObject({ scanned: 1, changed: 1, updated: 1 });
    expect(JSON.stringify(await db.collection('execution_logs').findOne({ _id: 'redaction-log' }))).not.toContain(secret);
  });

  it('resumes a durable recovery job from persisted progress after a worker restart', async () => {
    const jobsCollection = db.collection('ops_recovery_jobs');
    const claimsCollection = db.collection('ops_recover_replays');
    const firstWorker = createRecoveryJobs({ collection: jobsCollection, claimsCollection, replay: async () => ({ success: true }), wait: async () => {} });
    const job = await firstWorker.create({ orgId: 91, candidateIds: ['delivery-1', 'delivery-2', 'delivery-3'], ratePerSecond: 100 });
    await firstWorker.process(job._id, { maxItems: 1 });

    const restartedWorker = createRecoveryJobs({ collection: jobsCollection, claimsCollection, replay: async () => ({ success: true }), wait: async () => {} });
    await restartedWorker.process(job._id);
    expect(await restartedWorker.get(job._id, 91)).toMatchObject({ total: 3, done: 3, failed: 0, status: 'COMPLETED' });
    expect(await claimsCollection.countDocuments({ orgId: 91, state: 'REPLAYED' })).toBe(3);
  });
});
