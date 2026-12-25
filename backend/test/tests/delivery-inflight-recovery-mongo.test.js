'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `delivery_recovery_test_${process.pid}`;
}

const mongodb = require('../../src/mongodb');
const { recoverStaleInFlightDeliveries } = require('../../src/processor/delivery-inflight-recovery');
const deliveryData = require('../../src/data/delivery');

jest.setTimeout(30000);

describeMongo('stale outbound delivery recovery (MongoDB)', () => {
  let db;
  beforeAll(async () => { db = await mongodb.connect(); });
  afterAll(async () => { await db.dropDatabase(); await mongodb.close(); });
  beforeEach(async () => { await db.collection('execution_logs').deleteMany({}); });

  it('recovers a stale lease once and leaves a live lease for its owner', async () => {
    const now = new Date();
    const staleId = (await db.collection('execution_logs').insertOne({
      status: 'PENDING', direction: 'OUTBOUND', startedAt: new Date(now.getTime() - 300_000),
      deliveryLeaseOwner: 'dead-worker', deliveryLeaseUntil: new Date(now.getTime() - 1), eventId: 'event-stale',
    })).insertedId;
    const liveId = (await db.collection('execution_logs').insertOne({
      status: 'PROCESSING', direction: 'OUTBOUND', startedAt: now,
      deliveryLeaseOwner: 'live-worker', deliveryLeaseUntil: new Date(now.getTime() + 60_000), eventId: 'event-live',
    })).insertedId;
    const legacyId = (await db.collection('execution_logs').insertOne({
      status: 'PENDING', direction: 'OUTBOUND', startedAt: new Date(now.getTime() - 300_000),
      errorMessage: null, eventId: 'event-legacy',
    })).insertedId;

    const results = await Promise.all([
      recoverStaleInFlightDeliveries(db, { now, staleAfterMs: 120_000 }),
      recoverStaleInFlightDeliveries(db, { now, staleAfterMs: 120_000 }),
    ]);
    expect(results.reduce((sum, result) => sum + result.recovered, 0)).toBe(2);
    expect(await db.collection('execution_logs').findOne({ _id: staleId })).toMatchObject({ status: 'RETRYING', shouldRetry: true, eventId: 'event-stale' });
    expect(await db.collection('execution_logs').findOne({ _id: liveId })).toMatchObject({ status: 'PROCESSING', deliveryLeaseOwner: 'live-worker' });
    expect(await db.collection('execution_logs').findOne({ _id: legacyId })).toMatchObject({ status: 'RETRYING', shouldRetry: true, eventId: 'event-legacy' });
  });

  it('atomically claims a retry once and persists the next attempt before delivery', async () => {
    const integrationId = new mongodb.ObjectId();
    await db.collection('integration_configs').insertOne({ _id: integrationId, retryCount: 3 });
    const logId = (await db.collection('execution_logs').insertOne({
      status: 'RETRYING', shouldRetry: true, direction: 'OUTBOUND', triggerType: 'EVENT',
      integrationConfigId: integrationId, orgId: 33, eventId: 'stable-event', eventType: 'ORDER',
      attemptCount: 1, lastAttemptAt: new Date(Date.now() - 60_000), updatedAt: new Date(),
      originalPayload: { id: 1 },
    })).insertedId;

    const [firstPass, secondPass] = await Promise.all([
      deliveryData.getFailedLogsForRetry(1),
      deliveryData.getFailedLogsForRetry(1),
    ]);

    expect(firstPass.length + secondPass.length).toBe(1);
    const claimed = await db.collection('execution_logs').findOne({ _id: logId });
    expect(claimed).toMatchObject({ status: 'PROCESSING', attemptCount: 2, eventId: 'stable-event' });
    expect(claimed.deliveryLeaseOwner).toEqual(expect.any(String));
    expect(claimed.deliveryLeaseUntil).toBeInstanceOf(Date);
    const owner = firstPass[0]?.deliveryLeaseOwner || secondPass[0]?.deliveryLeaseOwner;
    await deliveryData.releaseRetryLease(logId, owner);
    expect(await db.collection('execution_logs').findOne({ _id: logId })).toMatchObject({ status: 'RETRYING', shouldRetry: true, attemptCount: 2 });
    expect(await db.collection('execution_logs').findOne({ _id: logId, deliveryLeaseOwner: { $exists: true } })).toBeNull();
  });

  it('returns old, over-limit and orphaned retries for terminal handling instead of stranding them', async () => {
    const integrationId = new mongodb.ObjectId();
    await db.collection('integration_configs').insertOne({ _id: integrationId, retryCount: 0 });
    const old = new Date(Date.now() - 5 * 60 * 60 * 1000);
    const docs = [
      { integrationConfigId: integrationId, eventId: 'zero-retries' },
      { integrationConfigId: new mongodb.ObjectId(), eventId: 'deleted-integration' },
    ];
    for (const doc of docs) {
      await db.collection('execution_logs').insertOne({
        ...doc, status: 'RETRYING', shouldRetry: true, direction: 'OUTBOUND', triggerType: 'EVENT',
        orgId: 33, attemptCount: 4, lastAttemptAt: old, updatedAt: old, originalPayload: { id: doc.eventId },
      });
    }

    const claimed = await deliveryData.getFailedLogsForRetry(2);

    expect(claimed.map((entry) => entry.eventId).sort()).toEqual(['deleted-integration', 'zero-retries']);
    expect(await db.collection('execution_logs').countDocuments({ status: 'PROCESSING', deliveryLeaseOwner: { $exists: true } })).toBe(2);
  });

  it('uses the integration timeout for legacy string-id rows with a null lease', async () => {
    const integrationId = new mongodb.ObjectId();
    await db.collection('integration_configs').insertOne({ _id: integrationId, timeoutMs: 300_000 });
    const createdAt = new Date(Date.now() - 180_000);
    const id = (await db.collection('execution_logs').insertOne({
      status: 'PENDING', direction: 'OUTBOUND', integrationConfigId: integrationId.toString(),
      deliveryLeaseUntil: null, createdAt, errorMessage: null, eventId: 'legacy-string-id',
    })).insertedId;

    const tooEarly = await recoverStaleInFlightDeliveries(db, { now: new Date(), staleAfterMs: 120_000 });
    expect(tooEarly.recovered).toBe(0);
    const stale = await recoverStaleInFlightDeliveries(db, { now: new Date(Date.now() + 200_000), staleAfterMs: 120_000 });
    expect(stale.recovered).toBe(1);
    expect(await db.collection('execution_logs').findOne({ _id: id })).toMatchObject({ status: 'RETRYING', shouldRetry: true });
  });

  it('compares lease expiry with Mongo server time on the production path', async () => {
    const id = (await db.collection('execution_logs').insertOne({
      status: 'PROCESSING', direction: 'OUTBOUND', attemptCount: 1,
      deliveryLeaseUntil: new Date(Date.now() - 1000), eventId: 'server-clock-lease',
    })).insertedId;
    const recovered = await recoverStaleInFlightDeliveries(db, { staleAfterMs: 120_000 });
    expect(recovered.recovered).toBe(1);
    expect(await db.collection('execution_logs').findOne({ _id: id })).toMatchObject({ status: 'RETRYING', eventId: 'server-clock-lease' });
  });

  it('is not blocked by waiting rows that never had a lease', async () => {
    const logs = db.collection('execution_logs');
    await logs.insertMany(Array.from({ length: 5 }, (_, i) => ({
      status: 'PENDING', direction: 'OUTBOUND', startedAt: new Date(Date.now() - 600_000), errorMessage: `Waiting for conditions ${i}`,
    })));
    const { insertedId } = await logs.insertOne({
      status: 'PROCESSING', direction: 'OUTBOUND', startedAt: new Date(Date.now() - 300_000), attemptCount: 1,
      deliveryLeaseUntil: new Date(Date.now() - 1000), eventId: 'behind-waiting-rows',
    });
    await recoverStaleInFlightDeliveries(db, { limit: 5 });
    expect(await logs.findOne({ _id: insertedId })).toMatchObject({ status: 'RETRYING' });
  });
});
