'use strict';

const { createLogShipper } = require('../../src/log-store/shipper');

/** Poll an explicit condition (not a fixed number of ticks) so a loaded machine only makes the test slower, never wrong. */
async function waitFor(condition, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function cursor(rows) {
  return { sort() { return this; }, limit() { return this; }, toArray: async () => rows };
}

describe('ClickHouse shipper change stream reads', () => {
  it('rejects the removed polling mode', () => {
    expect(() => createLogShipper({ mode: 'poll' })).toThrow(/LOGS_SHIPPER_MODE=poll was removed/);
  });

  it('replays the first change after a ClickHouse failure before any resume token exists', async () => {
    const operationTime = { t: 10, i: 1 };
    const sourceDoc = { _id: 'first-after-outage', id: 'first-after-outage', orgId: 42, status: 'SUCCESS', createdAt: new Date(), updatedAt: new Date() };
    const event = { _id: { token: 1 }, operationType: 'insert', documentKey: { _id: sourceDoc._id }, clusterTime: { t: 11, i: 1 } };
    const checkpoints = new Map([['execution_logs', { watermark: new Date(Date.now() + 10_000) }]]); const watchOptions = []; let writes = 0;
    const stream = () => {
      let delivered = false; let waiting;
      return {
        next: () => {
          if (!delivered) { delivered = true; return Promise.resolve(event); }
          return new Promise((resolve) => { waiting = resolve; });
        },
        tryNext: async () => null,
        close: async () => { if (waiting) waiting(null); },
      };
    };
    const cursorFor = (rows) => ({ sort() { return this; }, limit() { return this; }, toArray: async () => rows });
    const idleStream = () => {
      let waiting;
      return { next: () => new Promise((resolve) => { waiting = resolve; }), tryNext: async () => null, close: async () => { if (waiting) waiting(null); } };
    };
    const collections = {
      execution_logs: {
        watch: (_pipeline, options) => { watchOptions.push(options); return stream(); },
        find: (query) => cursorFor(query._id?.$in ? [sourceDoc] : query.updatedAt ? [] : query.$or ? [] : [sourceDoc]),
      },
      delivery_attempts: { watch: idleStream, find: () => cursorFor([]) },
      log_store_lease: { findOneAndUpdate: async () => ({ value: { owner: 'first-outage' } }), updateOne: async () => ({ matchedCount: 1 }) },
      log_store_checkpoint: {
        findOne: async ({ _id }) => checkpoints.get(_id) || null,
        updateOne: async ({ _id }, update) => { checkpoints.set(_id, { ...(checkpoints.get(_id) || {}), ...update.$set }); return { matchedCount: 1 }; },
      },
    };
    const written = [];
    const shipper = createLogShipper({
      db: { collection: (name) => collections[name], command: async () => ({ operationTime }) },
      mode: 'change-stream', batchSize: 1, owner: 'first-outage', leaseMs: 5000, retryBackoffMs: 250,
      writer: { writeBatch: async (rows) => { writes += 1; if (writes === 1) throw new Error('ClickHouse unavailable'); written.push(...rows); }, flush: async () => {} },
    });

    await shipper.start();
    await waitFor(() => written.length === 1, 'the replayed change to be written');
    await shipper.stop();

    expect(writes).toBe(2);
    expect(watchOptions[0]).toEqual({ startAtOperationTime: operationTime });
    expect(watchOptions[1]).toEqual({ startAtOperationTime: operationTime });
    expect(written.map((row) => row.id)).toEqual(['first-after-outage']);
  });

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
    await waitFor(() => written.length > 0, 'the first change to be written');
    await shipper.stop();

    expect(written).toHaveLength(1);
    expect(execution.find).toHaveBeenCalledWith({ _id: { $in: ['row-1'] } });
    expect(calls.find((call) => call.pipeline).pipeline).toEqual([
      { $match: { operationType: { $in: ['insert', 'update', 'replace'] } } },
      { $project: { _id: 1, operationType: 1, ns: 1, documentKey: 1 } },
    ]);
    expect(calls.find((call) => call.pipeline).options).not.toHaveProperty('fullDocument');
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
    // The catch-up scan alone writes both rows and counts the oversize event, so those are not
    // enough: stop() before the restarted stream handles its event leaves no resume token behind.
    await waitFor(() => written.length >= 2 && shipper.status().oversizedEvents > 0, 'the watermark scan to write both rows');
    await waitFor(() => watchCount >= 2, 'the stream to restart');
    await waitFor(() => Boolean((checkpoint.get('execution_logs') || {}).resumeToken), 'the restarted stream to save a resume token');
    await shipper.stop();

    expect(shipper.status().oversizedEvents).toBe(1);
    expect(written.map((row) => row.id)).toEqual(expect.arrayContaining(['row-2', 'row-3']));
    expect(watchCount).toBeGreaterThanOrEqual(2);
    expect(warnings.some((entry) => /exceeded MongoDB size limits/.test(entry[1]))).toBe(true);
    expect(checkpoint.get('execution_logs').resumeToken).toBeTruthy();
  });
});
