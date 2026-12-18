'use strict';

// Characterisation (issue #14): event-processor.js records outcomes with made-up HTTP codes.
//   ~389  an event held because the integration is paused is logged with responseStatus 202
//   ~479  an event held until condition rules release it is logged PENDING with responseStatus 202
//   ~431  a held integration whose transformation returns nothing is logged SKIPPED with 204
// Nothing was sent in any of these. KNOWN BUG: #19 (three-layer outcomes).

jest.mock('../../src/data', () => ({
  resolveOrgIdFromEvent: jest.fn(() => 648),
  listIntegrationsForProcessing: jest.fn(),
  markEventComplete: jest.fn(),
  recordLog: jest.fn(),
  createHeldOutboundDelivery: jest.fn(),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn() }));
jest.mock('../../src/services/transformer', () => ({
  applyTransform: jest.fn(),
  getTransformationSkipReason: jest.fn(() => null),
  isTransformationSkipped: jest.fn(() => false),
}));
jest.mock('../../src/services/scheduler', () => ({ executeSchedulingScript: jest.fn() }));
jest.mock('../../src/processor/event-normalizer', () => ({ normalizeEventSubject: jest.fn().mockResolvedValue(null) }));
jest.mock('../../src/utils/event-utils', () => ({ generateCorrelationId: jest.fn(() => 'corr-held-1') }));
jest.mock('../../src/stages/waiters', () => ({ claimEvent: jest.fn().mockResolvedValue([]) }));
jest.mock('../../src/stages/integration-hold', () => ({ enqueue: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../src/processor/delivery-engine', () => ({ deliverToIntegration: jest.fn() }));

const data = require('../../src/data');
const { applyTransform } = require('../../src/services/transformer');
const { processEvent } = require('../../src/processor/event-processor');

const event = { id: 'evt-held-1', event_type: 'ORDER_SHIPPED', payload: { orderId: 'order-1' } };
const integration = {
  id: 'cfg-held',
  name: 'Held order feed',
  eventType: 'ORDER_SHIPPED',
  targetUrl: 'https://partner.example.test/hook',
  httpMethod: 'POST',
};
const loggedRow = () => data.recordLog.mock.calls[0][1];

describe('characterisation: held events are logged with made-up HTTP codes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    data.recordLog.mockResolvedValue('log-held-1');
    data.markEventComplete.mockResolvedValue(undefined);
    data.createHeldOutboundDelivery.mockResolvedValue({ id: 'held-1' });
    applyTransform.mockResolvedValue({ outbound: true });
  });

  describe('paused integration (~389)', () => {
    beforeEach(() => data.listIntegrationsForProcessing.mockResolvedValue([{ ...integration, holdPaused: true }]));

    it('current: logged HELD with responseStatus 202', async () => {
      await processEvent(event);
      expect(loggedRow()).toMatchObject({ status: 'HELD', responseStatus: 202, errorMessage: 'Queued while integration is held' });
    });

    // KNOWN BUG: #19. Nothing was sent, so there is no HTTP status to record.
    test.failing('should not record an HTTP status for a held event', async () => {
      await processEvent(event);
      expect(loggedRow().responseStatus ?? null).toBeNull();
    });
  });

  describe('held until condition rules release it (~479)', () => {
    beforeEach(() =>
      data.listIntegrationsForProcessing.mockResolvedValue([{ ...integration, deliveryMode: 'WAIT_FOR_CONDITION' }])
    );

    it('current: logged PENDING with responseStatus 202', async () => {
      await processEvent(event);
      expect(loggedRow()).toMatchObject({
        status: 'PENDING',
        responseStatus: 202,
        errorMessage: 'Held until condition rules release this payload',
      });
    });

    // KNOWN BUG: #19.
    test.failing('should not record an HTTP status for an event held for conditions', async () => {
      await processEvent(event);
      expect(loggedRow().responseStatus ?? null).toBeNull();
    });
  });

  describe('held integration whose transformation returns nothing (~431)', () => {
    it('current: logged SKIPPED with responseStatus 204', async () => {
      data.listIntegrationsForProcessing.mockResolvedValue([{ ...integration, deliveryMode: 'WAIT_FOR_CONDITION' }]);
      applyTransform.mockResolvedValue(null);
      await processEvent(event);
      expect(loggedRow()).toMatchObject({ status: 'SKIPPED', responseStatus: 204 });
    });
  });
});
