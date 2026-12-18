'use strict';

/**
 * GET /logs/:id/trace over HTTP.
 *
 * The projection has its own tests; this covers the handler the UI actually
 * calls: the 404, the success envelope, the org-scoped read, and — the part a
 * unit test cannot prove — that the trace is built from the same masked log the
 * detail read returns, so a credential in the recorded request is never in the
 * response.
 */

const express = require('express');
const request = require('supertest');

jest.mock('../../src/data', () => ({
  getLogById: jest.fn(),
  getIntegrationById: jest.fn(),
}));
jest.mock('../../src/data/delivery-follow-ups', () => ({}));
jest.mock('../../src/services/delivery-follow-up-config', () => ({ summarizeFollowUpStats: () => ({}) }));
jest.mock('../../src/data/log-insights', () => ({ similarFailures: jest.fn() }));
jest.mock('../../src/services/export-jobs', () => ({
  createExportJobStore: () => ({ create: jest.fn(), get: jest.fn(), toResponse: jest.fn(), downloadHandler: () => () => {} }),
  exportSettings: () => ({ asyncThreshold: 10, ttlMs: 60000 }),
  parseBooleanQuery: () => false,
  writeFileChunk: jest.fn(),
  writeWithBackpressure: jest.fn(),
}));
jest.mock('../../src/middleware/portal-scope', () => ({
  assertViewAllowed: () => (_req, _res, next) => next(),
  isPortalScopedSession: () => false,
  assertIntegrationInScope: jest.fn(),
}));
jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn().mockResolvedValue({ collection: () => ({ findOne: async () => null }) }),
  toObjectId: (value) => value,
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const data = require('../../src/data');

const buildApp = () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.orgId = 33;
    req.user = { id: 'user-1', role: 'ORG_ADMIN', orgId: 33 };
    next();
  });
  app.use('/api/v1/logs', require('../../src/routes/logs'));
  app.use(require('../../src/middleware/error-handler'));
  return app;
};

const logWithStages = () => ({
  id: 'log-1',
  traceId: 'trc-1',
  status: 'FAILED',
  integrationConfigId: 'int-1',
  integrationName: 'Visit → Analytics',
  eventType: 'VISIT_COMPLETED',
  direction: 'OUTBOUND',
  createdAt: '2026-11-27T10:00:00.000Z',
  responseTimeMs: 3042,
  attemptCount: 2,
  request: {
    url: 'https://analytics.example.test/events',
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer abc123def' },
    body: { visitId: 'v-1', patient: { phone: '+447700900123' } },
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
      calls: [],
      logs: [{ level: 'info', at: '2026-11-27T10:00:00.010Z', message: 'built' }],
      result: { status: 'OK', done: false, data: {} },
    },
  ],
  retryAttempts: [{ attemptNumber: 1, status: 'FAILED', responseStatus: 503, responseTimeMs: 92 }],
});

describe('GET /logs/:id/trace', () => {
  beforeEach(() => {
    data.getLogById.mockReset();
    data.getIntegrationById.mockReset().mockResolvedValue(undefined);
  });

  it('returns the step × attempt trace in the success envelope', async () => {
    data.getLogById.mockResolvedValue(logWithStages());

    const res = await request(buildApp()).get('/api/v1/logs/log-1/trace');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.delivery).toMatchObject({ id: 'log-1', status: 'FAILED', attemptCount: 1 });
    expect(res.body.data.attempts[0].steps[0]).toMatchObject({ stepId: 'build', status: 'OK' });
    expect(res.body.data.attempts[0].steps[0].logs[0].message).toBe('built');
  });

  it('builds the trace from the masked log: no credential in the response', async () => {
    const log = logWithStages();
    // No stages: the send step comes from the log's own request, which is the
    // path that could leak a header if the handler forgot to mask.
    log.stageProjection = [];
    data.getLogById.mockResolvedValue(log);

    const res = await request(buildApp()).get('/api/v1/logs/log-1/trace');

    const serialised = JSON.stringify(res.body);
    expect(serialised).not.toContain('abc123def');
    expect(res.body.data.attempts[0].steps[0].calls[0].requestHeaders.authorization).toBe('[REDACTED]');
  });

  it('reads the log in the caller\'s organization', async () => {
    data.getLogById.mockResolvedValue(logWithStages());

    await request(buildApp()).get('/api/v1/logs/log-1/trace');

    expect(data.getLogById).toHaveBeenCalledWith(33, 'log-1');
  });

  it('redacts custom auth headers and echoed scenario credentials in the trace response', async () => {
    const log = logWithStages();
    log.stageProjection = [];
    log.request.headers = { 'X-Scenario-Auth': 'scenario-auth-secret' };
    log.response.body = { echo: 'scenario-auth-secret' };
    data.getLogById.mockResolvedValue(log);
    data.getIntegrationById.mockResolvedValue({ outgoingAuthConfig: { headerName: 'X-Scenario-Auth' } });

    const res = await request(buildApp()).get('/api/v1/logs/log-1/trace');

    expect(JSON.stringify(res.body)).not.toContain('scenario-auth-secret');
    expect(res.body.data.attempts[0].steps[0].calls[0].requestHeaders['X-Scenario-Auth']).toBe('[REDACTED]');
  });

  it('answers 404 for a log it does not have', async () => {
    data.getLogById.mockResolvedValue(undefined);

    const res = await request(buildApp()).get('/api/v1/logs/nope/trace');

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('Read-only operation receipts', () => {
  it.each(['running', 'done'])('reads a scoped %s receipt without exposing the stored command', async (state) => {
    data.getLogById.mockResolvedValueOnce({ id: 'a' });
    const findOne = jest.fn().mockResolvedValue({
      operationId: 'op_a', state, response: { body: { operationId: 'op_a', state: 'completed',
        result: { partner: 'accepted', logId: 'b', destination: { target: 'private' } } } },
    });
    require('../../src/mongodb').getDbSafe.mockResolvedValueOnce({ collection: () => ({ findOne }) });
    const body = await new Promise((resolve, reject) => {
      const router = require('../../src/routes/logs');
      router.handle({ method: 'GET', url: '/a/receipts/op_a', path: '/a/receipts/op_a',
        orgId: 33, user: { role: 'ORG_ADMIN', orgId: 33 } }, { json: resolve, set: jest.fn() },
      (error) => reject(error || new Error('Missing receipt route')));
    });
    expect(findOne.mock.calls[0][0]).toEqual(expect.objectContaining({ orgId: 33, logId: 'a', operationId: 'op_a' }));
    expect(body).toEqual(state === 'running' ? { operationId: 'op_a', state } :
      { operationId: 'op_a', state: 'completed', result: { partner: 'accepted', logId: 'b' } });
  });

  it('answers 404 when the receipt does not exist', async () => {
    data.getLogById.mockResolvedValueOnce({ id: 'a' });
    const findOne = jest.fn().mockResolvedValue(null);
    require('../../src/mongodb').getDbSafe.mockResolvedValueOnce({ collection: () => ({ findOne }) });

    const res = await request(buildApp()).get('/api/v1/logs/a/receipts/op_missing');

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
  });
});
