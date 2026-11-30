'use strict';

const { logDocumentToRow, attemptDocumentToRow } = require('../../src/log-store/mapping');
const { rowToLogDocument, createClickHouseStore } = require('../../src/log-store/store');
const { buildDeliveryTrace } = require('../../src/stages/trace');
const { describeLive, createEnvironment } = require('./helpers/clickhouse-live');

const doc = {
  id: 'mapping-log', traceId: 'trace-map', orgId: 88, direction: 'OUTBOUND', triggerType: 'SCHEDULED',
  integrationConfigId: 'integration-map', integrationName: 'Mapping', eventType: 'VISIT', status: 'FAILED',
  startedAt: new Date('2026-11-28T10:00:00Z'), createdAt: new Date('2026-11-28T10:00:01Z'), updatedAt: new Date('2026-11-28T10:00:03Z'),
  responseStatus: null, response: { statusCode: 502, body: { error: true } }, durationMs: 73, responseTimeMs: 73, attemptCount: 2, shouldRetry: true,
  error: { code: 'UPSTREAM', category: 'network', message: 'failed' }, errorMessage: 'failed', targetUrl: 'https://example.test/hook', httpMethod: 'POST',
  request: { url: 'https://example.test/hook', method: 'POST', body: { safe: true }, headers: {} }, originalPayload: { original: 1 },
  requestPayload: { redacted: true }, steps: [{ name: 'check' }], stageProjection: [{ runId: 'run-1', stageId: 'validate', at: '2026-11-28T10:00:02Z', status: 'SUCCESS' }],
  stageSummary: { validate: { status: 'SUCCESS' } }, followUp: { status: 'DELIVERED', checks: 2 }, scheduling: { scheduledFor: '2026-11-28T09:00:00Z', movedAt: '2026-11-28T09:30:00Z', reason: 'moved' },
  scheduledFor: new Date('2026-11-28T09:00:00Z'), scheduledAt: new Date('2026-11-28T08:00:00Z'), scheduleCancelledAt: new Date('2026-11-28T09:05:00Z'), scheduleMovedAt: new Date('2026-11-28T09:30:00Z'), scheduleReason: 'moved',
  redaction: { policy: 'default' }, correlationId: 'corr-1', traceParent: '00-trace', orgUnitRid: 77, eventId: 'event-1', metadata: { logs: ['ok'] },
  retryAttempts: [{ attemptNumber: 1, status: 'RETRYING', responseStatus: 502, responseTimeMs: 73, errorMessage: 'failed' }],
};

describe('ClickHouse log mapping', () => {
  it('preserves all trace, health, scheduling, and body fields from the complete Mongo document', () => {
    const roundTrip = rowToLogDocument(logDocumentToRow(doc));
    expect(roundTrip).toMatchObject({
      id: doc.id, traceId: doc.traceId, orgId: doc.orgId, startedAt: doc.startedAt.toISOString(), createdAt: doc.createdAt.toISOString(),
      integrationConfigId: doc.integrationConfigId, status: doc.status, responseStatus: 502, durationMs: 73, attemptCount: 2, shouldRetry: true,
      errorCode: 'UPSTREAM', errorCategory: 'network', errorMessage: 'failed', targetUrl: doc.targetUrl, httpMethod: 'POST',
      originalPayload: doc.originalPayload, requestPayload: doc.requestPayload, steps: doc.steps, stageProjection: doc.stageProjection,
      stageSummary: doc.stageSummary, followUp: doc.followUp, scheduling: doc.scheduling, scheduleReason: 'moved', correlationId: 'corr-1',
      retryAttempts: doc.retryAttempts, metadata: doc.metadata,
    });
    expect(buildDeliveryTrace(roundTrip)).toEqual(buildDeliveryTrace({ ...doc, responseStatus: 502 }));
  });

  it('maps delivery attempts as immutable rows keyed by delivery and attempt number', () => {
    const row = attemptDocumentToRow({ _id: 'attempt-id', orgId: 88, deliveryLogId: 'mapping-log', attemptNumber: 2, attemptedAt: doc.createdAt, status: 'SUCCESS' });
    expect(row).toMatchObject({ org_id: 88, log_id: 'mapping-log', attempt_number: 2, id: 'attempt-id' });
    expect(JSON.parse(row.document)).toMatchObject({ attemptNumber: 2, status: 'SUCCESS' });
  });

  it('maps truncation markers as ordinary JSON in every body column without relying on column names', () => {
    const marker = { truncated: true, originalBytes: 5000000, sha256: 'a'.repeat(64), head: 'start', tail: 'end' };
    const containsMarker = (value) => {
      if (!value || typeof value !== 'object') return false;
      if (value.truncated === true && Number.isFinite(value.originalBytes) && value.sha256) return true;
      return Object.keys(value).some((key) => containsMarker(value[key]));
    };
    const row = logDocumentToRow({
      ...doc,
      request: { body: marker },
      response: { body: marker },
      originalPayload: marker,
      requestPayload: marker,
      steps: [{ name: 'http', requestBody: marker }],
    });
    const mappedMarkers = Object.values(row).reduce((count, value) => {
      if (typeof value !== 'string') return count;
      try { return count + (containsMarker(JSON.parse(value)) ? 1 : 0); } catch (_error) { return count; }
    }, 0);
    const attempt = attemptDocumentToRow({ _id: 'truncated-attempt', orgId: 88, deliveryLogId: 'mapping-log', attemptNumber: 3, requestPayload: marker });

    expect(mappedMarkers).toBeGreaterThanOrEqual(5);
    expect(containsMarker(JSON.parse(attempt.document))).toBe(true);
  });

  describeLive('live mapping projection', () => {
    let env;
    beforeAll(async () => { env = await createEnvironment('ch_map'); }, 30000);
    afterAll(async () => { if (env) await env.close(); }, 30000);
    it('builds the same trace from the inserted ClickHouse row and Mongo source object', async () => {
      const row = logDocumentToRow({ ...doc, id: 'live-map' });
      await env.client.insert(`${env.database}.delivery_logs`, [row]);
      await env.client.insert(`${env.database}.delivery_attempts`, [attemptDocumentToRow({ orgId: 88, deliveryLogId: 'live-map', attemptNumber: 1, attemptedAt: doc.createdAt, status: 'RETRYING', responseStatus: 502, responseTimeMs: 73, errorMessage: 'failed' })]);
      const store = createClickHouseStore({ client: env.client, table: env.table });
      const fromClickHouse = await store.trace('live-map', 88);
      const fromMongoFixture = buildDeliveryTrace({ ...doc, id: 'live-map', responseStatus: 502 });
      expect(fromClickHouse).toEqual(fromMongoFixture);
    }, 30000);
  });
});
