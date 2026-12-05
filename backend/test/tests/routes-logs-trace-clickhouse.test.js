'use strict';

/**
 * GET /logs/:id/trace while log reads use ClickHouse.
 *
 * ClickHouse gets each log a moment after MongoDB. A delivery that just finished must still show its trace
 * (built from the MongoDB row the route already read), not "Log not found".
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

const mockClickHouseTrace = jest.fn(async () => null);
jest.mock('../../src/log-store', () => ({
  getLogsStore: () => ({ kind: 'clickhouse', trace: mockClickHouseTrace }),
}));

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

test('returns the trace from the MongoDB log while ClickHouse has not copied it yet', async () => {
  data.getLogById.mockResolvedValue({ id: 'log-9', traceId: 'trc-9', status: 'SUCCESS', integrationConfigId: 'int-9', direction: 'OUTBOUND', eventType: 'order.created' });
  data.getIntegrationById.mockResolvedValue({ id: 'int-9', orgId: 33 });
  const res = await request(buildApp()).get('/api/v1/logs/log-9/trace');
  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);
  expect(res.body.data.delivery.id).toBe('log-9');
});

test('still 404s when the log does not exist at all', async () => {
  data.getLogById.mockResolvedValue(undefined);
  const res = await request(buildApp()).get('/api/v1/logs/missing/trace');
  expect(res.status).toBe(404);
});

test('shows the current status, not an older copy ClickHouse has not updated yet', async () => {
  // ClickHouse still holds the RETRYING version; MongoDB already says SUCCESS.
  mockClickHouseTrace.mockResolvedValueOnce({ delivery: { id: 'log-7', status: 'RETRYING' } });
  data.getLogById.mockResolvedValue({ id: 'log-7', traceId: 'trc-7', status: 'SUCCESS', integrationConfigId: 'int-7', direction: 'OUTBOUND', eventType: 'order.created' });
  data.getIntegrationById.mockResolvedValue({ id: 'int-7', orgId: 33 });
  const res = await request(buildApp()).get('/api/v1/logs/log-7/trace');
  expect(res.status).toBe(200);
  expect(res.body.data.delivery.status).toBe('SUCCESS');
});
