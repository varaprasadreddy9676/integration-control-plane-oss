import { describe, expect, it } from 'vitest';
import { summarizeReceivedEventTypes } from '../features/events/received-event-types';

describe('received event types', () => {
  it('lists each type once, newest event first, with a count', () => {
    expect(
      summarizeReceivedEventTypes([
        { eventId: 'e3', eventType: 'order.created', receivedAt: '2026-12-04T10:03:00Z' },
        { eventId: 'e2', eventType: 'payment.failed' },
        { eventId: 'e1', eventType: 'order.created' },
        { eventId: 'e0', eventType: '  ' },
        { eventType: 'no-id' },
      ])
    ).toEqual([
      { eventType: 'order.created', latestEventId: 'e3', receivedAt: '2026-12-04T10:03:00Z', count: 2 },
      { eventType: 'payment.failed', latestEventId: 'e2', receivedAt: undefined, count: 1 },
    ]);
  });
});
