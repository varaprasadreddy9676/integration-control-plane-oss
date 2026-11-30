'use strict';

const { createRecoveryJobs } = require('../../src/services/ops-recovery-jobs');

function fakeCollection(initial = []) {
  const rows = new Map(initial.map((row) => [row._id, { ...row }]));
  return {
    rows,
    async insertOne(doc) { rows.set(doc._id, { ...doc }); return { insertedId: doc._id }; },
    async findOne(query) {
      const row = rows.get(query._id);
      return row && row.orgId === query.orgId ? { ...row } : null;
    },
    async findOneAndUpdate(query, update) {
      const row = rows.get(query._id);
      if (!row || (query.orgId !== undefined && row.orgId !== query.orgId)) return { value: null };
      const matchesState = !query.status || (Array.isArray(query.status.$in) && query.status.$in.includes(row.status));
      const matchesOr = !query.$or || query.$or.some((part) => part.status === row.status || (part.status === 'RUNNING' && row.status === 'RUNNING' && row.leaseUntil <= part.leaseUntil.$lte));
      if (!matchesState || !matchesOr) return { value: null };
      Object.assign(row, update.$set || {});
      return { value: { ...row } };
    },
    async updateOne(query, update) {
      const row = rows.get(query._id);
      if (!row || (query.orgId !== undefined && query.orgId !== row.orgId)) return { modifiedCount: 0 };
      if (query.status?.$in && !query.status.$in.includes(row.status)) return { modifiedCount: 0 };
      if (typeof query.status === 'string' && query.status !== row.status) return { modifiedCount: 0 };
      Object.assign(row, update.$set || {});
      for (const key of Object.keys(update.$inc || {})) row[key] = (row[key] || 0) + update.$inc[key];
      return { modifiedCount: 1 };
    },
  };
}

describe('durable bulk recovery jobs', () => {
  it('resumes a leased job after restart and reports per-row progress', async () => {
    const collection = fakeCollection();
    const claimsCollection = fakeCollection();
    const jobs = createRecoveryJobs({ collection, claimsCollection, replay: async () => ({ success: true }), wait: async () => {} });
    const job = await jobs.create({ orgId: 7, candidateIds: ['a', 'b', 'c'], ratePerSecond: 100 });
    await jobs.process(job._id, { maxItems: 1 });

    const restarted = createRecoveryJobs({ collection, claimsCollection, replay: async () => ({ success: true }), wait: async () => {} });
    await restarted.process(job._id);
    expect(await restarted.get(job._id, 7)).toMatchObject({ total: 3, done: 3, failed: 0, status: 'COMPLETED' });
  });

  it('stops claiming deliveries after cancellation', async () => {
    const collection = fakeCollection();
    const claimsCollection = fakeCollection();
    const replay = jest.fn(async () => ({ success: true }));
    const jobs = createRecoveryJobs({ collection, claimsCollection, replay, wait: async () => {} });
    const job = await jobs.create({ orgId: 7, candidateIds: ['a', 'b', 'c'], ratePerSecond: 100 });
    await jobs.cancel(job._id, 7);
    await jobs.process(job._id);
    expect(replay).not.toHaveBeenCalled();
    expect(await jobs.get(job._id, 7)).toMatchObject({ status: 'CANCELLED', done: 0 });
  });

  it('does not reveal or cancel another tenant job', async () => {
    const collection = fakeCollection();
    const claimsCollection = fakeCollection();
    const jobs = createRecoveryJobs({ collection, claimsCollection, replay: async () => ({ success: true }), wait: async () => {} });
    const job = await jobs.create({ orgId: 7, candidateIds: ['a'], ratePerSecond: 1 });
    expect(await jobs.get(job._id, 8)).toBeNull();
    expect(await jobs.cancel(job._id, 8)).toBe(false);
    expect(await jobs.get(job._id, 7)).toMatchObject({ orgId: 7, status: 'QUEUED' });
  });

  it('supports the full 10,000-row cap without losing candidate identifiers', async () => {
    const collection = fakeCollection();
    const claimsCollection = fakeCollection();
    const jobs = createRecoveryJobs({ collection, claimsCollection, replay: async () => ({ success: true }), wait: async () => {} });
    const ids = Array.from({ length: 10000 }, (_, index) => `row-${index}`);
    const job = await jobs.create({ orgId: 7, candidateIds: ids, ratePerSecond: 100 });
    expect(job.total).toBe(10000);
    expect(collection.rows.get(job._id).candidateIds).toHaveLength(10000);
  });
});
