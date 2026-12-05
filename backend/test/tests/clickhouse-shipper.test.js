'use strict';

const { describeLive, createEnvironment, waitFor, wait } = require('./helpers/clickhouse-live');
const { createDeliveryLogWriter } = require('../../src/log-store/clickhouse/writer');
const { createLogShipper } = require('../../src/log-store/shipper');

describeLive('MongoDB ClickHouse shipper', () => {
  let env;
  beforeAll(async () => { env = await createEnvironment('ch_shipper'); }, 30000);
  afterAll(async () => { if (env) await env.close(); }, 30000);

  function writer() { return createDeliveryLogWriter({ client: env.client, table: env.table, batchSize: 20 }); }
  async function row(id) { const rows = await env.client.query(`SELECT argMax(status, version) AS status, argMax(stage_summary, version) AS stage_summary FROM ${env.table} WHERE id = {id:String} GROUP BY id FORMAT JSONEachRow`, { id }); return rows[0]; }

  it('tails change streams and resumes from the stored token after restart', async () => {
    const w = writer();
    const shipper = createLogShipper({ db: env.mongo, client: env.client, writer: w, table: env.table, mode: 'change-stream', batchSize: 1, leaseMs: 6000, owner: 'restart-a' });
    await shipper.start(); await wait(100);
    await env.mongo.collection('execution_logs').insertOne({ _id: 'resume-1', id: 'resume-1', orgId: 91, status: 'PENDING', createdAt: new Date(), updatedAt: new Date() });
    await waitFor(async () => row('resume-1'));
    const checkpoint = await env.mongo.collection('log_store_checkpoint').findOne({ _id: 'execution_logs' });
    expect(checkpoint.resumeToken).toBeTruthy();
    await shipper.stop(); await w.stop();

    const w2 = writer();
    const restarted = createLogShipper({ db: env.mongo, client: env.client, writer: w2, table: env.table, mode: 'change-stream', batchSize: 1, leaseMs: 6000, owner: 'restart-b' });
    await restarted.start(); await wait(100);
    await env.mongo.collection('execution_logs').updateOne({ _id: 'resume-1' }, { $set: { status: 'SUCCESS', updatedAt: new Date() } });
    await waitFor(async () => { const found = await row('resume-1'); return found && found.status === 'SUCCESS'; });
    await restarted.stop(); await w2.stop();
  }, 30000);

  it('sends many change events in a few inserts, not one insert per event', async () => {
    const calls = [];
    const w = { writeBatch: async (rows, table) => { calls.push(rows.length); return env.client.insert(table, rows); }, flush: async () => {} };
    const shipper = createLogShipper({ db: env.mongo, client: env.client, writer: w, table: env.table, mode: 'change-stream', batchSize: 100, leaseMs: 6000, owner: 'batching' });
    await shipper.start(); await wait(150);
    const docs = Array.from({ length: 60 }, (_, i) => ({ _id: `batch-${i}`, id: `batch-${i}`, orgId: 95, status: 'SUCCESS', createdAt: new Date(), updatedAt: new Date() }));
    await env.mongo.collection('execution_logs').insertMany(docs);
    await waitFor(async () => (await row('batch-59')) && (await row('batch-0')));
    await shipper.stop();
    const executionInserts = calls.filter((count) => count > 0);
    expect(executionInserts.reduce((sum, count) => sum + count, 0)).toBeGreaterThanOrEqual(60);
    expect(executionInserts.length).toBeLessThan(30);
  }, 30000);

  it('lets a standby take over once the active shipper stops renewing its lease', async () => {
    const w = writer();
    const active = createLogShipper({ db: env.mongo, client: env.client, writer: w, table: env.table, mode: 'change-stream', retryBackoffMs: 100, leaseMs: 5000, owner: 'active-one' });
    const standby = createLogShipper({ db: env.mongo, client: env.client, writer: w, table: env.table, mode: 'change-stream', retryBackoffMs: 100, leaseMs: 5000, owner: 'standby-two' });
    await active.start();
    await standby.start();
    expect(standby.status().leaseOwner).toBeNull();
    // The active instance dies without releasing: its lease must simply expire.
    await env.mongo.collection('log_store_lease').updateOne({ _id: 'execution_logs' }, { $set: { owner: 'active-one', lockedUntil: new Date(Date.now() + 500) } });
    await active.stop();
    await env.mongo.collection('log_store_lease').updateOne({ _id: 'execution_logs' }, { $set: { owner: 'dead-one', lockedUntil: new Date(Date.now() + 500) } });
    await waitFor(async () => standby.status().leaseOwner === 'standby-two', 15000);
    await env.mongo.collection('execution_logs').insertOne({ _id: 'standby-1', id: 'standby-1', orgId: 96, status: 'SUCCESS', createdAt: new Date(), updatedAt: new Date() });
    await waitFor(async () => row('standby-1'), 15000);
    await standby.stop(); await w.stop();
  }, 40000);

  it('keeps the checkpoint unchanged during a ClickHouse write failure, then recovers', async () => {
    let unavailable = true;
    const w = { writeBatch: async (rows, table) => { if (unavailable) throw new Error('simulated ClickHouse outage'); return env.client.insert(table, rows); }, flush: async () => {} };
    const shipper = createLogShipper({ db: env.mongo, client: env.client, writer: w, table: env.table, mode: 'change-stream', batchSize: 1, leaseMs: 6000, retryBackoffMs: 100, owner: 'outage' });
    await shipper.start(); await wait(100);
    const prior = await env.mongo.collection('log_store_checkpoint').findOne({ _id: 'execution_logs' });
    await env.mongo.collection('execution_logs').insertOne({ _id: 'outage-1', id: 'outage-1', orgId: 92, status: 'FAILED', createdAt: new Date(), updatedAt: new Date() });
    await waitFor(async () => shipper.status().lastError);
    const during = await env.mongo.collection('log_store_checkpoint').findOne({ _id: 'execution_logs' });
    expect(during && during.resumeToken).toEqual(prior && prior.resumeToken);
    unavailable = false;
    await waitFor(async () => row('outage-1'));
    await shipper.stop();
  }, 30000);

  it('catches up after an invalid resume token and reports the gap', async () => {
    await env.mongo.collection('execution_logs').insertOne({ _id: 'gap-1', id: 'gap-1', orgId: 93, status: 'SUCCESS', createdAt: new Date(), updatedAt: new Date() });
    await env.mongo.collection('log_store_checkpoint').updateOne({ _id: 'execution_logs' }, { $set: { resumeToken: { invalidResumeToken: true }, watermark: new Date(Date.now() - 10000) } }, { upsert: true });
    const warnings = [];
    const w = writer();
    const shipper = createLogShipper({ db: env.mongo, client: env.client, writer: w, table: env.table, mode: 'change-stream', batchSize: 1, leaseMs: 6000, owner: 'invalid-token', log: (...args) => warnings.push(args) });
    await shipper.start();
    await waitFor(async () => row('gap-1'));
    await waitFor(async () => warnings.some((entry) => /gap catch-up/.test(entry[1] || '')));
    expect((await env.mongo.collection('log_store_checkpoint').findOne({ _id: 'execution_logs' })).resumeToken).toBeUndefined();
    await shipper.stop(); await w.stop();
  }, 30000);

  it('tails updatedAt changes and permits only one active lease holder', async () => {
    const firstWriter = writer(); const secondWriter = writer();
    const options = { db: env.mongo, client: env.client, table: env.table, mode: 'change-stream', batchSize: 10, retryBackoffMs: 100, leaseMs: 6000 };
    const first = createLogShipper({ ...options, writer: firstWriter, owner: 'lease-first' });
    const second = createLogShipper({ ...options, writer: secondWriter, owner: 'lease-second' });
    await first.start(); await second.start();
    expect(first.status().leaseOwner).toBe('lease-first');
    expect(second.status().leaseOwner).toBeNull();
    await env.mongo.collection('execution_logs').insertOne({ _id: 'poll-1', id: 'poll-1', orgId: 94, status: 'FAILED', createdAt: new Date(), updatedAt: new Date() });
    await waitFor(async () => row('poll-1'));
    await first.stop(); await second.stop(); await firstWriter.stop(); await secondWriter.stop();
  }, 30000);

  it('contains ClickHouse errors instead of throwing into the application', async () => {
    const w = { writeBatch: async () => { throw new Error('unavailable'); }, flush: async () => {} };
    const shipper = createLogShipper({ db: env.mongo, client: env.client, writer: w, table: env.table, mode: 'change-stream', batchSize: 1, leaseMs: 6000, retryBackoffMs: 100, owner: 'contained-error' });
    await expect(shipper.start()).resolves.toBe(shipper);
    await wait(100);
    await env.mongo.collection('execution_logs').insertOne({ _id: 'contained-1', id: 'contained-1', orgId: 95, status: 'FAILED', createdAt: new Date(), updatedAt: new Date() });
    await waitFor(async () => shipper.status().lastError);
    expect(shipper.status().lastError).toBe('unavailable');
    await shipper.stop();
  }, 30000);
});

describeLive('MongoDB ClickHouse shipper: failure handling', () => {
  let env;
  beforeAll(async () => { env = await createEnvironment('ch_shipper_fail'); }, 30000);
  afterAll(async () => { if (env) await env.close(); }, 30000);
  async function row(id) { const rows = await env.client.query(`SELECT argMax(status, version) AS status FROM ${env.table} WHERE id = {id:String} GROUP BY id FORMAT JSONEachRow`, { id }); return rows[0]; }
  const rejected = (message) => Object.assign(new Error(message), { status: 400, name: 'ClickHouseError' });

  it('skips a document ClickHouse rejects, ships the rest, and moves on', async () => {
    const w = { writeBatch: async (rows, table) => { if (rows.some((r) => r.id === 'poison')) throw rejected('Cannot parse input'); return env.client.insert(table, rows); }, flush: async () => {} };
    const shipper = createLogShipper({ db: env.mongo, client: env.client, writer: w, table: env.table, mode: 'change-stream', batchSize: 50, leaseMs: 6000, owner: 'poison' });
    await shipper.start(); await wait(150);
    await env.mongo.collection('execution_logs').insertMany([
      { _id: 'good-1', id: 'good-1', orgId: 41, status: 'SUCCESS', createdAt: new Date(), updatedAt: new Date() },
      { _id: 'poison', id: 'poison', orgId: 41, status: 'SUCCESS', createdAt: new Date(), updatedAt: new Date() },
      { _id: 'good-2', id: 'good-2', orgId: 41, status: 'SUCCESS', createdAt: new Date(), updatedAt: new Date() },
    ]);
    await waitFor(async () => (await row('good-1')) && (await row('good-2')), 15000);
    expect(await row('poison')).toBeUndefined();
    expect(shipper.status().skipped).toBe(1);
    await shipper.stop();
  }, 30000);

  it('opens a fresh stream after an expired resume token finds nothing to catch up', async () => {
    await env.mongo.collection('log_store_checkpoint').updateOne({ _id: 'execution_logs' }, { $set: { resumeToken: { invalidResumeToken: true }, watermark: new Date(Date.now() + 60000) } }, { upsert: true });
    const w = { writeBatch: async (rows, table) => env.client.insert(table, rows), flush: async () => {} };
    const shipper = createLogShipper({ db: env.mongo, client: env.client, writer: w, table: env.table, mode: 'change-stream', batchSize: 50, leaseMs: 6000, retryBackoffMs: 100, owner: 'expired' });
    await shipper.start(); await wait(1500);
    await env.mongo.collection('execution_logs').insertOne({ _id: 'after-expiry', id: 'after-expiry', orgId: 42, status: 'SUCCESS', createdAt: new Date(), updatedAt: new Date() });
    await waitFor(async () => row('after-expiry'), 15000);
    expect(shipper.status().failed).toBeLessThan(10);
    await shipper.stop();
  }, 40000);

  it('stops promptly even while backing off from a ClickHouse outage', async () => {
    const w = { writeBatch: async () => { throw new Error('ClickHouse is down'); }, flush: async () => {} };
    const shipper = createLogShipper({ db: env.mongo, client: env.client, writer: w, table: env.table, mode: 'change-stream', batchSize: 5, leaseMs: 6000, retryBackoffMs: 20000, owner: 'slow-stop' });
    await shipper.start(); await wait(150);
    await env.mongo.collection('execution_logs').insertOne({ _id: 'down-1', id: 'down-1', orgId: 43, status: 'SUCCESS', createdAt: new Date(), updatedAt: new Date() });
    await waitFor(async () => shipper.status().lastError, 10000);
    const startedAt = Date.now();
    await shipper.stop();
    expect(Date.now() - startedAt).toBeLessThan(3000);
  }, 40000);
});
