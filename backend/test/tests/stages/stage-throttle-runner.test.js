'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `stage_throttle_test_${process.pid}`;
}
const mongodb = require('../../../src/mongodb');
const { ensureAllStageIndexes } = require('../../../src/stages/indexes');
const throttle = require('../../../src/stages/runners/throttle');

describe('throttle runner validation', () => {
  it('applies the documented defaults and bounds', () => {
    expect(throttle.validate({})).toEqual([]);
    expect(throttle.validate({ max: 0 })).not.toEqual([]);
    expect(throttle.validate({ window: 31 * 86400 + 1 })).not.toEqual([]);
    expect(throttle.validate({ window: 'dynamic' })).not.toEqual([]);
  });
});

describeMongo('throttle runner (MongoDB)', () => {
  let db;
  beforeAll(async () => { db = await mongodb.connect(); await ensureAllStageIndexes(db); });
  afterAll(async () => { await db.dropDatabase(); await mongodb.close(); });
  beforeEach(async () => { await db.collection('stage_throttle_windows').deleteMany({}); });

  it('allows exactly one of two concurrent runs at max=1 and records the window end', async () => {
    const ctx = { orgId: 7, meta: { integrationId: 'integration-1' }, scope: { event: { recipientId: 'patient-9' } }, stage: { runner: { config: { window: 60, max: 1, outcome: 'skip_rest' } } } };
    const results = await Promise.all([throttle.run(ctx), throttle.run(ctx)]);
    expect(results.map((result) => result.value.status).sort()).toEqual(['ALLOWED', 'THROTTLED']);
    const blocked = results.find((result) => result.value.status === 'THROTTLED');
    expect(blocked.value.data).toMatchObject({ branch: 'skip_rest', windowEndsAt: expect.any(String) });
    expect(await db.collection('stage_throttle_windows').countDocuments({ orgId: 7 })).toBe(1);
  });

  it('skips and traces a missing recipient key', async () => {
    const result = await throttle.run({ orgId: 7, meta: { integrationId: 'i' }, scope: { event: {} }, stage: { runner: { config: {} } } });
    expect(result.outcome).toBe('skipped');
    expect(result.reason).toMatch(/recipient key is missing/);
  });
});
