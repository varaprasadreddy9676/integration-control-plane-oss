'use strict';

// Issue #21: dashboard trends compare equal windows, in the right units, and only with real data.

const { previousWindow, assessPrevious, volumeChange, rateChange, buildComparison } = require('../../src/utils/period-comparison');

const d = (iso) => new Date(iso);

describe('previousWindow', () => {
  it('is the same length and ends just before the current one starts', () => {
    const start = d('2026-12-08T00:00:00Z');
    const end = d('2026-12-15T00:00:00Z');
    const previous = previousWindow(start, end);
    expect(previous.start.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(previous.end.getTime()).toBe(start.getTime() - 1);
    expect(start - previous.start).toBe(end - start);
  });
});

describe('zero baseline', () => {
  it('has no percentage change instead of +100%', () => {
    expect(volumeChange(50, 0)).toBeNull();
    expect(volumeChange(0, 0)).toBeNull();
  });
  it('is not available as a comparison', () => {
    expect(assessPrevious({ previousTotal: 0, earliestAt: d('2026-01-01'), previousStart: d('2026-12-01') })).toEqual({ available: false, reason: 'no_data' });
    const comparison = buildComparison({
      current: { total: 50, successful: 50, failed: 0, skipped: 0 },
      previous: { total: 0, successful: 0, failed: 0, skipped: 0 },
      window: previousWindow(d('2026-12-08'), d('2026-12-15')),
      assessment: { available: false, reason: 'no_data' },
    });
    expect(comparison).toMatchObject({ available: false, reason: 'no_data', previous: null, changes: {} });
  });
});

describe('partial previous window', () => {
  it('is incomplete when the organisation\'s history starts inside it', () => {
    expect(assessPrevious({ previousTotal: 12, earliestAt: d('2026-12-04'), previousStart: d('2026-12-01') })).toEqual({ available: false, reason: 'incomplete' });
  });
  it('is incomplete when the history start is unknown', () => {
    expect(assessPrevious({ previousTotal: 12, earliestAt: null, previousStart: d('2026-12-01') }).reason).toBe('incomplete');
  });
  it('is complete when history reaches back to its start', () => {
    expect(assessPrevious({ previousTotal: 12, earliestAt: d('2026-11-20'), previousStart: d('2026-12-01') })).toEqual({ available: true, reason: null });
    expect(assessPrevious({ previousTotal: 12, earliestAt: d('2026-12-01'), previousStart: d('2026-12-01') }).available).toBe(true);
  });
});

describe('volumes in percent, rates in percentage points', () => {
  it('a volume changes in percent of the previous value', () => {
    expect(volumeChange(150, 100)).toBe(50);
    expect(volumeChange(50, 100)).toBe(-50);
    expect(volumeChange(100, 100)).toBe(0);
  });

  it('a rate changes in points: 97.2% from 96.0% is +1.2 points, not +1.25%', () => {
    expect(rateChange(97.2, 96)).toBe(1.2);
    expect(rateChange(90, 95)).toBe(-5);
  });

  it('the comparison carries each kind', () => {
    const comparison = buildComparison({
      current: { total: 200, successful: 194, failed: 4, skipped: 2 },
      previous: { total: 100, successful: 96, failed: 3, skipped: 1 },
      window: previousWindow(d('2026-12-08'), d('2026-12-15')),
      assessment: { available: true, reason: null },
    });
    expect(comparison.available).toBe(true);
    expect(comparison.changes.total).toEqual({ kind: 'percent', value: 100 });
    expect(comparison.changes.failed).toEqual({ kind: 'percent', value: 33.3 });
    expect(comparison.changes.successRate).toEqual({ kind: 'points', value: 1 });
    expect(comparison.previous).toMatchObject({ total: 100, successRate: 96 });
  });

  it('a previous count of zero for one measure has no percentage for it, but the rest stand', () => {
    const comparison = buildComparison({
      current: { total: 200, successful: 190, failed: 5, skipped: 5 },
      previous: { total: 100, successful: 100, failed: 0, skipped: 0 },
      window: previousWindow(d('2026-12-08'), d('2026-12-15')),
      assessment: { available: true, reason: null },
    });
    expect(comparison.changes.failed.value).toBeNull();
    expect(comparison.changes.total.value).toBe(100);
  });
});
