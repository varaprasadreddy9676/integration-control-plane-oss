import { describe, expect, it } from 'vitest';
import { deliverySummary, eventStatusLabel, skipReasonText } from '../features/events/eventWording';

describe('event audit wording', () => {
  it('says why an event was not delivered', () => {
    expect(skipReasonText({ skipCategory: 'NO_WEBHOOK', skipReason: 'No active integrations matched this event' })).toBe('No active integration listens for this event');
    expect(skipReasonText({ skipCategory: 'SOMETHING_NEW' })).toBe('Something new');
    expect(skipReasonText({ skipReason: 'Partial success: 1 ok, 0 scheduled, 1 failed' })).toBe('Partial success: 1 ok, 0 scheduled, 1 failed');
    expect(skipReasonText({})).toBeNull();
  });

  it('says where the event went', () => {
    const summary = (integrationsMatched: number, deliveredCount: number, failedCount: number, status = 'DELIVERED') =>
      deliverySummary({ status, deliveryStatus: { integrationsMatched, deliveredCount, failedCount } } as never);
    expect(summary(0, 0, 0, 'SKIPPED')).toBe('No integration matched');
    expect(summary(3, 2, 1)).toBe('Matched 3 integrations: 2 delivered, 1 failed');
    expect(summary(1, 0, 0)).toBe('Matched 1 integration, nothing sent right away');
    expect(deliverySummary({ status: 'PROCESSING' } as never)).toBe('Not finished yet');
    expect(deliverySummary({ status: 'SKIPPED' } as never)).toBe('—');
  });

  it('names every state without capitals or underscores', () => {
    expect(eventStatusLabel('DUPLICATE_SKIPPED')).toBe('Skipped');
    expect(eventStatusLabel('PROCESSED')).toBe('Processed');
  });
});
