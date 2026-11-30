'use strict';

const mockData = {
  resolveOrgIdFromEvent: jest.fn(() => 77126),
  listIntegrationsForProcessing: jest.fn(),
  markEventComplete: jest.fn(),
  recordLog: jest.fn(),
  createScheduledIntegration: jest.fn(),
  getEventTypeSamplePayload: jest.fn(),
  listScheduledIntegrations: jest.fn(),
  getScheduledIntegrationsStats: jest.fn(),
};

jest.mock('../../src/data', () => mockData);
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/services/transformer', () => ({
  applyTransform: jest.fn(async (_integration, payload) => payload),
  getTransformationSkipReason: jest.fn(() => null),
  isTransformationSkipped: jest.fn(() => false),
}));
jest.mock('../../src/utils/event-utils', () => ({ generateCorrelationId: jest.fn(() => 'invalid-schedule-trace') }));
jest.mock('../../src/stages/waiters', () => ({ claimEvent: jest.fn().mockResolvedValue([]) }));

const express = require('express');
const request = require('supertest');
const data = require('../../src/data');
const { executeSchedulingScript } = require('../../src/services/scheduler');
const { processEvent } = require('../../src/processor/event-processor');
const scheduledRouter = require('../../src/routes/scheduled-integrations');

const buildApp = () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.orgId = 77126; req.user = { id: 'test', role: 'ORG_ADMIN', orgId: 77126 }; next(); });
  app.use('/api/v1/scheduled-integrations', scheduledRouter);
  return app;
};

describe('invalid scheduling script output', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    data.getEventTypeSamplePayload.mockResolvedValue(null);
    data.markEventComplete.mockResolvedValue(undefined);
    data.recordLog.mockResolvedValue('schedule-error-log');
  });

  it.each([
    ['NaN', 'return NaN;'],
    ['undefined', 'return undefined;'],
    ['non-date string', "return 'not-a-date';"],
    ['epoch', 'return 0;'],
    ['pre-2000 timestamp', 'return 946684799999;'],
    ['more than five years ahead', 'return Date.now() + 6 * 365 * 86400000;'],
  ])('rejects %s and records a traceable failed execution', async (_label, script) => {
    await expect(executeSchedulingScript(script, {}, {})).rejects.toThrow(/scheduled time|timestamp|number/i);
    data.listIntegrationsForProcessing.mockResolvedValue([{
      id: 'invalid-delay-cfg', name: 'Invalid delay', deliveryMode: 'DELAYED',
      schedulingConfig: { script }, targetUrl: 'https://example.test/send', httpMethod: 'POST',
    }]);
    const result = await processEvent({ id: 'invalid-event', event_type: 'TEST', payload: {} }, 1);
    expect(result.deliveryResults[0]).toMatchObject({ status: 'FAILED', logId: 'schedule-error-log' });
    expect(data.recordLog).toHaveBeenCalledWith(77126, expect.objectContaining({
      status: 'FAILED', errorCategory: 'INVALID_SCHEDULED_TIME', correlationId: 'invalid-schedule-trace',
    }));
    expect(data.createScheduledIntegration).not.toHaveBeenCalled();
  });

  it.each(['return 0;', 'return NaN;', 'return -100000;'])('rejects invalid validate result %s with a clear 400', async (script) => {
    const response = await request(buildApp()).post('/api/v1/scheduled-integrations/validate').send({ deliveryMode: 'DELAYED', script });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/scheduled|timestamp|year/i);
  });

  it('applies the same lower and upper date bounds regardless of whether the result is past or future', async () => {
    const farPast = await request(buildApp()).post('/api/v1/scheduled-integrations/validate')
      .send({ deliveryMode: 'DELAYED', script: 'return Date.now() - 100000 * 3600000;' });
    const farFuture = await request(buildApp()).post('/api/v1/scheduled-integrations/validate')
      .send({ deliveryMode: 'DELAYED', script: 'return Date.now() + 100000 * 3600000;' });
    expect(farPast.status).toBe(400);
    expect(farFuture.status).toBe(400);
  });
});
