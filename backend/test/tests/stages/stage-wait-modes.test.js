'use strict';

const { waitUntil, partsAt } = require('../../../src/stages/runners/wait-time');
const wait = require('../../../src/stages/runners/wait');

describe('wait modes', () => {
  it('resolves an ISO timestamp, duration, and a window rule from data', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(waitUntil({ now, dynamicFromData: { path: 'event.at' } }, { event: { at: '2026-01-01T02:00:00Z' } }).toISOString()).toBe('2026-01-01T02:00:00.000Z');
    expect(waitUntil({ now, dynamicFromData: { path: 'event.delay' } }, { event: { delay: '24h' } }).toISOString()).toBe('2026-01-02T00:00:00.000Z');
    expect(waitUntil({ now, dynamicFromData: { path: 'event.window' } }, { event: { window: { start: '03:00', end: '04:00', timezone: 'UTC', onOutside: 'delay' } } }).toISOString()).toBe('2026-01-01T03:00:00.000Z');
  });

  it('supports signed offsets and weekly local windows including DST', () => {
    const now = new Date('2026-03-08T05:00:00Z');
    expect(waitUntil({ now, relativeToTimestamp: { path: 'event.appointmentAt', offsetSeconds: -86400 } }, { event: { appointmentAt: '2026-03-09T05:00:00Z' } }).toISOString()).toBe('2026-03-08T05:00:00.000Z');
    const scheduled = waitUntil({ now, window: { start: '09:00', end: '10:00', timezone: 'America/New_York', days: ['mon'], onOutside: 'delay' } });
    const local = partsAt(scheduled, 'America/New_York');
    expect(local).toMatchObject({ year: 2026, month: 3, day: 9, hour: 9 });
  });

  it('waits until tomorrow when today\'s untilTime has passed', () => {
    const now = new Date('2026-01-01T14:00:00Z');
    expect(waitUntil({ now, untilTime: '09:00', timezone: 'UTC' }).toISOString()).toBe('2026-01-02T09:00:00.000Z');
  });

  it('uses the start weekday for the after-midnight part of overnight windows', () => {
    const now = new Date('2026-01-06T01:00:00Z'); // Tuesday
    expect(waitUntil({ now, window: { start: '22:00', end: '06:00', timezone: 'UTC', days: ['mon'] } }).toISOString()).toBe(now.toISOString());
  });

  it('skips or fails invalid dynamic values and enforces the 365-day limit', async () => {
    const stage = (config) => ({ id: 'w', runner: { config } });
    const skipped = await wait.run({ stage: stage({ dynamicFromData: { path: 'event.missing' }, onInvalid: 'skip' }), scope: { event: {} } });
    expect(skipped.outcome).toBe('skipped');
    expect(skipped.logs[0].message).toContain('Wait skipped');
    const failed = await wait.run({ stage: stage({ afterSeconds: 366 * 86400 }), scope: { event: {} } });
    expect(failed.errorCode).toBe('INVALID_WAIT_TIME');
    expect(failed.error).toContain('365 day maximum');
  });
});
