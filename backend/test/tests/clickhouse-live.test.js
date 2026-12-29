'use strict';

/**
 * The real ClickHouse round trip.
 *
 * Skipped unless CLICKHOUSE_URL points at a disposable server (the test creates
 * and drops its own database). It proves what the fake-client tests cannot: the
 * DDL is accepted, a row inserted over HTTP comes back through the aggregate, and
 * the trace read reconstructs the same document the writer was handed.
 *
 *   CLICKHOUSE_URL=http://127.0.0.1:8123 npx jest tests/clickhouse-live.test.js
 */

const enabled = Boolean(process.env.CLICKHOUSE_URL);
const describeLive = enabled ? describe : describe.skip;

const { createClickHouseClient } = require('../../src/log-store/clickhouse/client');
const { buildEnsureSchemaSql, ensureVersionedSchema } = require('../../src/log-store/clickhouse/schema');
const { createClickHouseStore, logDocumentToRow } = require('../../src/log-store/store');

const DATABASE = `icp_test_${Date.now()}`;
const TABLE = 'delivery_logs';

const delivery = {
  id: 'live-log-1',
  traceId: 'live-trc-1',
  orgId: 424242,
  integrationConfigId: 'live-int-1',
  integrationName: 'Live → Analytics',
  eventType: 'VISIT_COMPLETED',
  direction: 'OUTBOUND',
  status: 'SUCCESS',
  responseStatus: 200,
  responseTimeMs: 120,
  attemptCount: 1,
  errorMessage: '',
  errorCategory: '',
  createdAt: new Date().toISOString(),
  request: { url: 'https://partner.example.test/hook', method: 'POST', headers: {}, body: { id: 1 } },
  response: { statusCode: 200, headers: {}, body: { ok: true } },
  stageProjection: [],
};

describeLive('ClickHouse live', () => {
  let client;

  beforeAll(async () => {
    // No default database: the one this test needs does not exist until the DDL
    // below creates it. Every statement names its table in full instead.
    client = createClickHouseClient({
      url: process.env.CLICKHOUSE_URL,
      database: '',
      user: process.env.CLICKHOUSE_USER || 'default',
      password: process.env.CLICKHOUSE_PASSWORD || '',
      timeoutMs: 10000,
    });
    for (const sql of buildEnsureSchemaSql(DATABASE, TABLE)) await client.command(sql);
  }, 30000);

  afterAll(async () => {
    if (!client) return;
    await client.command(`DROP DATABASE IF EXISTS ${DATABASE}`).catch(() => {});
  }, 30000);

  it('inserts a delivery and reads it back through the store', async () => {
    await client.insert(`${DATABASE}.${TABLE}`, [logDocumentToRow(delivery)]);
    // MergeTree inserts are asynchronous; wait for the row to be visible.
    let rows = [];
    for (let attempt = 0; attempt < 20 && rows.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      rows = await client.query(`SELECT id FROM ${DATABASE}.${TABLE} WHERE org_id = 424242 FORMAT JSONEachRow`);
    }
    expect(rows.map((row) => row.id)).toContain('live-log-1');

    const store = createClickHouseStore({ client, table: `${DATABASE}.${TABLE}` });
    const trace = await store.trace('live-log-1', 424242);
    expect(trace).not.toBeNull();
    expect(trace.delivery).toMatchObject({ id: 'live-log-1', status: 'SUCCESS', integrationName: 'Live → Analytics' });
    expect(trace.attempts[0].steps).toHaveLength(1);
    expect(trace.attempts[0].steps[0].calls[0]).toMatchObject({ statusCode: 200, url: 'https://partner.example.test/hook' });
  }, 30000);

  it('aggregates the health window from the same row', async () => {
    const store = createClickHouseStore({ client, table: `${DATABASE}.${TABLE}` });
    const health = await store.health(424242);
    const mine = health.find((row) => row.integrationId === 'live-int-1');

    expect(mine).toBeTruthy();
    expect(mine).toMatchObject({ status: 'ok', attempts24h: 1, failures24h: 0, attempts7d: 1 });
  }, 30000);

  it('counts a chosen time range in 24 steps for the trend lines', async () => {
    const store = createClickHouseStore({ client, table: `${DATABASE}.${TABLE}` });
    const startDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    for (const groupBy of [undefined, 'message']) {
      const summary = await store.summary(424242, { startDate, groupBy });
      expect(summary.trend).toHaveLength(24);
      expect(summary.trend.reduce((all, step) => all + step.total, 0)).toBe(summary.total);
      expect(summary.trend[23].success).toBe(1);
    }
    expect((await store.summary(424242, {})).trend).toBeUndefined();
  }, 30000);

  it('migrates a legacy MergeTree table repeatably and retains its backup', async () => {
    const legacyDb = `${DATABASE}_legacy`;
    await client.command(`CREATE DATABASE ${legacyDb}`, { database: null });
    await client.command(`CREATE TABLE ${legacyDb}.delivery_logs (org_id UInt64, id String, created_at DateTime64(3, 'UTC')) ENGINE = MergeTree ORDER BY (org_id, created_at, id)`);
    await client.command(`INSERT INTO ${legacyDb}.delivery_logs VALUES (7, 'legacy-row', '2026-11-28 10:00:00.000')`);

    await ensureVersionedSchema(client, legacyDb);
    await ensureVersionedSchema(client, legacyDb);

    const migrated = await client.query(`SELECT id, version FROM ${legacyDb}.delivery_logs FORMAT JSONEachRow`);
    const backup = await client.query(`SELECT count() AS rows FROM ${legacyDb}.delivery_logs_legacy FORMAT JSONEachRow`);
    const engine = await client.query(`SELECT engine FROM system.tables WHERE database = {db:String} AND name = {table:String}`, { db: legacyDb, table: 'delivery_logs' });
    expect(migrated).toHaveLength(1);
    expect(Number(migrated[0].version)).toBeGreaterThan(0);
    expect(backup).toHaveLength(1);
    expect(Number(backup[0].rows)).toBe(1);
    expect(engine[0].engine).toBe('ReplacingMergeTree');
    await client.command(`DROP DATABASE IF EXISTS ${legacyDb}`);
  }, 30000);
});
