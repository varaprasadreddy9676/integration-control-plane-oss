'use strict';

// event-processor.js used to record held and skipped events with made-up HTTP codes (202, 204).
// Nothing was sent in any of these, so (issue #19) they now carry the three outcome layers and no
// HTTP status:
//   an event held because the integration is paused          gateway held, partner not_applicable
//   an event held until condition rules release it            gateway held, partner not_applicable
//   a held integration whose transformation returns nothing  gateway skipped, partner not_applicable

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

describe('held and skipped events are logged without an HTTP status', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    data.recordLog.mockResolvedValue('log-held-1');
    data.markEventComplete.mockResolvedValue(undefined);
    data.createHeldOutboundDelivery.mockResolvedValue({ id: 'held-1' });
    applyTransform.mockResolvedValue({ outbound: true });
  });

  describe('paused integration (~389)', () => {
    beforeEach(() => data.listIntegrationsForProcessing.mockResolvedValue([{ ...integration, holdPaused: true }]));

    it('logged HELD, held at the gateway, with no HTTP status', async () => {
      await processEvent(event);
      expect(loggedRow()).toMatchObject({ status: 'HELD', gatewayOutcome: 'held', partnerOutcome: 'not_applicable', errorMessage: 'Queued while integration is held' });
      expect(loggedRow().responseStatus ?? null).toBeNull();
    });

    it('issue #33: a held event is outcome "held" with no 202 anywhere', async () => {
      await processEvent(event);
      const row = loggedRow();
      expect(row.gatewayOutcome).toBe('held');
      expect(JSON.stringify(row)).not.toMatch(/202/);
    });

    it('issue #33: when the hold is full the event is not stored, and the log says so without claiming it is held', async () => {
      require('../../src/stages/integration-hold').enqueue.mockResolvedValueOnce({ stored: false, reason: 'HOLD_FULL', cap: 10000 });
      await processEvent(event);
      expect(loggedRow()).toMatchObject({ status: 'FAILED', gatewayOutcome: 'failed_before_send' });
      expect(loggedRow().errorMessage).toMatch(/Not stored.*10000/);
    });
  });

  describe('held until condition rules release it (~479)', () => {
    beforeEach(() =>
      data.listIntegrationsForProcessing.mockResolvedValue([{ ...integration, deliveryMode: 'WAIT_FOR_CONDITION' }])
    );

    it('logged PENDING, held at the gateway, with no HTTP status', async () => {
      await processEvent(event);
      expect(loggedRow()).toMatchObject({
        status: 'PENDING',
        gatewayOutcome: 'held',
        partnerOutcome: 'not_applicable',
        errorMessage: 'Held until condition rules release this payload',
      });
      expect(loggedRow().responseStatus ?? null).toBeNull();
    });

  });

  describe('held integration whose transformation returns nothing (~431)', () => {
    it('logged SKIPPED, skipped at the gateway, with no HTTP status', async () => {
      data.listIntegrationsForProcessing.mockResolvedValue([{ ...integration, deliveryMode: 'WAIT_FOR_CONDITION' }]);
      applyTransform.mockResolvedValue(null);
      await processEvent(event);
      expect(loggedRow()).toMatchObject({ status: 'SKIPPED', gatewayOutcome: 'skipped', partnerOutcome: 'not_applicable' });
      expect(loggedRow().responseStatus ?? null).toBeNull();
    });
  });
});
