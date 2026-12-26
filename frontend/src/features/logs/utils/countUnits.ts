/**
 * Words for what a number counts and for what an export wrote (issue #20).
 * Messages are source events; destination deliveries are one send path for one event; attempts
 * are every try, so a retry adds one.
 */
import type { CountUnit } from '../../../services/api';

const UNIT_LABELS: Record<CountUnit, string> = {
  messages: 'Messages',
  destination_deliveries: 'Destination deliveries',
  attempts: 'Attempts',
};

export const unitLabel = (unit: CountUnit | undefined | null): string => (unit ? UNIT_LABELS[unit] : '');

/** The grouping a list is shown in, as the server names it. */
export const groupingUnit = (groupBy: 'message' | 'destination' | 'attempt'): CountUnit =>
  groupBy === 'message' ? 'messages' : groupBy === 'attempt' ? 'attempts' : 'destination_deliveries';

/**
 * What to say when an export finishes. A number appears only when the server reported how many
 * rows it wrote; otherwise the message says only that the file was downloaded.
 */
export const exportDoneMessage = (written: number | null | undefined, noun = 'rows'): string =>
  typeof written === 'number' && Number.isFinite(written) && written >= 0
    ? `Downloaded ${written.toLocaleString('en-US')} ${written === 1 ? noun.replace(/ies$/, 'y').replace(/s$/, '') : noun}`
    : 'Downloaded';
