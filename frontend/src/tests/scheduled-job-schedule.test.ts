import { afterEach, expect, it, vi } from 'vitest';
import { getNextExecutions, scheduleText } from '../features/scheduled-jobs/components/schedule';

afterEach(() => vi.useRealTimers());

it('describes daily, weekday and interval schedules', () => {
  expect(scheduleText({ type: 'CRON', expression: '0 7 * * *', timezone: 'America/Chicago' })).toBe(
    'Every day at 7:00 AM, America/Chicago'
  );
  expect(scheduleText({ type: 'CRON', expression: '5 15 * * 1-5' })).toBe('Every weekday at 3:05 PM, UTC');
  expect(scheduleText({ type: 'INTERVAL', intervalMs: 60000 })).toBe('Every minute');
  expect(scheduleText({ type: 'INTERVAL', intervalMs: 7200000 })).toBe('Every 2 hours');
});

it('skips the current minute and uses the scheduled time zone through daylight saving changes', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-07T13:00:25Z'));
  const [next] = getNextExecutions('0 7 * * *', 'America/Chicago', 1);
  expect(next.toISOString()).toBe('2026-03-08T12:00:00.000Z');
});
