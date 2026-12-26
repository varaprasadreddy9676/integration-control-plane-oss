import dayjs, { type Dayjs } from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';

dayjs.extend(relativeTime);
dayjs.extend(utc);
dayjs.extend(timezone);

export type DateValue = string | number | Date | Dayjs | null | undefined;

const show = (value: DateValue, pattern: string) => {
  const date = value ? dayjs(value) : null;
  return date?.isValid() ? date.format(pattern) : '—';
};

export const formatDateTime = (value: DateValue) => show(value, 'MMM D, YYYY HH:mm');
export const formatDateTimeWithSeconds = (value: DateValue) => show(value, 'MMM D, YYYY HH:mm:ss');
export const formatDate = (value: DateValue) => show(value, 'MMM D, YYYY');
/** A clock time, where the day is already shown beside it. */
export const formatTime = (value: DateValue) => show(value, 'HH:mm:ss');
/** Chart axis labels, where the year is clear from the range. */
export const formatShortDate = (value: DateValue) => show(value, 'MMM D');
/** The wall-clock time in a named time zone. Throws on an unknown zone, like Intl does. */
export const formatDateTimeInZone = (value: DateValue, zone: string) => formatDateTime(dayjs(value).tz(zone));
/** "3 hours ago" or "in 2 days". Show the exact time beside it or in a tooltip (see RelativeTime). */
export const formatRelative = (value: DateValue) => {
  const date = value ? dayjs(value) : null;
  return date?.isValid() ? date.fromNow() : '—';
};
export const formatNumber = (value: number) => value != null ? value.toLocaleString() : '—';

export const formatDuration = (ms?: number): string => {
  if (!ms) return '—';

  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3600000) return `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`;

  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  return `${hours}h ${minutes}m`;
};
