import type { EventAuditRecord } from '../../mocks/types';

/** Words for what the event audit records about an event. The stored codes stay in filters, URLs and exports. */

const sentence = (value: string) => {
  const words = value.replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const STATUS: Record<string, string> = {
  RECEIVED: 'Received',
  PROCESSING: 'Processing',
  DELIVERED: 'Delivered',
  SKIPPED: 'Skipped',
  DUPLICATE_SKIPPED: 'Skipped',
  FAILED: 'Failed',
  STUCK: 'Stuck',
};

export const eventStatusLabel = (status?: string | null): string => (status ? STATUS[status] ?? sentence(status) : '—');

export const SKIP_REASONS: Record<string, string> = {
  NO_WEBHOOK: 'No active integration listens for this event',
  DUPLICATE: 'The same event was already received',
  INTEGRATION_SKIPPED: 'Every matching integration chose not to send it',
  WORKER_ERROR: 'It failed while being processed',
  FILTER_MISMATCH: 'It did not match the filter of any integration',
  CIRCUIT_BREAKER: 'The integration was paused after repeated failures',
  TRANSFORMATION_ERROR: 'The message could not be prepared',
  INVALID_PAYLOAD: 'The data in the event could not be read',
  NO_ENTITY_CONTEXT: 'The event does not say which organization it is for',
  PAYLOAD_TOO_LARGE: 'The event is too large',
  SOURCE_FILTERED: 'The event source is set to leave it out',
  ACK_FAILURE: 'The event source did not confirm it',
  TEST_EVENT: 'It was a test event',
  IMPORTED_RECORD_ONLY: 'It was imported for the record only',
};

/** Why an event was not delivered; the recorded text when there is no known category, null when there is nothing to say. */
export function skipReasonText(event: Pick<EventAuditRecord, 'skipCategory' | 'skipReason' | 'errorMessage'>): string | null {
  if (event.skipCategory) return SKIP_REASONS[event.skipCategory] ?? sentence(event.skipCategory);
  return event.skipReason || event.errorMessage || null;
}

/** Where the event went: "Sent to 2 of 3 integrations, 1 failed". */
export function deliverySummary(event: Pick<EventAuditRecord, 'deliveryStatus' | 'status'>): string {
  const { integrationsMatched, deliveredCount = 0, failedCount = 0 } = event.deliveryStatus || {};
  if (event.status === 'RECEIVED' || event.status === 'PROCESSING') return 'Not finished yet';
  if (integrationsMatched === undefined || integrationsMatched === null) return '—';
  if (integrationsMatched === 0) return deliveredCount > 0 ? `${deliveredCount} delivered` : 'No integration matched';
  const integrations = integrationsMatched === 1 ? 'integration' : 'integrations';
  if (deliveredCount === 0 && failedCount === 0) return `Matched ${integrationsMatched} ${integrations}, nothing sent right away`;
  const parts = [deliveredCount > 0 && `${deliveredCount} delivered`, failedCount > 0 && `${failedCount} failed`].filter(Boolean);
  return `Matched ${integrationsMatched} ${integrations}: ${parts.join(', ')}`;
}
