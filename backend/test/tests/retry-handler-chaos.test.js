'use strict';

jest.mock('../../src/config', () => ({ worker: { retryBatchSize: 5, maxRetryProcessingTimeMs: 10000 } }));
jest.mock('../../src/data', () => ({
  getFailedLogsForRetry: jest.fn(), getIntegrationById: jest.fn(), markLogAsAbandoned: jest.fn(),
}));
jest.mock('../../src/data/dlq', () => ({ createDLQEntry: jest.fn() }));
jest.mock('../../src/logger', () => ({ log: jest.fn() }));
jest.mock('../../src/processor/delivery-engine', () => ({ deliverSingleAction: jest.fn(), deliverToIntegration: jest.fn() }));
jest.mock('../../src/data/delivery', () => ({ checkCircuitState: jest.fn(async () => ({ isOpen: false })) }));

const data = require('../../src/data');
const dlqData = require('../../src/data/dlq');
const { deliverToIntegration } = require('../../src/processor/delivery-engine');
const { processRetries } = require('../../src/processor/retry-handler');

beforeEach(() => {
  jest.clearAllMocks();
  data.getFailedLogsForRetry.mockResolvedValue([]);
  data.getIntegrationById.mockResolvedValue({ id: 'integration-1', orgId: 11, isActive: true, retryCount: 1 });
  data.markLogAsAbandoned.mockResolvedValue(undefined);
  dlqData.createDLQEntry.mockResolvedValue('dlq-1');
  deliverToIntegration.mockResolvedValue(undefined);
});

test('allows the retry count configured by delivery-engine total-attempt semantics', async () => {
  data.getFailedLogsForRetry.mockResolvedValue([{
    id: 'log-1', integrationConfigId: 'integration-1', orgId: 11,
    // Retry claim has already persisted attempt 2 before dispatch.
    attemptCount: 2, eventType: 'ORDER_PLACED', requestPayload: { id: 1 }, lastAttemptAt: new Date(0),
  }]);
  await expect(processRetries()).resolves.toBe(1);
  expect(deliverToIntegration).toHaveBeenCalledTimes(1);
  expect(data.markLogAsAbandoned).not.toHaveBeenCalled();
});

test('abandons a retry whose stored payload contains redaction markers without sending it', async () => {
  data.getFailedLogsForRetry.mockResolvedValue([{
    id: 'redacted-log', integrationConfigId: 'integration-1', orgId: 11,
    attemptCount: 1, eventType: 'ORDER_PLACED', originalPayload: { patient: '[REDACTED]' }, lastAttemptAt: new Date(0),
  }]);
  await expect(processRetries()).resolves.toBe(0);
  expect(data.markLogAsAbandoned).toHaveBeenCalledWith('redacted-log', expect.stringContaining('redacted or truncated'));
  expect(deliverToIntegration).not.toHaveBeenCalled();
});

test('creates a DLQ entry when a retry is abandoned after the allowed attempts', async () => {
  data.getFailedLogsForRetry.mockResolvedValue([{
    id: 'log-2', integrationConfigId: 'integration-1', orgId: 11,
    // Attempt 3 was claimed after the configured one retry was already spent.
    attemptCount: 3, eventType: 'ORDER_PLACED', requestPayload: { id: 2 }, lastAttemptAt: new Date(0),
  }]);
  await processRetries();
  expect(data.markLogAsAbandoned).toHaveBeenCalledWith('log-2', 'Max attempts (1) exceeded');
  expect(dlqData.createDLQEntry).toHaveBeenCalledWith(expect.objectContaining({
    executionLogId: 'log-2', integrationConfigId: 'integration-1', orgId: 11,
  }));
});
