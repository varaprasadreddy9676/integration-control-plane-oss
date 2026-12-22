/**
 * Words for an integration that is holding new sends (issue #33). Held events are kept up to a limit
 * and for a limited time, so nothing here says "nothing is lost" for anything outside both.
 */

export interface HeldSummary {
  waiting: number;
  cap: number;
  ttlHours: number;
  nearCap: boolean;
  full: boolean;
}

export const holdingLabel = (waiting: number | undefined): string =>
  `Holding new sends · ${waiting ?? 0} waiting`;

const ttlWords = (hours: number): string => (hours % 24 === 0 ? `${hours / 24} ${hours === 24 ? 'day' : 'days'}` : `${hours} hours`);

/** What is kept, and for how long. Only true of events within the limit and the time. */
export const keepsLine = (held: Pick<HeldSummary, 'cap' | 'ttlHours'>): string =>
  `Up to ${held.cap.toLocaleString('en-US')} events are kept for ${ttlWords(held.ttlHours)}. Events beyond that are not stored.`;

/** The warning near or at the limit; empty when there is room. */
export const capWarning = (held: HeldSummary): string => {
  if (held.full) return `Full: ${held.waiting.toLocaleString('en-US')} of ${held.cap.toLocaleString('en-US')} held. New events are not being stored.`;
  if (held.nearCap) return `Nearly full: ${held.waiting.toLocaleString('en-US')} of ${held.cap.toLocaleString('en-US')} held.`;
  return '';
};

export interface HeldPreview extends HeldSummary {
  byEventType: { eventType: string; count: number }[];
}

/** What cancelling would discard, said before it happens. */
export const cancelPreviewLine = (preview: HeldPreview): string => {
  const kinds = preview.byEventType.map((row) => `${row.count} ${row.eventType}`).join(', ');
  return `This discards ${preview.waiting} held ${preview.waiting === 1 ? 'event' : 'events'}${kinds ? ` (${kinds})` : ''}. They will not be sent. A record of the cancellation is kept.`;
};

export const ACTION_LABELS = {
  hold: 'Hold new sends',
  sendHeld: 'Send held now',
  cancelHeld: 'Cancel held',
  disable: 'Disable',
  enable: 'Enable',
} as const;

/** Disable stops the integration: new events are dropped, not held. */
export const DISABLE_WARNING = 'New events for this integration will be dropped, not held. This cannot be undone. Use Pause to hold new events instead.';
