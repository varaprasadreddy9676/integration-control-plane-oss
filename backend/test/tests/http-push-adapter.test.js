'use strict';

jest.mock('../../src/data/event-sources', () => ({
  claimPendingEvents: jest.fn(),
  markPendingEventDone: jest.fn(),
  markPendingEventFailed: jest.fn(),
  renewPendingEventClaim: jest.fn(),
  requeuePendingEvent: jest.fn(),
  resetStalePendingEvents: jest.fn(),
}));
jest.mock('../../src/data/execution-logs', () => ({
  hasSuccessfulExecutionForEvent: jest.fn().mockResolvedValue(false),
  hasActiveExecutionLeaseForEvent: jest.fn().mockResolvedValue(false),
}));

jest.mock('../../src/logger', () => ({
  log: jest.fn(),
  logError: jest.fn(),
}));

jest.mock('../../src/worker-heartbeat', () => ({
  updateHeartbeat: jest.fn(),
}));

const eventSourceData = require('../../src/data/event-sources');
const executionLogs = require('../../src/data/execution-logs');
const { HttpPushAdapter } = require('../../src/adapters/HttpPushAdapter');

const queuedEvent = (overrides = {}) => ({
  _id: 'mongo-event-1',
  eventId: 'push-33-order-created-1',
  orgId: 33,
  event_type: 'ORDER_CREATED',
  payload: { orderId: 42 },
  attempts: 1,
  createdAt: new Date('2026-09-23T00:00:00.000Z'),
  ...overrides,
});

describe('HttpPushAdapter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    eventSourceData.claimPendingEvents.mockResolvedValue([]);
    eventSourceData.markPendingEventDone.mockResolvedValue(undefined);
    eventSourceData.markPendingEventFailed.mockResolvedValue(undefined);
    eventSourceData.renewPendingEventClaim.mockResolvedValue(undefined);
    eventSourceData.requeuePendingEvent.mockResolvedValue(undefined);
    eventSourceData.resetStalePendingEvents.mockResolvedValue(0);
    executionLogs.hasActiveExecutionLeaseForEvent.mockResolvedValue(false);
  });

  test('claims an event and marks it done when the handler acknowledges it', async () => {
    const adapter = new HttpPushAdapter({ orgId: 33, batchSize: 5 });
    const event = queuedEvent();
    eventSourceData.claimPendingEvents.mockResolvedValueOnce([event]);
    const handler = jest.fn(async (received, ctx) => {
      expect(received).toMatchObject({ id: event.eventId, eventId: event.eventId, orgId: 33 });
      await ctx.ack();
    });

    await adapter._pollOnce(handler);

    expect(eventSourceData.claimPendingEvents).toHaveBeenCalledWith(33, 5);
    expect(eventSourceData.markPendingEventDone).toHaveBeenCalledWith(event._id);
    expect(eventSourceData.requeuePendingEvent).not.toHaveBeenCalled();
  });

  test('requeues a rejected event using the requested delay', async () => {
    const adapter = new HttpPushAdapter({ orgId: 33, maxAttempts: 5 });
    const event = queuedEvent({ attempts: 2 });
    eventSourceData.claimPendingEvents.mockResolvedValueOnce([event]);

    await adapter._pollOnce(async (_received, ctx) => {
      await ctx.nack(12_000);
    });

    expect(eventSourceData.requeuePendingEvent).toHaveBeenCalledWith(
      event._id,
      12_000,
      'Event processing requested a retry'
    );
    expect(eventSourceData.markPendingEventFailed).not.toHaveBeenCalled();
  });

  test('marks an event failed after the configured attempt limit', async () => {
    const adapter = new HttpPushAdapter({ orgId: 33, maxAttempts: 3 });
    const event = queuedEvent({ attempts: 3 });
    eventSourceData.claimPendingEvents.mockResolvedValueOnce([event]);

    await adapter._pollOnce(async (_received, ctx) => {
      await ctx.nack(1000);
    });

    expect(eventSourceData.markPendingEventFailed).toHaveBeenCalledWith(
      event._id,
      'Event processing failed after 3 attempts: Event processing requested a retry'
    );
    expect(eventSourceData.requeuePendingEvent).not.toHaveBeenCalled();
  });

  test('retries a handler exception instead of leaving the event in processing', async () => {
    const adapter = new HttpPushAdapter({ orgId: 33 });
    const event = queuedEvent();
    eventSourceData.claimPendingEvents.mockResolvedValueOnce([event]);

    await adapter._pollOnce(async () => {
      throw new Error('downstream unavailable');
    });

    expect(eventSourceData.requeuePendingEvent).toHaveBeenCalledWith(event._id, 60_000, 'downstream unavailable');
  });

  test('startup recovers stale claims only for its organization', async () => {
    const adapter = new HttpPushAdapter({ orgId: 33, staleAfterMs: 90_000 });
    await adapter.start(jest.fn());

    expect(eventSourceData.resetStalePendingEvents).toHaveBeenCalledWith(90_000, 33);
    expect(adapter.getRuntimeStatus()).toMatchObject({ running: true, sourceType: 'http_push', orgId: 33 });

    await adapter.stop();
    expect(adapter.getRuntimeStatus()).toMatchObject({ running: false });
  });

  test('periodically recovers and reprocesses an uncompleted stale claim once', async () => {
    jest.useFakeTimers();
    const adapter = new HttpPushAdapter({ orgId: 33, staleAfterMs: 120_000, recoveryIntervalMs: 1000 });
    eventSourceData.claimPendingEvents.mockResolvedValueOnce([queuedEvent()]);
    const handler = jest.fn(async (_event, ctx) => ctx.ack());
    await adapter.start(handler);
    await jest.advanceTimersByTimeAsync(1000);
    expect(eventSourceData.resetStalePendingEvents).toHaveBeenCalledTimes(2);
    expect(executionLogs.hasSuccessfulExecutionForEvent).toHaveBeenCalledWith(queuedEvent().eventId);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(eventSourceData.markPendingEventDone).toHaveBeenCalledTimes(1);
    await adapter.stop();
    jest.useRealTimers();
  });

  test('acknowledges a stale event without redelivery when its event id already succeeded', async () => {
    const adapter = new HttpPushAdapter({ orgId: 33 });
    executionLogs.hasSuccessfulExecutionForEvent.mockResolvedValueOnce(true);
    const handler = jest.fn();
    await adapter._processEvent(queuedEvent(), handler);
    expect(handler).not.toHaveBeenCalled();
    expect(eventSourceData.markPendingEventDone).toHaveBeenCalledWith('mongo-event-1');
  });

  test('requeues a duplicate queue claim while the matching execution log still has a live lease', async () => {
    const adapter = new HttpPushAdapter({ orgId: 33 });
    const event = queuedEvent();
    executionLogs.hasActiveExecutionLeaseForEvent.mockResolvedValueOnce(true);
    const handler = jest.fn();
    await adapter._processEvent(event, handler);
    expect(handler).not.toHaveBeenCalled();
    expect(eventSourceData.requeuePendingEvent).toHaveBeenCalledWith(event._id, expect.any(Number), expect.stringContaining('live execution lease'));
  });

  test('renews a live processing claim while its handler is still running', async () => {
    const adapter = new HttpPushAdapter({ orgId: 33, claimHeartbeatMs: 5 });
    await adapter._processEvent(queuedEvent(), async (_event, ctx) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await ctx.ack();
    });
    expect(eventSourceData.renewPendingEventClaim).toHaveBeenCalledWith('mongo-event-1');
  });

  test('aborts the active event when a claim heartbeat reports that the queue lease was lost', async () => {
    const adapter = new HttpPushAdapter({ orgId: 33, claimHeartbeatMs: 5 });
    const event = queuedEvent();
    eventSourceData.renewPendingEventClaim.mockResolvedValue({ matchedCount: 0 });
    let received;
    await adapter._processEvent(event, async (value, ctx) => {
      received = value;
      await new Promise((resolve) => setTimeout(resolve, 30));
      await ctx.nack();
    });
    expect(received.signal.aborted).toBe(true);
  });
});
