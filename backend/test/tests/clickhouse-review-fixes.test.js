'use strict';

/**
 * Defects found by an adversarial review of the ClickHouse store, each pinned by a test:
 *  - the version of a row is the same however the change reached ClickHouse;
 *  - filters on fields that change are applied AFTER the latest version is chosen;
 *  - the health read uses the LATEST status and never reports a 1970 date;
 *  - attempts are read for one organisation and each attempt appears once;
 *  - a hostile or odd document cannot make the mapper throw or produce an invalid row.
 */

const { logDocumentToRow, attemptDocumentToRow } = require('../../src/log-store/mapping');
const { createClickHouseStore, rowToLogDocument } = require('../../src/log-store/store');
const { describeLive, createEnvironment } = require('./helpers/clickhouse-live');

describe('row version', () => {
  const at = new Date('2026-11-28T10:00:05.250Z');
  const doc = { id: 'v1', orgId: 1, status: 'SUCCESS', createdAt: new Date('2026-11-28T10:00:00Z'), updatedAt: at };

  it('is the same for a change-stream event and a poll or backfill read of the same state', () => {
    const fromStream = logDocumentToRow(doc, { clusterTime: { getHighBitsUnsigned: () => 1788000005, getLowBitsUnsigned: () => 7 } });
    const fromPoll = logDocumentToRow(doc);
    expect(fromStream.version).toBe(fromPoll.version);
  });

  it('orders by the document\'s own update time, so a newer state always wins and a restart changes nothing', () => {
    const older = logDocumentToRow({ ...doc, updatedAt: new Date('2026-11-28T10:00:01Z') });
    const newer = logDocumentToRow({ ...doc, updatedAt: new Date('2026-11-28T10:00:02Z') });
    expect(newer.version).toBeGreaterThan(older.version);
    expect(logDocumentToRow(doc).version).toBe(logDocumentToRow(doc).version);
  });

  it('uses the attempt time for an attempt', () => {
    const early = attemptDocumentToRow({ _id: 'a1', deliveryLogId: 'v1', attemptNumber: 1, attemptedAt: new Date('2026-11-28T10:00:01Z') });
    const late = attemptDocumentToRow({ _id: 'a1', deliveryLogId: 'v1', attemptNumber: 1, attemptedAt: new Date('2026-11-28T10:00:09Z') });
    expect(late.version).toBeGreaterThan(early.version);
  });
});

describe('a document that is odd or hostile', () => {
  it('maps to a valid row instead of throwing', () => {
    const circular = {}; circular.self = circular;
    const row = logDocumentToRow({
      id: 'odd', orgId: -5, status: 'FAILED', durationMs: -5, responseStatus: 99999, attemptCount: -2,
      request: circular, response: { big: BigInt(10) }, createdAt: 'not a date',
    });
    expect(row.org_id).toBeGreaterThanOrEqual(0);
    expect(row.duration_ms === null || row.duration_ms >= 0).toBe(true);
    expect(row.response_status === null || (row.response_status >= 0 && row.response_status <= 65535)).toBe(true);
    expect(row.attempt_count).toBeGreaterThanOrEqual(0);
    expect(typeof row.request).toBe('string');
    expect(typeof row.response).toBe('string');
    expect(row.created_at).not.toBe('1970-01-01T00:00:00.000Z');
  });
});

describe('reading a trace', () => {
  it('keeps retry attempts already on the row, and ignores empty attempt rows', () => {
    const row = logDocumentToRow({ id: 'r', orgId: 1, status: 'FAILED', createdAt: new Date(), retryAttempts: [{ attemptNumber: 1 }] });
    expect(rowToLogDocument(row, []).retryAttempts).toEqual([{ attemptNumber: 1 }]);
    expect(rowToLogDocument(row, [{}, { attemptNumber: 2 }]).retryAttempts).toEqual([{ attemptNumber: 2 }]);
  });

  it('does not turn a missing org unit into the text "null"', () => {
    const row = logDocumentToRow({ id: 'o', orgId: 1, status: 'SUCCESS', createdAt: new Date() });
    expect(rowToLogDocument(row).orgUnit).toBeNull();
  });
});

describeLive('ClickHouse reads after review', () => {
  let env; let store;
  beforeAll(async () => { env = await createEnvironment('ch_review'); store = createClickHouseStore({ client: env.client, table: env.table, attemptsTable: `${env.database}.delivery_attempts` }); }, 30000);
  afterAll(async () => { if (env) await env.close(); }, 30000);
  const now = new Date();
  const ago = (ms) => new Date(now.getTime() - ms);

  it('applies a filter on a changing field to the latest version, not to an old one', async () => {
    const first = logDocumentToRow({ id: 'retried', orgId: 31, status: 'FAILED', errorCategory: 'NETWORK', integrationConfigId: 'i1', createdAt: ago(3600e3), updatedAt: ago(3500e3) });
    const second = logDocumentToRow({ id: 'retried', orgId: 31, status: 'SUCCESS', errorCategory: '', integrationConfigId: 'i1', createdAt: ago(3600e3), updatedAt: ago(3000e3) });
    await env.client.insert(env.table, [first, second]);

    const failedNetwork = await store.summary(31, { errorCategory: 'NETWORK' });
    const all = await store.summary(31, {});

    expect(failedNetwork.total).toBe(0);
    expect(all.success).toBe(1);
    expect(all.failed).toBe(0);
  }, 30000);

  it('reports the latest response status and no 1970 date for an integration that never succeeded', async () => {
    const rows = [
      logDocumentToRow({ id: 'h1', orgId: 32, status: 'FAILED', responseStatus: 401, integrationConfigId: 'int-h', startedAt: ago(5 * 86400e3), createdAt: ago(5 * 86400e3), updatedAt: ago(5 * 86400e3) }),
      logDocumentToRow({ id: 'h2', orgId: 32, status: 'FAILED', responseStatus: 500, integrationConfigId: 'int-h', startedAt: ago(1800e3), createdAt: ago(1800e3), updatedAt: ago(1800e3) }),
    ];
    await env.client.insert(env.table, rows);

    const health = await store.health(32);
    const row = health.find((entry) => entry.integrationId === 'int-h');

    expect(row.lastSuccessAt).toBeNull();
    expect(row.status).not.toBe('auth-broken');
    expect(new Date(row.lastAttemptAt).getTime()).toBeGreaterThan(Date.now() - 3600e3);
  }, 30000);

  it('reads attempts for the organisation only, and each attempt once', async () => {
    const mine = attemptDocumentToRow({ _id: 'att-1', orgId: 33, deliveryLogId: 'dup-log', attemptNumber: 1, attemptedAt: ago(1000e3), status: 'RETRYING' });
    const mineAgain = { ...mine, version: mine.version + 1 };
    const other = attemptDocumentToRow({ _id: 'att-9', orgId: 34, deliveryLogId: 'dup-log', attemptNumber: 1, attemptedAt: ago(1000e3), status: 'SUCCESS' });
    await env.client.insert(`${env.database}.delivery_attempts`, [mine, mineAgain, other]);
    await env.client.insert(env.table, [logDocumentToRow({ id: 'dup-log', orgId: 33, status: 'FAILED', createdAt: ago(2000e3), updatedAt: ago(900e3) })]);

    const trace = await store.trace('dup-log', 33);

    expect(trace.attempts.filter((attempt) => attempt.attempt === 1).length).toBeLessThanOrEqual(1);
  }, 30000);

  it('takes a time-zone offset without asking ClickHouse for a zone name', async () => {
    await env.client.insert(env.table, [logDocumentToRow({ id: 'tz', orgId: 35, status: 'SUCCESS', createdAt: ago(3600e3), updatedAt: ago(3600e3) })]);
    await expect(store.summary(35, { hour: 3, timezoneOffset: -330 })).resolves.toEqual(expect.objectContaining({ total: expect.any(Number) }));
    await expect(store.summary(35, { dayOfWeek: 2, timezoneOffset: 99999 })).resolves.toEqual(expect.objectContaining({ total: expect.any(Number) }));
  }, 30000);

  it('refuses a missing or non-numeric organisation', async () => {
    await expect(store.health(undefined)).rejects.toThrow(/organi[sz]ation/i);
    await expect(store.summary('abc', {})).rejects.toThrow(/organi[sz]ation/i);
  });
});
