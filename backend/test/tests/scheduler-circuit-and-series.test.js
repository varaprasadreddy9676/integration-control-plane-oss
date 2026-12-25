'use strict';

// A due message waits while the circuit breaker is open, and a recurring series goes on
// after every final outcome of an occurrence except a deliberate cancellation.
jest.mock('../../src/config', () => ({ scheduler: { enabled: true, intervalMs: 60000, batchSize: 5, concurrency: 1 }, security: {} }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/worker-heartbeat', () => ({ markWorkerRunError: jest.fn(), markWorkerRunStart: jest.fn(), markWorkerRunSuccess: jest.fn(), setWorkerState: jest.fn(), stopWorker: jest.fn() }));
jest.mock('../../src/services/mongo-change-wakeup', () => ({ createMongoChangeWakeup: () => ({ start() {}, stop() {} }) }));
let mockNextDue = null;
jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => ({ collection: () => ({ find: () => ({ sort() { return this; }, limit() { return this; }, next: async () => mockNextDue }) }) })),
}));
jest.mock('../../src/utils/execution-logger', () => ({ createExecutionLogger: () => ({ start: async () => {}, addStep: async () => {}, updateStatus: async () => {}, success: async () => {}, fail: async () => {} }) }));
jest.mock('../../src/stages/redaction', () => ({ effectiveRedaction: jest.fn(async () => ({})) }));
jest.mock('../../src/processor/delivery-engine', () => ({ deliverSingleAction: jest.fn() }));
jest.mock('../../src/data', () => ({
  checkCircuitState: jest.fn(),
  createScheduledIntegration: jest.fn(),
  getIntegration: jest.fn(),
  getPendingScheduledIntegrations: jest.fn(),
  getRecurringOccurrence: jest.fn(),
  getSentRecurringIntegrations: jest.fn(),
  getSuccessfulScheduledExecutions: jest.fn(),
  getUiConfigForEntity: jest.fn(async () => null),
  markRecurringOccurrenceEnsured: jest.fn(),
  recordDeliveryFailure: jest.fn(),
  recordDeliverySuccess: jest.fn(),
  recordLog: jest.fn(),
  refreshScheduledProcessingHeartbeat: jest.fn(async () => true),
  resetStuckProcessingIntegrations: jest.fn(async () => 0),
  updateScheduledIntegrationStatus: jest.fn(),
}));

const data = require('../../src/data');
const { deliverSingleAction } = require('../../src/processor/delivery-engine');
const { startSchedulerWorker } = require('../../src/processor/scheduler-worker');

const NOW = new Date('2026-06-01T10:00:00.000Z').getTime();
const HOUR = 3600000;
const integration = { id: 'integration-1', orgId: 9, name: 'Weekly update', isActive: true, retryCount: 1, actions: [{ id: 'act_1', name: 'A', targetUrl: 'https://a.example.test' }] };
const row = (extra = {}) => ({
  id: 'row-1', orgId: 9, integrationConfigId: 'integration-1', originalEventId: 'event-1', eventType: 'test.event',
  status: 'PROCESSING', attemptCount: 0, payload: {}, scheduledFor: new Date(NOW - 1000).toISOString(), processingLeaseToken: 'lease-1', ...extra,
});
const recurring = (extra = {}) => ({ firstOccurrence: NOW - 1000, intervalMs: HOUR, maxOccurrences: 5, endDate: null, occurrenceNumber: 1, ...extra });
const statusCalls = () => data.updateScheduledIntegrationStatus.mock.calls.map(([, status, details]) => ({ status, ...details }));

let stop;
const run = async (...rows) => {
  data.getPendingScheduledIntegrations.mockResolvedValueOnce(rows);
  stop = startSchedulerWorker();
  await jest.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: NOW });
  mockNextDue = null;
  data.checkCircuitState.mockResolvedValue({ isOpen: false, state: 'CLOSED' });
  data.createScheduledIntegration.mockResolvedValue({ id: 'row-2' });
  data.getIntegration.mockResolvedValue(integration);
  data.getPendingScheduledIntegrations.mockReset().mockResolvedValue([]);
  data.getRecurringOccurrence.mockResolvedValue(null);
  data.getSentRecurringIntegrations.mockReset().mockResolvedValue([]);
  data.getSuccessfulScheduledExecutions.mockResolvedValue({ executions: [], rowSucceeded: false, logId: null });
  data.markRecurringOccurrenceEnsured.mockResolvedValue(true);
  data.updateScheduledIntegrationStatus.mockResolvedValue(true);
  deliverSingleAction.mockResolvedValue({ status: 'SUCCESS' });
});

afterEach(async () => {
  await stop?.();
  jest.useRealTimers();
});

describe('open circuit breaker', () => {
  it('defers a due message until after the circuit reopens, without using an attempt', async () => {
    const retryAt = new Date(NOW + 5 * 60000);
    data.checkCircuitState.mockResolvedValue({ isOpen: true, state: 'OPEN', reason: 'Circuit open', retryAt });
    await run(row({ attemptCount: 1, recurringConfig: recurring() }));

    expect(deliverSingleAction).not.toHaveBeenCalled();
    const [update] = statusCalls();
    expect(update.status).toBe('PENDING');
    expect(new Date(update.scheduledFor).getTime()).toBeGreaterThan(retryAt.getTime());
    expect(update).not.toHaveProperty('attemptCount');
    expect(statusCalls()).toHaveLength(1);
    expect(data.createScheduledIntegration).not.toHaveBeenCalled(); // not a final outcome
  });

  it('never defers into the past when the reopen time has just gone by', async () => {
    data.checkCircuitState.mockResolvedValue({ isOpen: true, state: 'OPEN', reason: 'Circuit open', retryAt: new Date(NOW - 60000) });
    await run(row());
    expect(new Date(statusCalls()[0].scheduledFor).getTime()).toBeGreaterThan(NOW);
  });

  it('wakes at the deferred time, not at the original due time of a reminder', async () => {
    mockNextDue = { scheduledFor: new Date(NOW + 60000), reminderDueAt: new Date(NOW - 60000) };
    await run();
    expect(data.getPendingScheduledIntegrations).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(59000);
    expect(data.getPendingScheduledIntegrations).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1000);
    expect(data.getPendingScheduledIntegrations).toHaveBeenCalledTimes(2);
  });

  it('does not wake again once stopped, even when the last cycle ends after stop()', async () => {
    mockNextDue = { scheduledFor: new Date(NOW + 1000) };
    stop = startSchedulerWorker();
    await stop();
    await jest.advanceTimersByTimeAsync(5000);
    expect(data.getPendingScheduledIntegrations).toHaveBeenCalledTimes(1);
  });

  it('does not spin when the next message is more than 25 days away', async () => {
    mockNextDue = { scheduledFor: new Date(NOW + 40 * 24 * HOUR) };
    await run();
    await jest.advanceTimersByTimeAsync(5000);
    expect(data.getPendingScheduledIntegrations).toHaveBeenCalledTimes(1);
  });
});

describe('recurring series', () => {
  const nextCreated = () => data.createScheduledIntegration.mock.calls.map(([input]) => input.recurringConfig.occurrenceNumber);

  it('creates the next occurrence after a final failure', async () => {
    deliverSingleAction.mockResolvedValue({ status: 'FAILED' });
    await run(row({ recurringConfig: recurring() }));
    expect(statusCalls()[0]).toMatchObject({ status: 'FAILED', nextOccurrenceDue: true });
    expect(nextCreated()).toEqual([2]);
    expect(data.createScheduledIntegration.mock.calls[0][0].scheduledFor).toBe(NOW - 1000 + HOUR);
    expect(data.markRecurringOccurrenceEnsured).toHaveBeenCalledWith('row-1');
  });

  it('creates the next occurrence after a skipped one', async () => {
    deliverSingleAction.mockResolvedValue({ status: 'SKIPPED' });
    await run(row({ recurringConfig: recurring() }));
    expect(statusCalls()[0]).toMatchObject({ status: 'CANCELLED', nextOccurrenceDue: true });
    expect(nextCreated()).toEqual([2]);
  });

  it('creates the next occurrence after an unexpected error, and after a recovered send', async () => {
    data.checkCircuitState.mockRejectedValueOnce(new Error('boom'));
    await run(row({ recurringConfig: recurring() }));
    expect(statusCalls()[0]).toMatchObject({ status: 'FAILED', nextOccurrenceDue: true });
    expect(nextCreated()).toEqual([2]);
    await stop();

    data.createScheduledIntegration.mockClear();
    data.getSuccessfulScheduledExecutions.mockResolvedValue({ executions: [], rowSucceeded: true, logId: 'log-1' });
    await run(row({ recurringConfig: recurring() }));
    expect(nextCreated()).toEqual([2]);
  });

  it('does not continue while the occurrence will be retried', async () => {
    data.getIntegration.mockResolvedValue({ ...integration, retryCount: 5 });
    deliverSingleAction.mockResolvedValue({ status: 'RETRYING' });
    await run(row({ recurringConfig: recurring() }));
    expect(statusCalls()[0].status).toBe('PENDING');
    expect(nextCreated()).toEqual([]);
  });

  it('ends with the integration: switched off or deleted', async () => {
    data.getIntegration.mockResolvedValueOnce({ ...integration, isActive: false }).mockResolvedValueOnce(null);
    await run(row({ recurringConfig: recurring() }), row({ id: 'row-x', recurringConfig: recurring() }));
    expect(statusCalls().map((call) => call.status)).toEqual(['CANCELLED', 'FAILED']);
    expect(statusCalls().some((call) => call.nextOccurrenceDue)).toBe(false);
    expect(nextCreated()).toEqual([]);
  });

  it('respects the occurrence limit and the end date', async () => {
    deliverSingleAction.mockResolvedValue({ status: 'FAILED' });
    await run(
      row({ recurringConfig: recurring({ occurrenceNumber: 5 }) }),
      row({ id: 'row-3', recurringConfig: recurring({ maxOccurrences: null, endDate: NOW + HOUR / 2 }) })
    );
    expect(nextCreated()).toEqual([]);
    expect(data.markRecurringOccurrenceEnsured).toHaveBeenCalledTimes(2);
  });

  it('creates nothing when the next occurrence exists, or was already confirmed before a manual retry', async () => {
    deliverSingleAction.mockResolvedValue({ status: 'FAILED' });
    data.getRecurringOccurrence.mockResolvedValue({ id: 'row-2' });
    await run(row({ recurringConfig: recurring() }), row({ id: 'row-4', recurringConfig: recurring({ nextEnsuredAt: new Date() }) }));
    expect(nextCreated()).toEqual([]);
  });

  it('retries a next occurrence that could not be created, on a timer, without a change event', async () => {
    deliverSingleAction.mockResolvedValue({ status: 'FAILED' });
    data.createScheduledIntegration.mockRejectedValueOnce(new Error('database away'));
    await run(row({ recurringConfig: recurring() }));
    expect(data.markRecurringOccurrenceEnsured).not.toHaveBeenCalled();

    data.getSentRecurringIntegrations.mockResolvedValueOnce([row({ status: 'FAILED', recurringConfig: recurring() })]);
    await jest.advanceTimersByTimeAsync(60000);
    expect(nextCreated()).toEqual([2, 2]);
    expect(data.markRecurringOccurrenceEnsured).toHaveBeenCalledTimes(1);
  });
});
