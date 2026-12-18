'use strict';

// Characterisation (issue #14): retry-handler.js resolves "which destination" by the position
// stored on the log (actionIndex) in the integration's CURRENT actions array.
//   - automatic retry:  integration.actions[logEntry.actionIndex]   (~line 130)
//   - manual replay:    integration.actions[originalLog.actionIndex] (~line 318)
// KNOWN BUG: #16 (resolve destinations by id). Data below is invented.

const mockDeliverSingleAction = jest.fn();
const mockDeliverToIntegration = jest.fn();

jest.mock('../../src/data', () => ({
  getFailedLogsForRetry: jest.fn(),
  getIntegrationById: jest.fn(),
  getLogById: jest.fn(),
  markLogAsAbandoned: jest.fn().mockResolvedValue(undefined),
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

const partnerA = { id: 'dest-a', name: 'Partner A', targetUrl: 'https://a.partner.example.test/hook' };
const partnerB = { id: 'dest-b', name: 'Partner B', targetUrl: 'https://b.partner.example.test/hook' };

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
  attemptCount: 2,
  originalPayload: { orderId: 'order-1' },
  status: 'FAILED',
};

describe('characterisation: retry-handler destination by position', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeliverSingleAction.mockResolvedValue({ status: 'SUCCESS' });
    data.markLogAsAbandoned.mockResolvedValue(undefined);
    data.getFailedLogsForRetry.mockResolvedValue([failedLogForPartnerA]);
    data.getLogById.mockResolvedValue(failedLogForPartnerA);
    data.getIntegrationById.mockResolvedValue(integrationBefore);
  });

  describe('automatic retry (~line 130)', () => {
    it('current: with the original order, a retry of index 0 goes to Partner A', async () => {
      await processRetries(0, 1000);
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(partnerA);
    });

    it('current: after the destinations are reordered, the same log is retried to Partner B', async () => {
      data.getIntegrationById.mockResolvedValue(integrationAfterReorder);
      await processRetries(0, 1000);
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(partnerB);
    });

    // KNOWN BUG: #16. The retry must go to the partner that failed, whatever the order is now.
    test.failing('should retry Partner A after a reorder', async () => {
      data.getIntegrationById.mockResolvedValue(integrationAfterReorder);
      await processRetries(0, 1000);
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(partnerA);
    });
  });

  describe('manual replay (~line 318)', () => {
    it('current: after a reorder, replay of the same log is sent to Partner B', async () => {
      data.getIntegrationById.mockResolvedValue(integrationAfterReorder);
      await replayEvent('log-1', 5, {});
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(partnerB);
    });

    // KNOWN BUG: #16.
    test.failing('should replay to Partner A after a reorder', async () => {
      data.getIntegrationById.mockResolvedValue(integrationAfterReorder);
      await replayEvent('log-1', 5, {});
      expect(mockDeliverSingleAction.mock.calls[0][1]).toBe(partnerA);
    });

    it('current: if the destination was removed, replay fails with "Action index 1 not found"', async () => {
      data.getLogById.mockResolvedValue({ ...failedLogForPartnerA, actionIndex: 1 });
      data.getIntegrationById.mockResolvedValue({ ...integrationBefore, actions: [partnerA] });
      await expect(replayEvent('log-1', 5, {})).rejects.toThrow('Action index 1 not found');
    });
  });
});
