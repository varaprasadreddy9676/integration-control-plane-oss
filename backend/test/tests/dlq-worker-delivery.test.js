'use strict';

/**
 * What the dead-letter worker really sends: the real delivery engine behind it, with
 * the database and the network mocked.
 */

const mockFetch = jest.fn();
jest.mock('../../src/services/destination-http-client', () => ({ requestFetchForOrg: (...args) => mockFetch(...args), requestAxiosForOrg: jest.fn() }));
jest.mock('../../src/config', () => ({ security: {}, worker: {}, stages: {}, delivery: { duplicateGuard: true } }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const mockDocs = {};
const mockScheduledUpdate = jest.fn(async () => ({ matchedCount: 1 }));
jest.mock('../../src/mongodb', () => ({
  isConnected: () => true,
  toObjectId: (value) => value,
  getDbSafe: async () => ({ collection: (name) => ({ findOne: async () => mockDocs[name] || null, updateOne: (...args) => mockScheduledUpdate(name, ...args) }) }),
}));
const mockDlq = {
  getDLQEntriesForRetry: jest.fn(), claimDLQEntry: jest.fn(), updateDLQEntry: jest.fn(async () => {}),
  recordRetryAttempt: jest.fn(async () => {}), createDLQEntry: jest.fn(async () => 'new'), DLQ_RETRY_LEASE_MS: 30 * 60 * 1000,
};
jest.mock('../../src/data/dlq', () => mockDlq);
const mockLogs = { getExecutionLog: jest.fn(), getExecutionLogById: jest.fn() };
jest.mock('../../src/data/execution-logs', () => mockLogs);
const mockData = {
  recordLog: jest.fn(async (_org, row) => row.id || 'log-new'), checkCircuitState: jest.fn(),
  recordDeliverySuccess: jest.fn(async () => {}), recordDeliveryFailure: jest.fn(async () => {}),
};
jest.mock('../../src/data', () => mockData);
const mockKeys = { claimDelivery: jest.fn(), markDeliverySent: jest.fn(async () => {}), releaseDelivery: jest.fn(async () => {}) };
jest.mock('../../src/data/delivery-keys', () => ({ ...mockKeys, buildDeliveryKey: ({ actionIndex, idempotencyKey }) => `${actionIndex}:${idempotencyKey}`, claimDelivery: (...a) => mockKeys.claimDelivery(...a) }));
jest.mock('../../src/processor/auth-helper', () => ({ buildAuthHeaders: jest.fn(async () => ({ Authorization: 'Bearer test' })), clearCachedToken: jest.fn(async () => {}) }));
jest.mock('../../src/stages/redaction', () => ({ effectiveRedaction: jest.fn(async () => null) }));
const mockLogger = { executionLogId: 'log-1' };
for (const name of ['start', 'addStep', 'updateStatus', 'success', 'fail', 'releaseDeliveryLease']) mockLogger[name] = jest.fn(async () => {});
jest.mock('../../src/utils/execution-logger', () => ({ createExecutionLogger: jest.fn(() => mockLogger) }));
const mockTransform = jest.fn();
jest.mock('../../src/services/transformer', () => ({
  applyTransform: (...args) => mockTransform(...args), applyResponseTransform: jest.fn(), isTransformationSkipped: () => false, getTransformationSkipReason: () => null,
}));

const { processDLQRetries } = require('../../src/processor/dlq-worker');
const { scheduledIdempotencyKey } = require('../../src/utils/scheduled-idempotency-key');

const reply = (status, body = '{}') => ({ status, headers: { forEach() {}, get: () => null }, text: async () => body, clone() { return this; } });
const A = { id: 'act_a', name: 'A', targetUrl: 'https://a.example.test/in', customHeaders: { 'X-Site': 'a' }, transformation: { script: 'a' } };
const B = { id: 'act_b', name: 'B', targetUrl: 'https://b.example.test/in', httpMethod: 'PUT', customHeaders: { 'X-Site': 'b' }, transformation: { script: 'b' } };
const integration = (extra = {}) => ({ _id: 'int-1', orgId: 9, name: 'Partner', isActive: true, direction: 'OUTBOUND', targetUrl: 'https://old.example.test/', httpMethod: 'POST', retryCount: 3, signingSecrets: ['whsec_dGVzdA=='], ...extra });
const entry = (extra = {}) => ({ dlqId: 'dlq-1', traceId: 'trace-1', messageId: 'evt-1', executionLogId: 'log-1', orgId: 9, direction: 'OUTBOUND', retryCount: 0, maxRetries: 5, integrationConfigId: 'int-1', payload: { n: 1 }, metadata: {}, ...extra });
const run = async (row) => {
  mockDlq.getDLQEntriesForRetry.mockResolvedValue([row]);
  mockDlq.claimDLQEntry.mockResolvedValue(row);
  await processDLQRetries();
};
const sent = () => ({ url: mockFetch.mock.calls[0][0], ...mockFetch.mock.calls[0][1], body: JSON.parse(mockFetch.mock.calls[0][1].body) });
const lastLog = () => mockData.recordLog.mock.calls[mockData.recordLog.mock.calls.length - 1][1];
const expectParked = (fields) => {
  expect(mockDlq.updateDLQEntry).toHaveBeenCalledWith('dlq-1', 9, expect.objectContaining({ status: 'abandoned', ...fields }));
  expect(mockDlq.recordRetryAttempt).not.toHaveBeenCalled();
};

beforeEach(() => {
  jest.clearAllMocks();
  Object.keys(mockDocs).forEach((name) => delete mockDocs[name]);
  mockDocs.integration_configs = integration();
  mockLogs.getExecutionLogById.mockResolvedValue({ id: 'log-1', eventType: 'order.created', attemptCount: 4 });
  mockLogs.getExecutionLog.mockResolvedValue({ id: 'log-1', eventType: 'order.created', attemptCount: 4 });
  mockData.checkCircuitState.mockResolvedValue({ isOpen: false, state: 'CLOSED' });
  mockKeys.claimDelivery.mockResolvedValue({ claimed: true, token: 't' });
  mockTransform.mockImplementation(async (config, payload) => ({ ...payload, by: config.transformation?.script || 'integration' }));
  mockFetch.mockResolvedValue(reply(200));
});

describe('outbound', () => {
  it('sends the action that failed, with its own transform, method, headers and signature', async () => {
    mockDocs.integration_configs = integration({ actions: [A, B] });
    await run(entry({ actionId: 'act_b' }));
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(sent()).toMatchObject({ url: B.targetUrl, method: 'PUT', body: { n: 1, by: 'b' }, headers: { 'X-Site': 'b', 'Idempotency-Key': 'evt-1:action:1' } });
    expect(Object.keys(sent().headers).join()).toMatch(/signature/i);
    expect(lastLog()).toMatchObject({ id: 'log-1', traceId: 'trace-1', status: 'SUCCESS', attemptCount: 5, eventType: 'order.created' });
    expect(mockDlq.recordRetryAttempt).toHaveBeenCalledWith('dlq-1', 9, 'success');
  });

  it('an integration without actions keeps working and keeps its idempotency key', async () => {
    await run(entry());
    expect(sent()).toMatchObject({ url: 'https://old.example.test/', body: { n: 1, by: 'integration' }, headers: { 'Idempotency-Key': 'evt-1' } });
    expect(Object.keys(sent().headers).join()).toMatch(/signature/i);
    expect(mockDlq.recordRetryAttempt).toHaveBeenCalledWith('dlq-1', 9, 'success');
  });

  it('uses the dead letter id as the key when there is no message id', async () => {
    await run(entry({ messageId: null }));
    expect(sent().headers['Idempotency-Key']).toBe('dlq-1');
  });

  it('finds the destination through the original delivery log when the entry has no id', async () => {
    mockDocs.integration_configs = integration({ actions: [A, B] });
    mockLogs.getExecutionLogById.mockResolvedValue({ id: 'log-1', eventType: 'order.created', actionId: 'act_a' });
    await run(entry());
    expect(sent().url).toBe(A.targetUrl);
  });

  it.each([['removed', { actionId: 'act_gone' }], ['ambiguous', {}]])('parks a %s destination and sends nothing', async (_name, extra) => {
    mockDocs.integration_configs = integration({ actions: [A, B] });
    await run(entry(extra));
    expect(mockFetch).not.toHaveBeenCalled();
    expectParked({ resolutionMethod: 'destination_changed', destinationReview: expect.objectContaining({ required: true }) });
  });

  it.each([['one action', { actions: [A] }], ['no actions', {}]])('%s: a failure adds no dead letter and no ordinary retry', async (_name, extra) => {
    mockDocs.integration_configs = integration(extra);
    mockLogs.getExecutionLogById.mockResolvedValue({ id: 'log-1', eventType: 'order.created', attemptCount: 1 });
    mockFetch.mockResolvedValue(reply(503));
    await run(entry());
    expect(mockDlq.createDLQEntry).not.toHaveBeenCalled();
    mockLogger.fail.mock.calls.forEach(([, options]) => expect(options.createDLQ).toBe(false));
    expect(mockLogger.updateStatus).not.toHaveBeenCalledWith('retrying');
    mockData.recordLog.mock.calls.forEach(([, row]) => expect(row).toMatchObject({ status: 'FAILED', shouldRetry: false }));
    expect(mockDlq.recordRetryAttempt).toHaveBeenCalledWith('dlq-1', 9, 'failed');
  });

  it('an open circuit reschedules this entry instead of adding another', async () => {
    mockData.checkCircuitState.mockResolvedValue({ isOpen: true, state: 'OPEN', reason: 'down' });
    mockLogs.getExecutionLogById.mockResolvedValue({ id: 'log-1', attemptCount: 1 });
    await run(entry());
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockDlq.createDLQEntry).not.toHaveBeenCalled();
    expect(mockDlq.recordRetryAttempt).toHaveBeenCalledWith('dlq-1', 9, 'failed');
  });

  it('a 200 that the response rules call a failure is not a success, and waits for a person', async () => {
    mockDocs.integration_configs = integration({ responseRules: [{ bodyContains: 'rejected', outcome: 'PERMANENT', reason: 'Rejected' }] });
    mockFetch.mockResolvedValue(reply(200, '{"state":"rejected"}'));
    await run(entry());
    expectParked({ resolutionMethod: 'permanent_failure', retryCount: 1 });
  });

  it('a lost answer is parked: the partner may have it', async () => {
    mockFetch.mockRejectedValue(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
    await run(entry());
    expectParked({ resolutionMethod: 'outcome_unknown', retryCount: 1 });
  });

  it('is not resolved because another worker is sending the same event', async () => {
    mockKeys.claimDelivery.mockResolvedValue({ claimed: false, reason: 'IN_PROGRESS' });
    await run(entry());
    expect(mockDlq.recordRetryAttempt).toHaveBeenCalledWith('dlq-1', 9, 'failed');
  });

  it('sends nothing when the claim is lost', async () => {
    mockDlq.getDLQEntriesForRetry.mockResolvedValue([entry()]);
    mockDlq.claimDLQEntry.mockResolvedValue(null);
    await processDLQRetries();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockDlq.recordRetryAttempt).not.toHaveBeenCalled();
  });

  it('a person can retry after fixing a credential; the worker alone does not', async () => {
    const error = { code: 'AUTH_ERROR', message: 'Invalid login' };
    await run(entry({ error }));
    expect(mockFetch).not.toHaveBeenCalled();
    await run(entry({ error, manualRetryRequestedAt: new Date() }));
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('a redacted payload stays parked', async () => {
    await run(entry({ payload: { name: '[REDACTED]' } }));
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockDlq.recordRetryAttempt).not.toHaveBeenCalled();
  });
});

describe('delayed and recurring sends', () => {
  const scheduled = { _id: 'sched-1', orgId: 9, status: 'FAILED', eventType: 'visit.booked', originalEventId: 'evt-9', sendGeneration: 2, targetUrl: 'https://s.example.test/', httpMethod: 'PUT', originalPayload: { raw: true } };
  const row = (extra = {}) => entry({ direction: 'SCHEDULED', messageId: 'sched-1', payload: { ready: 1 }, ...extra });

  it('sends the stored payload as it is, like the scheduler did', async () => {
    mockDocs.scheduled_integrations = scheduled;
    await run(row());
    expect(mockTransform).not.toHaveBeenCalled();
    expect(sent()).toMatchObject({
      url: 'https://s.example.test/', method: 'PUT', body: { ready: 1 },
      headers: { 'X-Scheduled-Integration-ID': 'sched-1', 'Idempotency-Key': scheduledIdempotencyKey({ id: 'sched-1', sendGeneration: 2 }, 0) },
    });
    expect(mockScheduledUpdate).toHaveBeenCalledWith('scheduled_integrations', { _id: 'sched-1', orgId: 9, status: 'FAILED' }, { $set: expect.objectContaining({ status: 'SENT' }) });
    expect(mockDlq.recordRetryAttempt).toHaveBeenCalledWith('dlq-1', 9, 'success');
  });

  it.each([['gone', null], ['sent again already', { ...scheduled, status: 'SENT' }], ['cancelled', { ...scheduled, status: 'CANCELLED' }], ['a protected reminder', { ...scheduled, reminderRevision: 1 }]])(
    'parks it when the scheduled message is %s', async (_name, doc) => {
      mockDocs.scheduled_integrations = doc;
      await run(row());
      expect(mockFetch).not.toHaveBeenCalled();
      expectParked({ resolutionMethod: 'scheduled_message_changed' });
    });

  it.each([['SCHEDULED', {}], ['SCHEDULED', { integrationName: 'Job', status: 'FAILED', httpRequest: {} }], ['SCRIPT_JOB', {}]])(
    'parks a %s job row instead of posting %j', async (direction, payload) => {
      mockDocs.integration_configs = integration({ direction });
      await run(row({ direction, messageId: 'job_int-1_1', payload }));
      expect(mockFetch).not.toHaveBeenCalled();
      expectParked({ resolutionMethod: 'non_replayable_payload', destinationReview: expect.objectContaining({ required: true }) });
    });
});
