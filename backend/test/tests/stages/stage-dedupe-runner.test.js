'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `stage_dedupe_test_${process.pid}`;
}
const mongodb = require('../../../src/mongodb');
const { ensureAllStageIndexes } = require('../../../src/stages/indexes');
const dedupe = require('../../../src/stages/runners/dedupe');

describe('dedupe runner validation', () => {
  it('requires a key and bounds the TTL window', () => {
    expect(dedupe.validate({ key: '{{ event.id }}', windowSeconds: 60 })).toEqual([]);
    expect(dedupe.validate({})).not.toEqual([]);
    expect(dedupe.validate({ key: 'x', windowSeconds: 31 * 86400 + 1 })).not.toEqual([]);
  });
});

describeMongo('dedupe runner (MongoDB)', () => {
  let db;
  beforeAll(async () => { db = await mongodb.connect(); await ensureAllStageIndexes(db); });
  afterAll(async () => { await db.dropDatabase(); await mongodb.close(); });
  beforeEach(async () => { await db.collection('stage_dedupe_keys').deleteMany({}); });

  it('allows only one concurrent claim for a rendered key and isolates orgs', async () => {
    const make = (orgId) => ({ orgId, meta: { integrationId: 'i' }, scope: { event: { id: 'same' } }, stage: { runner: { config: { key: '{{ event.id }}', windowSeconds: 60 } } } });
    const [a, b] = await Promise.all([dedupe.run(make(1)), dedupe.run(make(1))]);
    expect([a.outcome, b.outcome].sort()).toEqual(['ok', 'skipped']);
    expect((await dedupe.run(make(2))).outcome).toBe('ok');
  });
});
