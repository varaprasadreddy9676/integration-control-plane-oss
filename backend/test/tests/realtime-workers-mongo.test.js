const { MongoClient } = require('mongodb');
const { createMongoChangeWakeup } = require('../../src/services/mongo-change-wakeup');

const mongoUri = process.env.STAGE_MONGO_TEST_URI;
const mongoDescribe = mongoUri ? describe : describe.skip;
const standaloneUri = process.env.STAGE_MONGO_STANDALONE_TEST_URI;
const standaloneDescribe = standaloneUri ? describe : describe.skip;
let client;
let db;
let dbName;

function queueName(label) {
  return `realtime_${label}_${process.pid}_${Date.now()}`;
}

async function waitFor(predicate, timeoutMs = 3000, description = 'realtime Mongo condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${description}`);
}

mongoDescribe('Mongo replica-set realtime workers', () => {
  jest.setTimeout(15_000);

  beforeAll(async () => {
    const uri = new URL(mongoUri);
    if (!uri.port || Number(uri.port) === 27017) {
      throw new Error('STAGE_MONGO_TEST_URI must use the unique throwaway Mongo port, never 27017');
    }
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 3000 });
    await client.connect();
    const hello = await client.db('admin').command({ hello: 1 });
    if (!hello.setName) throw new Error('STAGE_MONGO_TEST_URI must point to an initiated replica set');
    dbName = `realtime_test_${process.pid}_${Date.now()}`;
    db = client.db(dbName);
  });

  afterAll(async () => {
    if (db) await db.dropDatabase();
    if (client) await client.close();
  });

  it('wakes a subscribed worker within 200ms of a durable queue insert', async () => {
    const collection = queueName('wake');
    await db.createCollection(collection);
    let active = false;
    let lastError = null;
    let resolveWake;
    const woke = new Promise((resolve) => { resolveWake = resolve; });
    const worker = createMongoChangeWakeup({
      collection,
      checkpointId: `wake-${collection}`,
      onChange: () => resolveWake(Date.now()),
      onState: (value, error) => { active = value; lastError = error?.message || lastError; },
      getDb: async () => db,
      enabled: true,
      logger: (_level, _message, details) => { lastError = details?.error || lastError; },
    });
    worker.start();
    await waitFor(() => active, 3000, `stream active${lastError ? ` (${lastError})` : ''}`);
    const startedAt = Date.now();
    await db.collection(collection).insertOne({ orgId: 51, status: 'PENDING' });
    const notifiedAt = await Promise.race([
      woke,
      new Promise((_, reject) => setTimeout(() => reject(new Error('change stream wake exceeded 200ms')), 200)),
    ]);
    expect(notifiedAt - startedAt).toBeLessThanOrEqual(200);
    await worker.stop();
  });

  it('uses safety polling during a dropped stream and resumes without stranding or duplicate claims', async () => {
    const collection = queueName('recover');
    await db.createCollection(collection);
    let active = false;
    let becameUnavailable;
    const unavailable = new Promise((resolve) => { becameUnavailable = resolve; });
    const claimedIds = [];
    const claimOne = async () => {
      const result = await db.collection(collection).findOneAndUpdate(
        { status: 'PENDING' },
        { $set: { status: 'PROCESSING', claimedAt: new Date() } },
        { returnDocument: 'after' }
      );
      const doc = result.value || result;
      if (doc?._id) claimedIds.push(String(doc._id));
    };
    const worker = createMongoChangeWakeup({
      collection,
      checkpointId: `recover-${collection}`,
      onChange: claimOne,
      onState: (value) => { active = value; if (!value) becameUnavailable(); },
      getDb: async () => db,
      enabled: true,
      initialBackoffMs: 250,
      logger: () => {},
    });
    worker.start();
    await waitFor(() => active);
    await worker.interrupt();
    await unavailable;

    const safetyPoll = setInterval(claimOne, 20);
    const inserted = await db.collection(collection).insertOne({ orgId: 51, status: 'PENDING' });
    await waitFor(async () => (await db.collection(collection).findOne({ _id: inserted.insertedId }))?.status === 'PROCESSING');
    clearInterval(safetyPoll);
    await waitFor(() => active);
    await worker.stop();
    expect(claimedIds.filter((id) => id === String(inserted.insertedId))).toHaveLength(1);
  });

  it('atomically drains pending work across five workers with one claim per event', async () => {
    const collection = queueName('claims');
    await db.createCollection(collection);
    await db.collection(collection).insertMany(Array.from({ length: 100 }, (_, index) => ({ index, status: 'PENDING' })));
    const claims = [];
    const worker = async () => {
      while (true) {
        const result = await db.collection(collection).findOneAndUpdate(
          { status: 'PENDING' },
          { $set: { status: 'PROCESSING', claimedBy: claims.length } },
          { sort: { index: 1 }, returnDocument: 'after' }
        );
        const doc = result.value || result;
        if (!doc?._id) return;
        claims.push(String(doc._id));
      }
    };
    await Promise.all(Array.from({ length: 5 }, worker));
    expect(claims).toHaveLength(100);
    expect(new Set(claims).size).toBe(100);
    expect(await db.collection(collection).countDocuments({ status: 'PENDING' })).toBe(0);
  });
});

standaloneDescribe('Mongo standalone polling fallback', () => {
  jest.setTimeout(10_000);
  let standaloneClient;
  let standaloneDb;

  beforeAll(async () => {
    const uri = new URL(standaloneUri);
    if (!uri.port || Number(uri.port) === 27017) {
      throw new Error('STAGE_MONGO_STANDALONE_TEST_URI must use a unique throwaway Mongo port, never 27017');
    }
    standaloneClient = new MongoClient(standaloneUri, { serverSelectionTimeoutMS: 3000 });
    await standaloneClient.connect();
    const hello = await standaloneClient.db('admin').command({ hello: 1 });
    if (hello.setName) throw new Error('standalone fallback test requires standalone MongoDB');
    standaloneDb = standaloneClient.db(`realtime_standalone_${process.pid}_${Date.now()}`);
    await standaloneDb.createCollection('pending_events');
  });

  afterAll(async () => {
    if (standaloneDb) await standaloneDb.dropDatabase();
    if (standaloneClient) await standaloneClient.close();
  });

  it('delivers pending HTTP push work through the real adapter polling fallback', async () => {
    const { HttpPushAdapter } = require('../../src/adapters/HttpPushAdapter');
    const events = standaloneDb.collection('pending_events');
    const queueData = {
      resetStalePendingEvents: async () => {},
      claimPendingEvents: async (orgId, batchSize) => {
        const docs = [];
        for (let i = 0; i < batchSize; i += 1) {
          const claimed = await events.findOneAndUpdate(
            { orgId, status: 'PENDING' },
            { $set: { status: 'PROCESSING' } },
            { sort: { createdAt: 1 }, returnDocument: 'after' }
          );
          const doc = claimed.value || claimed;
          if (!doc?._id) break;
          docs.push(doc);
        }
        return docs;
      },
      markPendingEventDone: async (_id) => { await events.updateOne({ _id }, { $set: { status: 'DONE' } }); },
      renewPendingEventClaim: async () => {},
      requeuePendingEvent: async () => {},
      markPendingEventFailed: async () => {},
    };
    const adapter = new HttpPushAdapter({
      orgId: 51,
      queueData,
      executionLogs: { hasSuccessfulExecutionForEvent: async () => false },
      getDb: async () => standaloneDb,
      pollIntervalMs: 30,
      safetyPollIntervalMs: 30_000,
      recoveryIntervalMs: 30_000,
      batchSize: 1,
      claimHeartbeatMs: 30_000,
    });
    let resolveDelivered;
    const delivered = new Promise((resolve) => { resolveDelivered = resolve; });
    await adapter.start(async (_event, ctx) => { resolveDelivered(); await ctx.ack(); });
    const startedAt = Date.now();
    const inserted = await events.insertOne({ orgId: 51, status: 'PENDING', createdAt: new Date() });
    await Promise.race([
      delivered,
      new Promise((_, reject) => setTimeout(() => reject(new Error('standalone polling fallback did not deliver')), 1500)),
    ]);
    await waitFor(async () => (await events.findOne({ _id: inserted.insertedId }))?.status === 'DONE');
    await adapter.stop();
    expect(Date.now() - startedAt).toBeLessThan(1500);
  });
});
