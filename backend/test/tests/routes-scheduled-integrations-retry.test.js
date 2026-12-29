'use strict';

const express = require('express');
const request = require('supertest');

const mockScheduled = { findOne: jest.fn(), updateOne: jest.fn(), findOneAndUpdate: jest.fn(), updateMany: jest.fn() };
let mockLogs = [];
const mockLogCollection = {
  find: jest.fn(() => ({ sort: () => ({ toArray: async () => { if (mockLogs instanceof Error) throw mockLogs; return mockLogs; } }) })),
  findOne: jest.fn().mockResolvedValue(null),
};
const mockIntegration = { value: null };

jest.mock('../../src/mongodb', () => ({
  isConnected: jest.fn(() => true),
  getDbSafe: jest.fn(async () => ({
    collection: (name) => (name === 'scheduled_integrations' ? mockScheduled : name === 'execution_logs' ? mockLogCollection : { findOne: async () => null, find: () => ({ toArray: async () => [], sort: () => ({ toArray: async () => [] }) }) }),
  })),
  toObjectId: jest.fn((value) => value),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/middleware/audit', () => ({ auditScheduledIntegration: { cancelled: jest.fn(), bulkCancelled: jest.fn() } }));
jest.mock('../../src/data', () => {
  const scheduled = jest.requireActual('../../src/data/scheduled-integrations');
  return { ...scheduled, getIntegrationById: jest.fn(async () => mockIntegration.value) };
});

const config = require('../../src/config');
const router = require('../../src/routes/scheduled-integrations');

const ID = '64b000000000000000000001';
const URL_NOW = 'https://partner.example.test/hook';
const updatedAt = new Date('2026-12-01T10:00:00Z');
const row = (extra = {}) => ({
  _id: ID, orgId: 33, status: 'FAILED', integrationConfigId: 'int-1', targetUrl: URL_NOW, httpMethod: 'POST',
  payload: { text: 'hello' }, errorMessage: 'Client error: 400', updatedAt, ...extra,
});
const attempt = (extra = {}) => ({
  _id: 'log-1', status: 'FAILED', scheduledIntegrationId: ID, responseStatus: 400,
  error: { code: 'CLIENT_ERROR', message: 'Client error: 400' }, errorMessage: 'Client error: 400', ...extra,
});

const buildApp = (role = 'ORG_ADMIN') => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.orgId = 33; req.user = { id: 'u1', role, orgId: 33 }; next(); });
  app.use('/s', router);
  return app;
};
const retry = (body = {}, role) => request(buildApp(role)).post(`/s/${ID}/retry`).send({ reason: 'Partner is back', ...body });

describe('sending a failed delayed delivery again', () => {
  const wasPaused = config.sending?.paused;
  beforeEach(() => {
    jest.clearAllMocks();
    config.sending = { ...(config.sending || {}), paused: false };
    mockLogs = [attempt()];
    mockLogCollection.findOne.mockResolvedValue(null);
    mockIntegration.value = { id: 'int-1', name: 'Reminders', isActive: true, targetUrl: URL_NOW, httpMethod: 'POST', updatedAt };
    mockScheduled.findOne.mockResolvedValue(row());
    mockScheduled.updateOne.mockResolvedValue({ matchedCount: 1 });
  });
  afterAll(() => { config.sending = { ...(config.sending || {}), paused: wasPaused }; });

  it('queues it when the partner clearly refused it, and only while it is still the same failed row', async () => {
    const res = await retry();
    expect(res.status).toBe(200);
    const [filter, update] = mockScheduled.updateOne.mock.calls[0];
    expect(filter).toMatchObject({ orgId: 33, status: 'FAILED', updatedAt });
    expect(update.$set).toMatchObject({ status: 'PENDING', retryReason: 'Partner is back' });
    expect(update.$set).not.toHaveProperty('targetUrl');
  });

  it.each([
    ['timed out', { responseStatus: 500, error: { code: 'TIMEOUT', message: 'aborted' } }],
    ['lost its connection', { responseStatus: 500, error: { code: 'ECONNRESET', message: 'socket hang up' } }],
    ['is marked as having an unknown outcome', { outcomeUnknown: { reason: 'x' } }],
  ])('queues nothing when an attempt %s', async (_name, extra) => {
    // The last attempt was refused, but an earlier one may have arrived.
    mockLogs = [attempt(), attempt({ _id: 'log-0', ...extra })];
    const res = await retry({ confirmChangedTarget: true });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ state: 'refused', verdict: 'check_first', requires: ['partner_check'] });
    expect(mockScheduled.updateOne).not.toHaveBeenCalled();
  });

  it('allows a retry when the connection was never made', async () => {
    mockLogs = [attempt({ responseStatus: 500, error: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }, errorMessage: 'connect ECONNREFUSED' })];
    expect((await retry()).status).toBe(200);
  });

  it('queues nothing when the row says the worker stopped in the middle of a send and there is no log', async () => {
    mockLogs = [];
    mockScheduled.findOne.mockResolvedValue(row({ errorMessage: 'Provider acceptance unknown after worker interruption; reconcile before resending' }));
    expect((await retry()).body).toMatchObject({ verdict: 'check_first' });
    expect(mockScheduled.updateOne).not.toHaveBeenCalled();
  });

  it('queues nothing when the partner already accepted it, or when a reminder already went out', async () => {
    mockLogs = [attempt({ _id: 'log-2', status: 'SUCCESS' }), attempt()];
    expect((await retry()).body).toMatchObject({ code: 'REPLAY_BLOCKED' });
    mockLogs = [attempt()];
    mockScheduled.findOne.mockResolvedValue(row({ reminderDispatchAt: new Date() }));
    expect((await retry()).body.reasons[0]).toMatch(/reminder already went out/);
    expect(mockScheduled.updateOne).not.toHaveBeenCalled();
  });

  it('queues nothing when the delivery logs cannot be read', async () => {
    mockLogs = new Error('mongo down');
    expect((await retry()).status).toBe(500);
    expect(mockScheduled.updateOne).not.toHaveBeenCalled();
  });

  it('checks only the destinations that have not succeeded yet', async () => {
    const a = { id: 'act_a', name: 'A', targetUrl: 'https://a.example.test/x' };
    const b = { id: 'act_b', name: 'B', targetUrl: 'https://b.example.test/x' };
    mockIntegration.value = { ...mockIntegration.value, actions: [a, b] };
    const forAction = (action, actionIndex, extra) => attempt({ _id: `log-${action.id}`, scheduledIntegrationId: undefined, eventId: ID, triggerType: 'SCHEDULED', actionId: action.id, actionIndex, targetUrl: action.targetUrl, ...extra });
    mockLogs = [forAction(b, 1), forAction(a, 0, { status: 'SUCCESS' })];
    expect((await retry()).status).toBe(200);
    mockLogs = [forAction(b, 1, { outcomeUnknown: { reason: 'x' } }), forAction(a, 0, { status: 'SUCCESS' })];
    expect((await retry()).status).toBe(409);
  });

  it('asks for confirmation when the destination changed, then sends to the current one', async () => {
    mockIntegration.value = { ...mockIntegration.value, targetUrl: 'https://new.example.test/hook' };
    expect((await retry()).body).toMatchObject({ code: 'REPLAY_NEEDS_CHECK', requires: ['confirm_changed_target'] });
    expect(mockScheduled.updateOne).not.toHaveBeenCalled();
    expect((await retry({ confirmChangedTarget: true })).status).toBe(200);
    expect(mockScheduled.updateOne.mock.calls[0][1].$set.targetUrl).toBe('https://new.example.test/hook');
  });

  it('says so when the row changed between the check and the update', async () => {
    mockScheduled.updateOne.mockResolvedValue({ matchedCount: 0 });
    const res = await retry();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CHANGED_MEANWHILE');
  });

  it('refuses while sending is paused', async () => {
    config.sending.paused = true;
    expect((await retry()).status).toBe(503);
    expect(mockScheduled.updateOne).not.toHaveBeenCalled();
  });

  it('answers the same verdict to the screen without writing anything', async () => {
    mockLogs = [attempt({ outcomeUnknown: { reason: 'x' } })];
    const res = await request(buildApp()).get(`/s/${ID}/retry-eligibility`);
    expect(res.body).toMatchObject({ verdict: 'check_first', requires: ['partner_check'], deliveryLogId: 'log-1' });
    expect(res.body).not.toHaveProperty('integration');
    expect(mockScheduled.updateOne).not.toHaveBeenCalled();
  });
});

describe('rescheduling and cancelling', () => {
  beforeEach(() => jest.clearAllMocks());
  const move = () => request(buildApp()).patch(`/s/${ID}`).send({ scheduledFor: '2030-01-01T10:00:00Z' });

  it('moves only a delivery that is still waiting', async () => {
    mockScheduled.updateOne.mockResolvedValue({ matchedCount: 1 });
    expect((await move()).status).toBe(200);
    expect(mockScheduled.updateOne.mock.calls[0][0].status).toEqual({ $in: ['PENDING', 'OVERDUE'] });
  });

  it.each(['SENT', 'CANCELLED', 'PROCESSING', 'FAILED'])('answers 409 for a %s delivery', async (status) => {
    mockScheduled.updateOne.mockResolvedValue({ matchedCount: 0 });
    mockScheduled.findOne.mockResolvedValue({ _id: ID, status });
    const res = await move();
    expect(res.status).toBe(409);
    if (status === 'SENT' || status === 'CANCELLED') expect(res.body.error).toMatch(/already sent or cancelled/);
  });

  it('answers 404 when there is no such delivery', async () => {
    mockScheduled.updateOne.mockResolvedValue({ matchedCount: 0 });
    mockScheduled.findOne.mockResolvedValue(null);
    expect((await move()).status).toBe(404);
  });

  it('stores the reason the person typed', async () => {
    mockScheduled.findOneAndUpdate.mockResolvedValue({ _id: ID });
    await request(buildApp()).delete(`/s/${ID}`).send({ reason: ' Patient moved ' });
    expect(mockScheduled.findOneAndUpdate.mock.calls[0][1].$set.cancelReason).toBe('Patient moved');
    await request(buildApp()).delete(`/s/${ID}`).send({});
    expect(mockScheduled.findOneAndUpdate.mock.calls[1][1].$set.cancelReason).toBe('Manual cancellation');
  });
});
