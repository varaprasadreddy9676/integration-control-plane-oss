/**
 * Words for the three layers of a delivery (issue #19): what the gateway did, what the partner
 * said, and whether the recipient got it. A log written before these fields has none, and the
 * console keeps showing what it showed.
 */

export interface OutcomeFields {
  gatewayOutcome?: 'sent' | 'held' | 'skipped' | 'failed_before_send' | null;
  partnerOutcome?: 'accepted' | 'rejected' | 'no_answer' | 'unknown' | 'not_applicable' | null;
  partnerEvidence?: { kind: 'http' | 'hl7_ack' | 'adapter'; httpStatus?: number; ackCode?: string; adapterCode?: string } | null;
  recipientOutcome?: 'confirmed' | 'not_confirmed' | 'unavailable' | null;
}

export const outcomeLabel = (log: OutcomeFields): string | null => {
  const evidence = log.partnerEvidence;
  if (log.gatewayOutcome === 'held') return 'Held, not sent';
  if (log.gatewayOutcome === 'skipped') return 'Skipped, not sent';
  if (log.gatewayOutcome === 'failed_before_send') return 'Failed before sending';
  if (log.gatewayOutcome !== 'sent') return null;
  switch (log.partnerOutcome) {
    case 'accepted':
      return evidence?.kind === 'hl7_ack' ? `HL7 ACK accepted${evidence.ackCode ? ` (${evidence.ackCode})` : ''}` : 'Accepted by partner';
    case 'rejected':
      if (evidence?.kind === 'hl7_ack') return `HL7 ACK rejected${evidence.ackCode ? ` (${evidence.ackCode})` : ''}`;
      return evidence?.httpStatus ? `Rejected by partner (HTTP ${evidence.httpStatus})` : 'Rejected by partner';
    case 'no_answer':
      return 'No answer from partner';
    case 'unknown':
      return 'Outcome unknown: check partner status';
    default:
      return null;
  }
};

export const recipientLabel = (log: OutcomeFields): string | null =>
  log.recipientOutcome === 'confirmed'
    ? 'Recipient confirmed'
    : log.recipientOutcome === 'not_confirmed'
      ? 'Recipient not confirmed'
      : log.recipientOutcome === 'unavailable'
        ? 'Recipient status unavailable'
        : null;
