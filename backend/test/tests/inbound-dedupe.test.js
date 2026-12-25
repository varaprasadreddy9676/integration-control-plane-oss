'use strict';

const { createInboundDedupeKey } = require('../../src/services/inbound-deduplication');

describe('inbound request deduplication key', () => {
  const key = (request) => createInboundDedupeKey({ orgId: 3, ...request });

  it('uses the idempotency header first, then the configured payload id', () => {
    const body = { id: 'p-1' };
    expect(key({ headers: { 'Idempotency-Key': 'i-1' }, body, payloadIdPath: 'id' })).not.toBe(key({ headers: { 'idempotency-key': 'i-2' }, body, payloadIdPath: 'id' }));
    expect(key({ body, payloadIdPath: 'id' })).toBe(key({ body: { id: 'p-1', note: 'changed' }, payloadIdPath: 'id' }));
    expect(key({ body, payloadIdPath: 'id' })).not.toBe(createInboundDedupeKey({ orgId: 4, body, payloadIdPath: 'id' }));
  });

  it('gives no key to a request the caller did not identify, even with a signature', () => {
    expect(key({ headers: { 'x-signature': 'sig' }, body: { n: 1 } })).toBeNull();
    expect(key({ body: { n: 1 }, payloadIdPath: 'id' })).toBeNull();
  });
});

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;

describeMongo('Mongo inbound request deduplication', () => {
  let client;
  let db;
  beforeAll(async () => {
    const { MongoClient } = require('mongodb');
    client = new MongoClient(TEST_URI);
    await client.connect();
    db = client.db(`inbound_dedupe_${process.pid}`);
  });

  afterAll(async () => {
    if (db) await db.collection('inbound_request_dedup').deleteMany({});
    if (client) await client.close();
  });

  it('claims 1000 concurrent identical requests exactly once in MongoDB', async () => {
    const { claimInboundRequest } = require('../../src/services/inbound-deduplication');
    const collection = db.collection('inbound_request_dedup');
    await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    const result = await Promise.all(Array.from({ length: 1000 }, () => claimInboundRequest(db, {
      orgId: 51, integrationId: 'inbound-1', headers: { 'idempotency-key': 'same-event' }, body: {},
    })));
    expect(result.filter((entry) => entry.claimed)).toHaveLength(1);
  }, 30000);

  it('frees the claim after a failure, and tells a repeat whether the first one finished', async () => {
    const { claimInboundRequest, settleInboundClaim } = require('../../src/services/inbound-deduplication');
    const input = { orgId: 51, integrationId: 'inbound-2', headers: { 'idempotency-key': 'retry-me' } };
    const first = await claimInboundRequest(db, input);
    expect(await claimInboundRequest(db, input)).toMatchObject({ claimed: false, completed: false });
    await settleInboundClaim(db, first.key, false);
    expect(await claimInboundRequest(db, input)).toMatchObject({ claimed: true });
    await settleInboundClaim(db, first.key, true);
    expect(await claimInboundRequest(db, input)).toMatchObject({ claimed: false, completed: true });
    const later = new Date(Date.now() + 11 * 60 * 1000);
    expect(await claimInboundRequest(db, input, later)).toMatchObject({ claimed: true });
    expect(await claimInboundRequest(db, input, later)).toMatchObject({ claimed: false, completed: false });
  });
});
