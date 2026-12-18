import { describe, it, expect } from 'vitest';
import { outcomeLabel, recipientLabel } from '../features/logs/utils/outcomeLabel';

describe('outcome labels (issue #19)', () => {
  it.each([
    [{ gatewayOutcome: 'sent', partnerOutcome: 'accepted', partnerEvidence: { kind: 'http', httpStatus: 202 } }, 'Accepted by partner'],
    [{ gatewayOutcome: 'sent', partnerOutcome: 'accepted', partnerEvidence: { kind: 'hl7_ack', ackCode: 'AA' } }, 'HL7 ACK accepted (AA)'],
    [{ gatewayOutcome: 'sent', partnerOutcome: 'accepted', partnerEvidence: { kind: 'adapter', adapterCode: 'm1' } }, 'Accepted by partner'],
    [{ gatewayOutcome: 'sent', partnerOutcome: 'rejected', partnerEvidence: { kind: 'hl7_ack', ackCode: 'AE' } }, 'HL7 ACK rejected (AE)'],
    [{ gatewayOutcome: 'sent', partnerOutcome: 'rejected', partnerEvidence: { kind: 'http', httpStatus: 422 } }, 'Rejected by partner (HTTP 422)'],
    [{ gatewayOutcome: 'sent', partnerOutcome: 'no_answer' }, 'No answer from partner'],
    [{ gatewayOutcome: 'sent', partnerOutcome: 'unknown' }, 'Outcome unknown: check partner status'],
    [{ gatewayOutcome: 'held', partnerOutcome: 'not_applicable' }, 'Held, not sent'],
    [{ gatewayOutcome: 'skipped', partnerOutcome: 'not_applicable' }, 'Skipped, not sent'],
    [{ gatewayOutcome: 'failed_before_send', partnerOutcome: 'not_applicable' }, 'Failed before sending'],
  ])('%j → %s', (log, label) => {
    expect(outcomeLabel(log as never)).toBe(label);
  });

  it('says nothing for a log from before the outcome fields, so the old display stays', () => {
    expect(outcomeLabel({} as never)).toBeNull();
  });

  it('recipient layer', () => {
    expect(recipientLabel({ recipientOutcome: 'confirmed' } as never)).toBe('Recipient confirmed');
    expect(recipientLabel({ recipientOutcome: 'not_confirmed' } as never)).toBe('Recipient not confirmed');
    expect(recipientLabel({ recipientOutcome: 'unavailable' } as never)).toBe('Recipient status unavailable');
    expect(recipientLabel({} as never)).toBeNull();
  });
});
