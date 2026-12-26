import dayjs from 'dayjs';
import type { SavedView, ViewRange } from '../../../services/saved-views';
import { formatDate } from '../../../utils/format';

/**
 * Saved views for the delivery logs list (issue #38). A view stores the same filters the list
 * already has, so opening one sets the same filters and the list shows the same rows and count.
 * Free-text search and client addresses are never saved.
 */

export interface LogsFilterState {
  status?: string;
  integrationId?: string;
  provider?: string;
  eventType?: string;
  flow?: string;
  errorCategory?: string;
  hour?: string;
  dayOfWeek?: string;
}

const FILTER_KEYS: (keyof LogsFilterState)[] = ['status', 'integrationId', 'provider', 'eventType', 'flow', 'errorCategory', 'hour', 'dayOfWeek'];

export const PRESET_LABELS: Record<'today' | 'yesterday' | 'last_7d' | 'last_30d', string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  last_7d: 'Last 7 days',
  last_30d: 'Last 30 days',
};

/** The filters worth saving: only the ones that are set. */
export const filtersToSave = (state: LogsFilterState): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const key of FILTER_KEYS) {
    const value = state[key];
    if (typeof value === 'string' && value) out[key] = value;
  }
  return out;
};

export const filtersFromView = (view: Pick<SavedView, 'filters'>): LogsFilterState => {
  const out: LogsFilterState = {};
  for (const key of FILTER_KEYS) {
    const value = view.filters[key];
    if (value !== undefined && value !== '') out[key] = String(value);
  }
  return out;
};

/** The list's own date range (ISO start and end of whole days) for a saved range, as of `now`. null means all time. */
export const resolveViewRange = (range: ViewRange, now: Date = new Date()): [string, string] | null => {
  if (range.kind === 'all') return null;
  if (range.kind === 'absolute') return [dayjs(range.start).startOf('day').toISOString(), dayjs(range.end).endOf('day').toISOString()];
  const today = dayjs(now);
  const end = today.endOf('day').toISOString();
  if (range.preset === 'today') return [today.startOf('day').toISOString(), end];
  if (range.preset === 'yesterday') {
    const yesterday = today.subtract(1, 'day');
    return [yesterday.startOf('day').toISOString(), yesterday.endOf('day').toISOString()];
  }
  const days = range.preset === 'last_7d' ? 7 : 30;
  return [today.subtract(days - 1, 'day').startOf('day').toISOString(), end];
};

/** The range as it is shown next to the view: relative views say what they resolved to. */
export const rangeSummary = (range: ViewRange, now: Date = new Date()): string => {
  const resolved = resolveViewRange(range, now);
  if (!resolved) return 'All time';
  const start = formatDate(resolved[0]);
  const end = formatDate(resolved[1]);
  const span = start === end ? start : `${start} to ${end}`;
  return range.kind === 'relative' ? `${PRESET_LABELS[range.preset]} (${span})` : span;
};

/** The relative preset that matches the list's current range, if any, so saving keeps "last 7 days" relative. */
export const rangeToSave = (current: [string, string] | null, now: Date = new Date()): ViewRange => {
  if (!current) return { kind: 'all' };
  for (const preset of ['today', 'yesterday', 'last_7d', 'last_30d'] as const) {
    const candidate = resolveViewRange({ kind: 'relative', preset }, now);
    if (candidate && candidate[0] === current[0] && candidate[1] === current[1]) return { kind: 'relative', preset };
  }
  return { kind: 'absolute', start: current[0], end: current[1] };
};
