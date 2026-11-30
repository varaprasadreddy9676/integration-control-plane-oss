'use strict';

const { createInboundDedupeKey } = require('../../src/services/inbound-deduplication');

describe('inbound request deduplication key', () => {
  it('prefers idempotency key, then payload identity, then signature and body hash', () => {
    expect(createInboundDedupeKey({ orgId: 3, headers: { 'idempotency-key': 'i-1' }, body: { id: 'p-1' }, payloadIdPath: 'id' })).not.toBe(createInboundDedupeKey({ orgId: 3, headers: { 'idempotency-key': 'i-2' }, body: { id: 'p-1' }, payloadIdPath: 'id' }));
    expect(createInboundDedupeKey({ orgId: 3, headers: {}, body: { id: 'p-1' }, payloadIdPath: 'id' })).toBe(createInboundDedupeKey({ orgId: 3, headers: {}, body: { id: 'p-1' }, payloadIdPath: 'id' }));
    expect(createInboundDedupeKey({ orgId: 3, headers: { 'x-signature': 'sig' }, body: { n: 1 } })).toBe(createInboundDedupeKey({ orgId: 3, headers: { 'x-signature': 'sig' }, body: { n: 1 } }));
  });

  it('claims 1000 concurrent identical requests exactly once', async () => {
    const rows = new Set();
    const db = { collection: () => ({ insertOne: async (row) => { if (rows.has(row._id)) throw Object.assign(new Error('duplicate'), { code: 11000 }); rows.add(row._id); } }) };
    const results = await Promise.all(Array.from({ length: 1000 }, () => require('../../src/services/inbound-deduplication').claimInboundRequest(db, { orgId: 3, integrationId: 'int-1', headers: {}, body: { probe: 'same' } }, new Date('2026-11-29T12:00:00Z'))));
    expect(results.filter((result) => result.claimed)).toHaveLength(1);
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
      orgId: 51, integrationId: 'inbound-1', headers: {}, body: { eventId: 'same-event' },
    })));
    expect(result.filter((entry) => entry.claimed)).toHaveLength(1);
  }, 30000);
});
