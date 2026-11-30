'use strict';

const { createLogShipper } = require('../../src/log-store/shipper');

function cursor(rows) {
  return { sort() { return this; }, limit() { return this; }, toArray: async () => rows };
}

describe('ClickHouse shipper change stream reads', () => {
  it('projects change metadata and fetches full documents by id in a bounded batch', async () => {
    const sourceDoc = { _id: 'row-1', id: 'row-1', orgId: 42, status: 'SUCCESS', createdAt: new Date(), updatedAt: new Date() };
    const event = { _id: { token: 1 }, operationType: 'insert', ns: { coll: 'execution_logs' }, documentKey: { _id: 'row-1' } };
    const makeStream = (firstEvent) => {
      let resolveNext;
      return {
        next: () => new Promise((resolve) => { resolveNext = resolve; if (firstEvent) { const next = firstEvent; firstEvent = null; setImmediate(() => resolve(next)); } }),
        tryNext: async () => null,
        close: async () => { if (resolveNext) resolveNext(null); },
      };
    };
    const calls = [];
    const execution = {
      watch: jest.fn((pipeline, options) => { calls.push({ pipeline, options }); return makeStream(event); }),
      find: jest.fn((query) => { calls.push({ query }); return cursor(query._id && query._id.$in ? [sourceDoc] : []); }),
    };
    const checkpoint = new Map();
    const collections = {
      execution_logs: execution,
      delivery_attempts: { watch: jest.fn(() => makeStream(null)), find: jest.fn(() => cursor([])) },
      log_store_lease: {
        findOneAndUpdate: async () => ({ value: { owner: 'unit' } }),
        updateOne: async () => ({ matchedCount: 1 }),
      },
      log_store_checkpoint: {
        findOne: async ({ _id }) => checkpoint.get(_id) || null,
        updateOne: async ({ _id }, update) => { checkpoint.set(_id, { ...(checkpoint.get(_id) || {}), ...update.$set }); return { matchedCount: 1 }; },
      },
    };
    const db = { collection: (name) => collections[name] };
    const written = [];
    const shipper = createLogShipper({
      db, mode: 'change-stream', batchSize: 8, owner: 'unit', leaseMs: 5000,
      writer: { writeBatch: async (rows) => written.push(...rows), flush: async () => {} },
      log: () => {},
    });

    await shipper.start();
    for (let i = 0; i < 50 && written.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    await shipper.stop();

    expect(written).toHaveLength(1);
    expect(execution.find).toHaveBeenCalledWith({ _id: { $in: ['row-1'] } });
    expect(calls[0].pipeline).toEqual([
      { $match: { operationType: { $in: ['insert', 'update', 'replace'] } } },
      { $project: { _id: 1, operationType: 1, ns: 1, documentKey: 1 } },
    ]);
    expect(calls[0].options).not.toHaveProperty('fullDocument');
  });

  it('recovers from an oversized getMore with a watermark scan and ships later rows', async () => {
    const docs = ['row-2', 'row-3'].map((id) => ({ _id: id, id, orgId: 42, status: 'SUCCESS', createdAt: new Date(), updatedAt: new Date() }));
    const makeStream = (next) => {
      let resolveNext;
      return {
        next: () => new Promise((resolve, reject) => { resolveNext = resolve; next(resolve, reject); }),
        tryNext: async () => null,
        close: async () => { if (resolveNext) resolveNext(null); },
      };
    };
    let watchCount = 0;
    const execution = {
      watch: jest.fn(() => {
        watchCount += 1;
        if (watchCount === 1) return makeStream((_resolve, reject) => setImmediate(() => reject(new Error('Serializing Document failed: size 31476041 exceeds maximum 16793600'))));
        return makeStream((resolve) => setImmediate(() => resolve({
          _id: { token: watchCount }, operationType: 'update', ns: { coll: 'execution_logs' }, documentKey: { _id: 'row-3' },
        })));
      }),
      find: jest.fn((query) => {
        const rows = query.$or ? [] : query._id && query._id.$in
          ? docs.filter((doc) => query._id.$in.includes(doc._id))
          : docs.filter((doc) => !query.updatedAt || doc.updatedAt >= query.updatedAt.$gte);
        return cursor(rows);
      }),
    };
    const checkpoint = new Map();
    const collections = {
      execution_logs: execution,
      delivery_attempts: { watch: jest.fn(() => makeStream((resolve) => setImmediate(() => resolve(null)))), find: jest.fn(() => cursor([])) },
      log_store_lease: { findOneAndUpdate: async () => ({ value: { owner: 'recovery' } }), updateOne: async () => ({ matchedCount: 1 }) },
      log_store_checkpoint: {
        findOne: async ({ _id }) => checkpoint.get(_id) || null,
        updateOne: async ({ _id }, update) => {
          const current = { ...(checkpoint.get(_id) || {}), ...(update.$set || {}) };
          Object.keys(update.$unset || {}).forEach((key) => delete current[key]);
          checkpoint.set(_id, current);
          return { matchedCount: 1 };
        },
      },
    };
    const written = [];
    const warnings = [];
    const shipper = createLogShipper({
      db: { collection: (name) => collections[name], command: async () => ({ operationTime: { t: 10, i: 1 } }) },
      mode: 'change-stream', batchSize: 8, owner: 'recovery', leaseMs: 5000,
      writer: { writeBatch: async (rows) => written.push(...rows), flush: async () => {} },
      log: (...args) => warnings.push(args),
    });

    await shipper.start();
    for (let i = 0; i < 100 && (written.length < 2 || shipper.status().oversizedEvents === 0); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    await shipper.stop();

    expect(shipper.status().oversizedEvents).toBe(1);
    expect(written.map((row) => row.id)).toEqual(expect.arrayContaining(['row-2', 'row-3']));
    expect(watchCount).toBeGreaterThanOrEqual(2);
    expect(warnings.some((entry) => /exceeded MongoDB size limits/.test(entry[1]))).toBe(true);
    expect(checkpoint.get('execution_logs').resumeToken).toBeTruthy();
  });
});
