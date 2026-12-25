'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `lookups_pages_${process.pid}`;
}

const mongodb = require('../../src/mongodb');
const lookups = require('../../src/data/lookups');

jest.setTimeout(30000);

describeMongo('lookup pages (MongoDB)', () => {
  let db;
  beforeAll(async () => { db = await mongodb.connect(); await mongodb.ensureIndexes(); });
  afterAll(async () => { await db?.dropDatabase(); await mongodb.close(); });

  it('do not overlap when an import gave every row the same time, and the total covers all of them', async () => {
    const at = new Date();
    await db.collection('lookups').insertMany(Array.from({ length: 25 }, (_unused, n) => ({
      orgId: 5, type: n < 23 ? 'T' : 'OTHER', source: { id: `s${n}` }, target: { id: 't' }, isActive: true, createdAt: at, updatedAt: at,
    })));
    const seen = [];
    for (const page of [1, 2, 3]) seen.push(...(await lookups.listLookups(5, { type: 'T', page, limit: 10 })).map((row) => row.source.id));
    expect(seen).toHaveLength(23);
    expect(new Set(seen).size).toBe(23);
    expect(await lookups.countLookups(5, { type: 'T' })).toBe(23);
  });
});
