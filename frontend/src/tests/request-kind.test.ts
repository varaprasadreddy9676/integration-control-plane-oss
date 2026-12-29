import { describe, expect, it } from 'vitest';
import { REQUEST_TITLES, requestKind } from '../features/logs/utils/outcomeLabel';

describe('what a delivery log may call its request', () => {
  const event = { entityRID: 1, patient: {} };

  it('is "what was sent" only when something left the gateway', () => {
    expect(requestKind({ gatewayOutcome: 'sent', requestPayload: { task_body: [] } })).toBe('sent');
    expect(requestKind({ requestPayload: { a: 1 } })).toBe('sent');
  });

  it('never presents the received event as sent', () => {
    const kind = requestKind({ gatewayOutcome: 'failed_before_send', requestPayload: event, originalPayload: event });
    expect(kind).toBe('unsent-event');
    expect(REQUEST_TITLES[kind].section).toBe('Nothing was sent');
    expect(requestKind({ gatewayOutcome: 'skipped', requestPayload: null })).toBe('unsent-event');
  });

  it('names a prepared message that did not go as not sent', () => {
    expect(requestKind({ gatewayOutcome: 'failed_before_send', requestPayload: { task_body: [] }, originalPayload: event })).toBe('unsent-message');
  });
});
