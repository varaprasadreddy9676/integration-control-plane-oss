'use strict';

// Issue #16 (first written as a characterisation test in #14): retry-handler.js resolves "which
// destination" by the permanent id stored on the log (actionId), never by position.
//   - automatic retry (processRetries)
//   - manual replay (replayEvent)
// Data below is invented.

const mockDeliverSingleAction = jest.fn();
const mockDeliverToIntegration = jest.fn();
const dlq = () => require('../../src/data/dlq');

jest.mock('../../src/data', () => ({
  getFailedLogsForRetry: jest.fn(),
  getIntegrationById: jest.fn(),
  getLogById: jest.fn(),
  markLogAsAbandoned: jest.fn().mockResolvedValue(undefined),
  markDestinationNeedsReview: jest.fn().mockResolvedValue(undefined),
  recordLog: jest.fn().mockResolvedValue('log-x'),
  renewRetryLease: jest.fn().mockResolvedValue(true),
  releaseRetryLease: jest.fn().mockResolvedValue(undefined),
  deferRetryLease: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/data/dlq', () => ({ createDLQEntry: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../src/data/delivery', () => ({ checkCircuitState: jest.fn().mockResolvedValue({ isOpen: false }) }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/config', () => ({ worker: {}, security: {}, sending: { paused: false } }));
jest.mock('../../src/processor/delivery-engine', () => ({
  deliverSingleAction: (...args) => mockDeliverSingleAction(...args),
  deliverToIntegration: (...args) => mockDeliverToIntegration(...args),
}));

const data = require('../../src/data');
const { processRetries, replayEvent } = require('../../src/processor/retry-handler');

const partnerA = { id: 'act_aaaaaaaaaaaa', name: 'Partner A', targetUrl: 'https://a.partner.example.test/hook' };
const partnerB = { id: 'act_bbbbbbbbbbbb', name: 'Partner B', targetUrl: 'https://b.partner.example.test/hook' };

// The log was written when index 0 was Partner A and index 1 was Partner B.
// Afterwards someone reordered the destinations.
const integrationBefore = { id: 'cfg-1', name: 'Order shipped', isActive: true, orgId: 5, actions: [partnerA, partnerB] };
const integrationAfterReorder = { ...integrationBefore, actions: [partnerB, partnerA] };

const failedLogForPartnerA = {
  id: 'log-1',
  integrationConfigId: 'cfg-1',
  orgId: 5,
  eventType: 'ORDER_SHIPPED',
  actionIndex: 0, // Partner A at the time
  actionId: partnerA.id,
  attemptCount: 2,
  originalPayload: { orderId: 'order-1' },
  status: 'FAILED',
};
// A log written before destinations had ids.
const { actionId: _omitted, ...oldLogForPartnerA } = failedLogForPartnerA;

describe('retry-handler resolves the destination by id', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeliverSingleAction.mockResolvedValue({ status: 'SUCCESS' });
    data.markLogAsAbandoned.mockResolvedValue(undefined);
    data.markDestinationNeedsReview.mockResolvedValue(undefined);
    data.getFailedLogsForRetry.mockResolvedValue([failedLogForPartnerA]);
    data.getLogById.mockResolvedValue(failedLogForPartnerA);
    data.getIntegrationById.mockResolvedValue(integrationBefore);
  });

  describe('automatic retry', () => {
    it('with the original order, a retry goes to Partner A', async () => {
      await processRetries(0, 1000);
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(partnerA);
    });

    it('should retry Partner A after a reorder (and logs its new position)', async () => {
      data.getIntegrationById.mockResolvedValue(integrationAfterReorder);
      await processRetries(0, 1000);
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(partnerA);
      expect(mockDeliverSingleAction.mock.calls[0][4]).toBe(1);
    });

    it('still retries a renamed destination', async () => {
      const renamed = { ...partnerA, name: 'Partner A (renamed)' };
      data.getIntegrationById.mockResolvedValue({ ...integrationBefore, actions: [partnerB, renamed] });
      await processRetries(0, 1000);
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(renamed);
    });

    it('does not send when the destination was deleted, even if another one now sits at its position', async () => {
      data.getIntegrationById.mockResolvedValue({ ...integrationBefore, actions: [partnerB] });
      await processRetries(0, 1000);
      expect(mockDeliverSingleAction).not.toHaveBeenCalled();
      expect(mockDeliverToIntegration).not.toHaveBeenCalled();
      expect(data.markDestinationNeedsReview).toHaveBeenCalledWith('log-1', 'Destination was removed');
    });

    it('old record, one destination now: resolves', async () => {
      data.getFailedLogsForRetry.mockResolvedValue([oldLogForPartnerA]);
      data.getIntegrationById.mockResolvedValue({ ...integrationBefore, actions: [partnerB] });
      await processRetries(0, 1000);
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(partnerB);
    });

    it('old record, two destinations and no id: blocked and marked for review', async () => {
      data.getFailedLogsForRetry.mockResolvedValue([oldLogForPartnerA]);
      await processRetries(0, 1000);
      expect(mockDeliverSingleAction).not.toHaveBeenCalled();
      expect(data.markDestinationNeedsReview).toHaveBeenCalledWith('log-1', 'Destination changed since this delivery: review before sending');
    });

    it('old record with a unique name and an unchanged URL: resolves', async () => {
      data.getFailedLogsForRetry.mockResolvedValue([{ ...oldLogForPartnerA, actionName: 'Partner A', targetUrl: partnerA.targetUrl }]);
      data.getIntegrationById.mockResolvedValue(integrationAfterReorder);
      await processRetries(0, 1000);
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(partnerA);
    });
  });

  describe('manual replay', () => {
    it('should replay to Partner A after a reorder', async () => {
      data.getIntegrationById.mockResolvedValue(integrationAfterReorder);
      await replayEvent('log-1', 5, {});
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(partnerA);
      expect(mockDeliverSingleAction.mock.calls[0][4]).toBe(1);
    });

    it('refuses with the reason when the destination was removed', async () => {
      data.getIntegrationById.mockResolvedValue({ ...integrationBefore, actions: [partnerB] });
      await expect(replayEvent('log-1', 5, {})).rejects.toMatchObject({ statusCode: 409, code: 'DESTINATION_CHANGED', message: 'Destination was removed' });
      expect(mockDeliverSingleAction).not.toHaveBeenCalled();
    });

    it('refuses an old record with two destinations and no id', async () => {
      data.getLogById.mockResolvedValue(oldLogForPartnerA);
      await expect(replayEvent('log-1', 5, {})).rejects.toMatchObject({
        statusCode: 409,
        code: 'DESTINATION_CHANGED',
        message: 'Destination changed since this delivery: review before sending',
      });
      expect(mockDeliverSingleAction).not.toHaveBeenCalled();
    });

    it('replays an old record when there is only one destination', async () => {
      data.getLogById.mockResolvedValue(oldLogForPartnerA);
      data.getIntegrationById.mockResolvedValue({ ...integrationBefore, actions: [partnerB] });
      await replayEvent('log-1', 5, {});
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(partnerB);
    });
  });
});
