'use strict';

const { executeSchedulingScript } = require('../../src/services/scheduler');
const { getGlobalUtilities } = require('../../src/services/script-utilities');

describe('scheduling date helpers and IANA timezones', () => {
  it('subtracts fractional hours and minutes using exact elapsed milliseconds', async () => {
    const result = await executeSchedulingScript(
      "return toTimestamp(subtractMinutes(subtractHours(parseDate('2026-12-01T07:52:46.773Z'), 1.5), 0.25));",
      {},
      {}
    );
    expect(result).toBe(Date.parse('2026-12-01T06:22:31.773Z'));
  });

  it.each([
    ['Asia/Kolkata', '2026-01-15', '10:30:00', '2026-01-15T05:00:00.000Z'],
    ['America/New_York', '2026-03-08', '03:30:00', '2026-03-08T07:30:00.000Z'],
    ['America/New_York', '2026-11-01', '01:30:00', '2026-11-01T05:30:00.000Z'],
    ['Australia/Lord_Howe', '2026-10-04', '03:00:00', '2026-10-03T16:00:00.000Z'],
    ['Pacific/Chatham', '2026-09-27', '04:00:00', '2026-09-26T14:15:00.000Z'],
    ['Asia/Kathmandu', '2026-01-15', '10:30:00', '2026-01-15T04:45:00.000Z'],
  ])('resolves %s wall time across timezone rules', async (timezone, date, time, expectedIso) => {
    const result = getGlobalUtilities().datetime(date, time, timezone);
    expect(result).toBe(Date.parse(expectedIso) / 1000);
  });

  it('keeps the documented explicit-offset datetime signature', async () => {
    const result = getGlobalUtilities().datetime('2024-01-15', '10:30:00', '+00:00');
    expect(result).toBe(Date.parse('2024-01-15T10:30:00Z') / 1000);
  });

  it('keeps IST as the documented default when no timezone is supplied', () => {
    const result = getGlobalUtilities().datetime('2024-01-15', '10:30:00');
    expect(result).toBe(Date.parse('2024-01-15T05:00:00Z') / 1000);
  });

  it('uses the integration timezone as datetime() default in scheduling scripts', async () => {
    const result = await executeSchedulingScript("return datetime('2026-12-15', '10:30:00') * 1000;", {}, { timezone: 'America/New_York' });
    expect(result).toBe(Date.parse('2026-12-15T15:30:00Z'));
  });
});
