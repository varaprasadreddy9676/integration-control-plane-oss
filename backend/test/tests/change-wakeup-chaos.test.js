'use strict';

const { MongoClient } = require('mongodb');
const { createMongoChangeWakeup } = require('../../src/services/mongo-change-wakeup');

// Needs a real replica set: CHAOS_MONGODB_URI=mongodb://127.0.0.1:<port>/?directConnection=true (skipped otherwise).
const uri = process.env.CHAOS_MONGODB_URI;
const describeChaos = uri ? describe : describe.skip;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describeChaos('change-stream queue recovery against Mongo replica set', () => {
  let client;
  let db;
  let suffix;

  beforeAll(async () => {
    client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 });
    await client.connect();
    db = client.db('icpnpb_chaos');
  });

  afterAll(async () => { await client?.close(); });

  beforeEach(async () => {
    suffix = `${Date.now()}_${Math.random().toString(16).slice(2)}`;
  });

  async function runQueue({ checkpointId, interrupt = false, loseToken = false, twoWorkers = false }) {
    const collection = `queue_${suffix}`;
    const queue = db.collection(collection);
    const checkpoint = db.collection('realtime_checkpoints');
    const seen = new Map();
    let active = true;
    const consume = async () => {
      if (!active) return;
      const job = await queue.findOneAndUpdate({ state: 'PENDING' }, { $set: { state: 'DONE', owner: 'chaos' } }, { returnDocument: 'after' });
      const row = job?.value || job;
      if (row?._id) seen.set(String(row._id), (seen.get(String(row._id)) || 0) + 1);
    };
    const makeWorker = (id) => createMongoChangeWakeup({
      collection, checkpointId: `${checkpointId}-${id}-${suffix}`,
      pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] } } }],
      getDb: async () => db, enabled: true,
      onChange: async () => { while (active && await queue.countDocuments({ state: 'PENDING' })) await consume(); },
      initialBackoffMs: 20, maxBackoffMs: 50,
    });
    const first = makeWorker('a');
    const second = twoWorkers ? makeWorker('b') : null;
    first.start();
    second?.start();
    await pause(100);
    const docs = Array.from({ length: 20 }, (_, index) => ({ _id: `${suffix}-${index}`, state: 'PENDING' }));
    if (interrupt) await first.interrupt();
    await queue.insertMany(docs);
    if (loseToken) await checkpoint.deleteOne({ _id: `${checkpointId}-a-${suffix}` });
    active = true;
    if (interrupt) await first.start();
    await pause(1200);
    await first.stop();
    await second?.stop();
    const remaining = await queue.countDocuments({ state: 'PENDING' });
    const total = await queue.countDocuments({ state: 'DONE' });
    return { total, remaining, seen };
  }

  test('recovers work written while a stream is closed', async () => {
    const result = await runQueue({ checkpointId: 'stream-close', interrupt: true });
    expect(result).toMatchObject({ total: 20, remaining: 0 });
  });

  test('catches up after a worker restart during load', async () => {
    const result = await runQueue({ checkpointId: 'restart' });
    expect(result).toMatchObject({ total: 20, remaining: 0 });
  });

  test('catches up after a lost resume checkpoint', async () => {
    const result = await runQueue({ checkpointId: 'lost-token', loseToken: true });
    expect(result).toMatchObject({ total: 20, remaining: 0 });
  });

  test('two workers claim each item only once', async () => {
    const result = await runQueue({ checkpointId: 'two-workers', twoWorkers: true });
    expect(result).toMatchObject({ total: 20, remaining: 0 });
    expect([...result.seen.values()].every((count) => count === 1)).toBe(true);
  });
});
