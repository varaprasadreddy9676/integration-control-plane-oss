'use strict';

const { createLogShipper } = require('../../src/log-store/shipper');

jest.mock('../../src/mongodb', () => ({ getDb: () => global.__shipperCurrentDb }));

function fakeDb(owner = 'reconnect-test', rows = [], watchErrors = false) {
  const calls = [];
  const lease = {
    findOneAndUpdate: jest.fn(async () => ({ value: { _id: 'execution_logs', owner } })),
    updateOne: jest.fn(async () => ({ matchedCount: 1 })),
  };
  const checkpoint = { findOne: jest.fn(async () => null), updateOne: jest.fn(async () => ({})) };
  const logs = {
    find: jest.fn(() => ({ sort() { return this; }, limit() { return this; }, toArray: async () => rows })),
    watch: jest.fn(() => {
      if (watchErrors) throw new Error('simulated Mongo reconnect');
      let finish;
      return { next: () => new Promise((resolve) => { finish = resolve; }), tryNext: async () => null, close: async () => { if (finish) finish(null); } };
    }),
  };
  const idleLogs = { find: jest.fn(() => ({ sort() { return this; }, limit() { return this; }, toArray: async () => [] })), watch: logs.watch };
  return {
    calls,
    collection: jest.fn((name) => { calls.push(name); return ({ log_store_lease: lease, log_store_checkpoint: checkpoint, execution_logs: logs, delivery_attempts: idleLogs })[name]; }),
  };
}

test('fetches Mongo collections from the current Db handle after reconnect', async () => {
  global.__shipperCurrentDb = fakeDb('reconnect-test', [], true);
  const replacementDb = fakeDb();
  const shipper = createLogShipper({
    writer: { writeBatch: async () => {}, flush: async () => {} },
    mode: 'change-stream',
    retryBackoffMs: 250,
    leaseMs: 6000,
    owner: 'reconnect-test',
  });

  await shipper.start();
  global.__shipperCurrentDb = replacementDb;
  await new Promise((resolve) => setTimeout(resolve, 350));
  await shipper.stop();

  expect(replacementDb.calls).toContain('execution_logs');
  expect(replacementDb.calls).toContain('log_store_checkpoint');
  delete global.__shipperCurrentDb;
});

test('reports change-stream mode while change streams are active', async () => {
  global.__shipperCurrentDb = fakeDb('stream-mode');
  const shipper = createLogShipper({ mode: 'auto', writer: { writeBatch: async () => {}, flush: async () => {} }, owner: 'stream-mode' });
  await shipper.start();
  expect(shipper.status().mode).toBe('change-stream');
  await shipper.stop();
  delete global.__shipperCurrentDb;
});

test('reports zero lag when both Mongo collections are idle', async () => {
  global.__shipperCurrentDb = fakeDb('idle-lag');
  const shipper = createLogShipper({ mode: 'change-stream', writer: { writeBatch: async () => {}, flush: async () => {} }, owner: 'idle-lag' });
  await shipper.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect((await shipper.refreshStatus()).lagSeconds).toBe(0);
  await shipper.stop();
  delete global.__shipperCurrentDb;
});

test('lag rises during a writer outage and queued counts each row once', async () => {
  let now = Date.now();
  const old = new Date(now - 60_000);
  global.__shipperCurrentDb = fakeDb('outage', [{ _id: 'old-row', id: 'old-row', orgId: 7, status: 'SUCCESS', createdAt: old, updatedAt: old }]);
  const shipper = createLogShipper({
    mode: 'change-stream', retryBackoffMs: 250, leaseMs: 6000, owner: 'outage', now: () => new Date(now),
    writer: { writeBatch: async () => { throw new Error('ClickHouse unavailable'); }, flush: async () => {} },
  });
  await shipper.start();
  await new Promise((resolve) => {
    const deadline = Date.now() + 5000;
    const check = () => {
      if (shipper.status().queued === 1 || Date.now() >= deadline) return resolve();
      setTimeout(check, 5);
    };
    check();
  });
  expect(shipper.status().queued).toBe(1);
  expect(shipper.status().written).toBe(0);
  now += 60_000;
  await new Promise((resolve) => setTimeout(resolve, 1050));
  expect((await shipper.refreshStatus()).lagSeconds).toBeGreaterThanOrEqual(119);
  expect(shipper.status().queued).toBe(1);
  await shipper.stop();
  delete global.__shipperCurrentDb;
});
