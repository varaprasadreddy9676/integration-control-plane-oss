'use strict';

const { createLogShipper } = require('../../src/log-store/shipper');

async function waitFor(condition, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const cursor = (rows) => ({ sort() { return this; }, limit() { return this; }, toArray: async () => rows });

function streamOf(events) {
  const queue = [...events]; let waiting;
  return {
    next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((resolve) => { waiting = resolve; })),
    tryNext: async () => (queue.length ? queue.shift() : null),
    close: async () => { if (waiting) waiting(null); },
  };
}

function setup({ startWatermark, docs, events }) {
  const checkpoints = new Map([['execution_logs', { watermark: startWatermark, watermarkId: 'start' }]]);
  const written = [];
  const collections = {
    execution_logs: { watch: () => streamOf(events), find: (query) => cursor(query._id && query._id.$in ? docs : []) },
    delivery_attempts: { watch: () => streamOf([]), find: () => cursor([]) },
    log_store_lease: { findOneAndUpdate: async () => ({ value: { owner: 'wm' } }), updateOne: async () => ({ matchedCount: 1 }) },
    log_store_checkpoint: {
      findOne: async ({ _id }) => checkpoints.get(_id) || null,
      updateOne: async ({ _id }, update) => { checkpoints.set(_id, { ...(checkpoints.get(_id) || {}), ...update.$set }); return { matchedCount: 1 }; },
    },
  };
  const shipper = createLogShipper({
    db: { collection: (name) => collections[name] },
    mode: 'change-stream', batchSize: 8, owner: 'wm', leaseMs: 5000, retryBackoffMs: 250,
    writer: { writeBatch: async (rows) => written.push(...rows), flush: async () => {} },
    log: () => {},
  });
  return { shipper, written, checkpoints };
}

describe('ClickHouse shipper copy bookmark (watermark)', () => {
  it('never moves back when a change touches an older log', async () => {
    const newer = new Date('2026-12-05T10:00:00Z');
    const older = { _id: 'old', id: 'old', orgId: 1, status: 'SUCCESS', createdAt: new Date('2026-12-05T09:00:00Z'), updatedAt: new Date('2026-12-05T09:00:00Z') };
    const { shipper, written, checkpoints } = setup({
      startWatermark: newer,
      docs: [older],
      events: [{ _id: { token: 1 }, operationType: 'update', documentKey: { _id: 'old' } }],
    });
    await shipper.start();
    await waitFor(() => written.length === 1 && checkpoints.get('execution_logs').resumeToken, 'the change to be copied');
    await shipper.stop();
    expect(new Date(checkpoints.get('execution_logs').watermark).toISOString()).toBe(newer.toISOString());
  });

  it('moves to the newest log in a batch, not the last one in the batch', async () => {
    const a = { _id: 'a', id: 'a', orgId: 1, status: 'SUCCESS', createdAt: new Date('2026-12-05T10:05:00Z'), updatedAt: new Date('2026-12-05T10:05:00Z') };
    const b = { _id: 'b', id: 'b', orgId: 1, status: 'SUCCESS', createdAt: new Date('2026-12-05T10:01:00Z'), updatedAt: new Date('2026-12-05T10:01:00Z') };
    const { shipper, written, checkpoints } = setup({
      startWatermark: new Date('2026-12-05T10:00:00Z'),
      docs: [a, b],
      events: [
        { _id: { token: 1 }, operationType: 'insert', documentKey: { _id: 'a' } },
        { _id: { token: 2 }, operationType: 'update', documentKey: { _id: 'b' } },
      ],
    });
    await shipper.start();
    await waitFor(() => written.length === 2 && checkpoints.get('execution_logs').resumeToken, 'both changes to be copied');
    await shipper.stop();
    const cp = checkpoints.get('execution_logs');
    expect(new Date(cp.watermark).toISOString()).toBe(a.updatedAt.toISOString());
    expect(cp.watermarkId).toBe('a');
  });
});
