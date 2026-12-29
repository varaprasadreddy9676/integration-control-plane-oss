'use strict';

const { trendWindow, fillTrend } = require('../../src/data/event-audit');

const HOUR = 3600_000;
const now = Date.parse('2026-12-29T10:00:00Z');

describe('event audit trend', () => {
  it('covers the chosen hours in 24 equal steps', () => {
    const window = trendWindow(undefined, 24, now);
    expect(window.from.toISOString()).toBe('2026-12-28T10:00:00.000Z');
    expect(window.stepMs).toBe(HOUR);
  });

  it('stops at now when the chosen range runs past it', () => {
    const window = trendWindow({ $gte: new Date(now - 12 * HOUR), $lte: new Date(now + 12 * HOUR) }, 24, now);
    expect(window.to.getTime()).toBe(now);
    expect(window.stepMs).toBe(HOUR / 2);
  });

  it('shows zero where nothing arrived, and keeps the last instant in the last step', () => {
    const trend = fillTrend([{ _id: 0, total: 3, delivered: 2, failed: 1 }, { _id: 24, total: 1 }], trendWindow(undefined, 24, now));
    expect(trend).toHaveLength(24);
    expect(trend[0]).toMatchObject({ total: 3, delivered: 2, failed: 1, skipped: 0 });
    expect(trend[1].total).toBe(0);
    expect(trend[23].total).toBe(1);
  });
});
