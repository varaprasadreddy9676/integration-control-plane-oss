'use strict';

/**
 * Parity: the two stores answer the same reads from the same delivery.
 *
 * This is the whole reason ClickHouse can be switched on without changing what a
 * user sees — the projection code is shared, and the store only supplies the row.
 * If someone changes one backend's shape, this test fails.
 */

const {
  createMongoStore,
  createClickHouseStore,
  logDocumentToRow,
  rowToLogDocument,
} = require('../../src/log-store/store');
const { classifyHealth } = require('../../src/data/integration-health');

const delivery = {
  id: 'log-1',
  traceId: 'trc-1',
  orgId: 33,
  integrationConfigId: 'int-1',
  integrationName: 'Visit → Analytics',
  eventType: 'VISIT_COMPLETED',
  direction: 'OUTBOUND',
  status: 'FAILED',
  responseStatus: 503,
  responseTimeMs: 3042,
  attemptCount: 2,
  errorMessage: 'Remote service temporarily unavailable',
  errorCategory: 'REMOTE_5XX',
  createdAt: '2026-11-27T10:00:00.000Z',
  request: {
    url: 'https://analytics.example.test/events',
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer abc123def' },
    body: { visitId: 'v-1' },
  },
  response: { statusCode: 503, headers: {}, body: { error: 'unavailable' } },
  stageProjection: [
    {
      runId: 'run-1',
      deliveryAttempt: 1,
      seq: 1,
      executionAttempt: 1,
      stage: { id: 'build', name: 'Build the request', hook: 'before_send', runner: 'script' },
      at: '2026-11-27T10:00:00.000Z',
      durationMs: 8,
      outcome: 'ok',
      status: 'OK',
      calls: [
        {
          id: 1,
          method: 'POST',
          url: 'https://analytics.example.test/events',
          requestHeaders: { 'content-type': 'application/json' },
          requestBody: { visitId: 'v-1' },
          statusCode: 503,
          responseBody: { error: 'unavailable' },
          durationMs: 92,
        },
      ],
      logs: [{ level: 'info', at: '2026-11-27T10:00:00.010Z', message: 'built' }],
      result: { status: 'OK', done: false, data: {} },
    },
  ],
};

const row = logDocumentToRow(delivery);

const clickhouseClient = ({ rows }) => ({
  async query() {
    return rows;
  },
  async insert() {
    return 1;
  },
  async ping() {
    return true;
  },
});

describe('store parity', () => {
  it('round-trips a delivery document through the analytics row', () => {
    const back = rowToLogDocument(row);

    expect(back).toMatchObject({
      id: 'log-1',
      orgId: 33,
      integrationConfigId: 'int-1',
      eventType: 'VISIT_COMPLETED',
      status: 'FAILED',
      responseStatus: 503,
      responseTimeMs: 3042,
      createdAt: '2026-11-27T10:00:00.000Z',
    });
    expect(back.request.body).toEqual({ visitId: 'v-1' });
    expect(back.stageProjection).toHaveLength(1);
  });

  it('builds the identical trace from MongoDB and from ClickHouse', async () => {
    const mongo = createMongoStore({ logs: { getLogById: async () => delivery } });
    const clickhouse = createClickHouseStore({ client: clickhouseClient({ rows: [row] }) });

    const fromMongo = await mongo.trace('log-1', 33);
    const fromClickHouse = await clickhouse.trace('log-1', 33);

    expect(JSON.parse(JSON.stringify(fromClickHouse))).toEqual(JSON.parse(JSON.stringify(fromMongo)));
  });

  it('never leaks the credential through either store', async () => {
    const mongo = createMongoStore({ logs: { getLogById: async () => delivery } });
    const clickhouse = createClickHouseStore({ client: clickhouseClient({ rows: [row] }) });

    for (const trace of [await mongo.trace('log-1', 33), await clickhouse.trace('log-1', 33)]) {
      expect(JSON.stringify(trace)).not.toContain('abc123def');
    }

    // The recorded request only reaches a trace as the send step, which a
    // delivery without scripted stages gets; there the header is masked, not
    // dropped, so the UI can say a value was hidden.
    const sendOnly = { ...delivery, stageProjection: [] };
    const sendRow = logDocumentToRow(sendOnly);
    const traces = [
      await createMongoStore({ logs: { getLogById: async () => sendOnly } }).trace('log-1', 33),
      await createClickHouseStore({ client: clickhouseClient({ rows: [sendRow] }) }).trace('log-1', 33),
    ];
    for (const trace of traces) {
      const serialised = JSON.stringify(trace);
      expect(serialised).not.toContain('abc123def');
      // Storage redaction preserves a short stable fingerprint; the recorder's
      // [REDACTED] is the stage-level mark.
      expect(serialised).toContain('[REDACTED]');
    }
    expect(JSON.parse(JSON.stringify(traces[1]))).toEqual(JSON.parse(JSON.stringify(traces[0])));
  });

  it('classifies the same health window in both stores', async () => {
    const now = new Date('2026-11-28T12:00:00.000Z');
    const windowRow = {
      integrationId: 'int-1',
      attempts7d: 10,
      failures7d: 6,
      attempts24h: 4,
      failures24h: 3,
      lastAttemptAt: '2026-11-28T11:00:00.000Z',
      lastResponseStatus: 503,
    };
    const mongo = createMongoStore({
      health: { integrationHealth: async () => [{ integrationId: 'int-1', ...classifyHealth({ ...windowRow, lastAttemptAt: now.getTime() - 36e5 }, { now }) }] },
    });
    const clickhouse = createClickHouseStore({
      client: clickhouseClient({ rows: [windowRow] }),
      now: () => now,
    });

    const [fromMongo] = await mongo.health(33);
    const [fromClickHouse] = await clickhouse.health(33);

    expect(fromClickHouse.status).toBe(fromMongo.status);
    expect(fromClickHouse.reason).toBe(fromMongo.reason);
    expect(fromClickHouse).toMatchObject({ integrationId: 'int-1', attempts24h: 4, failures24h: 3 });
  });

  it('answers null for a delivery neither store has', async () => {
    const emptyClient = clickhouseClient({ rows: [] });

    await expect(createMongoStore({ logs: { getLogById: async () => undefined } }).trace('nope', 33)).resolves.toBeNull();
    await expect(createClickHouseStore({ client: emptyClient }).trace('nope', 33)).resolves.toBeNull();
  });
});
