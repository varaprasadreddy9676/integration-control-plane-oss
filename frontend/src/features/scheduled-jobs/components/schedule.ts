import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { formatDateTime } from '../../../utils/format';
dayjs.extend(utc);
dayjs.extend(timezone);

export const DAYS = [
  { id: '0', short: 'Sun', long: 'Sunday' },
  { id: '1', short: 'Mon', long: 'Monday' },
  { id: '2', short: 'Tue', long: 'Tuesday' },
  { id: '3', short: 'Wed', long: 'Wednesday' },
  { id: '4', short: 'Thu', long: 'Thursday' },
  { id: '5', short: 'Fri', long: 'Friday' },
  { id: '6', short: 'Sat', long: 'Saturday' },
];

export const cronToEnglish = (expression: string): string => {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return 'Custom schedule';

  const [min, hour, dom, month, dow] = parts;

  const custom = 'Custom schedule';
  if (month !== '*' || (dom !== '*' && dow !== '*')) return custom;
  const number = /^\d+$/;
  let cadence = 'Every day';
  if (dow === '1-5') cadence = 'Every weekday';
  else if (dow !== '*') {
    if (!/^(?:[0-7](?:,[0-7])*|[0-7]-[0-7])$/.test(dow)) return custom;
    const names = dow.split(/[,-]/).map((day) => DAYS[Number(day) % 7].long);
    cadence = `Every ${names.join(dow.includes('-') ? ' through ' : ', ')}`;
  } else if (dom !== '*') {
    if (!number.test(dom)) return custom;
    cadence = `On day ${dom} of every month`;
  }
  if (number.test(min) && number.test(hour)) {
    const clock = `${Number(hour) % 12 || 12}:${min.padStart(2, '0')} ${Number(hour) < 12 ? 'AM' : 'PM'}`;
    return `${cadence} at ${clock}`;
  }
  if (cadence !== 'Every day') return custom;
  if (hour === '*') {
    if (min === '*') return 'Every minute';
    if (min === '0') return 'Every hour';
    if (number.test(min)) return `Every hour at :${min.padStart(2, '0')}`;
    if (/^\*\/\d+$/.test(min)) return `Every ${min.slice(2)} minutes`;
  }
  if (min === '0' && /^\*\/\d+$/.test(hour)) return `Every ${hour.slice(2)} hours`;
  return custom;
};

// Calculate next 5 execution times based on cron expression
// Supports plain values, '*', and simple '*/N' step syntax for minute/hour fields.
const matchesCronField = (field: string, value: number): boolean => {
  if (field === '*') return true;
  if (field.startsWith('*/')) {
    const step = parseInt(field.slice(2), 10);
    return step > 0 && value % step === 0;
  }
  return parseInt(field, 10) === value;
};

export const getNextExecutions = (cronExpression: string, tz: string, count = 5): dayjs.Dayjs[] => {
  const executions: dayjs.Dayjs[] = [];
  const parts = cronExpression.trim().split(/\s+/);
  if (parts.length !== 5) return executions;

  const [min, hour, dom, month, dow] = parts;

  if (
    ![min, hour].every((field) => /^(?:\d+|\*(?:\/\d+)?)$/.test(field)) ||
    ![dom, month].every((field) => /^(?:\d+|\*)$/.test(field)) ||
    !/^(?:\*|[0-6](?:,[0-6])*|[0-6]-[0-6])$/.test(dow)
  )
    return [];

  // Search wall-clock minutes, then resolve each match in its own UTC offset.
  // Adding minutes directly to a zoned Dayjs would retain today's offset across DST.
  const stamp = 'YYYY-MM-DD HH:mm';
  const start = dayjs.utc(dayjs().tz(tz).format(stamp));
  const maxMinutesAhead = 60 * 24 * 40;

  for (let i = 1; i <= maxMinutesAhead && executions.length < count; i++) {
    const checkTime = start.add(i, 'minute');

    const matchesMinute = matchesCronField(min, checkTime.minute());
    const matchesHour = matchesCronField(hour, checkTime.hour());
    const matchesDOM = dom === '*' || parseInt(dom, 10) === checkTime.date();
    const matchesMonth = month === '*' || parseInt(month, 10) === checkTime.month() + 1;
    const matchesDOW =
      dow === '*' ||
      dow.split(',').includes(String(checkTime.day())) ||
      (dow.includes('-') &&
        checkTime.day() >= parseInt(dow.split('-')[0], 10) &&
        checkTime.day() <= parseInt(dow.split('-')[1], 10));

    if (matchesMinute && matchesHour && matchesDOM && matchesMonth && matchesDOW) {
      const wallTime = checkTime.format(stamp);
      const candidate = dayjs.tz(wallTime, tz);
      if (candidate.format(stamp) === wallTime && candidate.isAfter(dayjs())) executions.push(candidate);
    }
  }

  return executions;
};

export const isTimeZone = (zone?: string): boolean => {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/** Every time zone the browser knows, with the one in use always among them. */
export const timeZoneOptions = (current?: string) => {
  const known: string[] =
    typeof (Intl as any).supportedValuesOf === 'function' ? (Intl as any).supportedValuesOf('timeZone') : ['Asia/Kolkata', 'Europe/London', 'America/New_York'];
  return [...new Set([...(current ? [current] : []), 'UTC', ...known])].map((zone) => ({ value: zone, label: zone.replace(/_/g, ' ') }));
};

export interface JobSchedule {
  type: string;
  expression?: string;
  timezone?: string;
  intervalMs?: number;
}

export function scheduleText(schedule?: JobSchedule) {
  if (schedule?.type === 'CRON' && schedule.expression)
    return `${cronToEnglish(schedule.expression)}, ${schedule.timezone || 'UTC'}`;
  if (!schedule?.intervalMs) return 'No schedule';
  const ms = schedule.intervalMs;
  const [size, unit] =
    ms % 3600000 === 0
      ? ([3600000, 'hour'] as const)
      : ms % 60000 === 0
        ? ([60000, 'minute'] as const)
        : ([1000, 'second'] as const);
  return ms === size ? `Every ${unit}` : `Every ${ms / size} ${unit}s`;
}

export function nextRun(job: { schedule?: JobSchedule; nextRunAt?: string }) {
  if (job.nextRunAt && Date.parse(job.nextRunAt) > Date.now()) return formatDateTime(job.nextRunAt);
  if (job.schedule?.type !== 'CRON' || !job.schedule.expression) return;
  const zone = job.schedule.timezone || 'UTC';
  try {
    const next = getNextExecutions(job.schedule.expression, zone, 1)[0];
    if (next) return `${formatDateTime(next)}, ${zone}`;
  } catch {
    // Unknown time zones have no reliable preview.
  }
}
