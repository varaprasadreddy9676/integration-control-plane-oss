'use strict';

const { waitUntil, localToInstant, partsAt } = require('../../../src/stages/runners/wait-time');
const wait = require('../../../src/stages/runners/wait');

describe('wait runner timezone handling', () => {
  it('returns a durable due time and finishes when that slot is reached', async () => {
    const stage = { runner: { config: { afterSeconds: 120 } } };
    const first = await wait.run({ stage, scope: { run: {} } });
    expect(first.nextRunAt).toBeInstanceOf(Date);
    expect(first.value.done).toBe(false);
    const resumed = await wait.run({ stage, scope: { run: { waitUntilAt: new Date(Date.now() - 1) } } });
    expect(resumed.value.done).toBe(true);
  });

  it.each([
    ['Asia/Kolkata', { year: 2026, month: 1, day: 31, hour: 8, minute: 0 }, '2026-01-31T02:30:00.000Z'],
    ['Asia/Kathmandu', { year: 2026, month: 2, day: 28, hour: 8, minute: 0 }, '2026-02-28T02:15:00.000Z'],
    ['Australia/Lord_Howe', { year: 2026, month: 4, day: 5, hour: 8, minute: 0 }, '2026-04-04T21:30:00.000Z'],
    ['Pacific/Chatham', { year: 2026, month: 6, day: 1, hour: 8, minute: 0 }, '2026-05-31T19:15:00.000Z'],
  ])('resolves wall time in %s', (zone, local, expected) => {
    expect(localToInstant(local, zone).toISOString()).toBe(expected);
  });

  it('uses the earlier occurrence in New York fall-back and advances through spring-forward gaps', () => {
    expect(localToInstant({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, 'America/New_York').toISOString()).toBe('2026-11-01T05:30:00.000Z');
    const gap = localToInstant({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, 'America/New_York');
    expect(gap.toISOString()).toBe('2026-03-08T07:00:00.000Z');
    expect(partsAt(gap, 'America/New_York')).toMatchObject({ hour: 3, minute: 0 });
  });

  it('handles midnight-spanning windows, month end, leap day, past times and the 365-day cap', () => {
    const now = new Date('2024-02-29T12:00:00Z');
    expect(waitUntil({ now, window: { start: '22:00', end: '07:00', timezone: 'UTC', onOutside: 'delay' } }).toISOString()).toBe('2024-02-29T22:00:00.000Z');
    expect(waitUntil({ now: new Date('2024-03-01T02:00:00Z'), window: { start: '22:00', end: '07:00', timezone: 'UTC', onOutside: 'delay' } }).toISOString()).toBe('2024-03-01T02:00:00.000Z');
    expect(waitUntil({ now, untilTime: '08:00', timezone: 'Asia/Kolkata' })).toEqual(new Date('2024-03-01T02:30:00.000Z'));
    expect(wait.validate({ afterSeconds: 366 * 24 * 3600 })).not.toEqual([]);
    expect(wait.validate({ afterSeconds: 365 * 24 * 3600 })).toEqual([]);
  });

  it('falls back from a missing or invalid patient timezone to the org timezone', () => {
    const result = waitUntil({ now: new Date('2026-01-01T00:00:00Z'), untilTime: { time: '08:00', timezone: 'patient' } }, { event: { patient: { timezone: 'Not/AZone' } } }, { timezone: 'Asia/Kolkata' });
    expect(result.toISOString()).toBe('2026-01-01T02:30:00.000Z');
  });
});
