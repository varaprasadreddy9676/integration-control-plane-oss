import { describe, it, expect } from 'vitest';
import { changeFor, comparisonLabel, comparisonNote, formatChange, type PeriodComparison } from '../features/dashboard/trend';

const real: PeriodComparison = {
  available: true,
  reason: null,
  changes: {
    total: { kind: 'percent', value: 12.5 },
    failed: { kind: 'percent', value: null }, // previous failures were zero: no percentage
    successRate: { kind: 'points', value: 1.2 },
    skipped: { kind: 'percent', value: -4 },
  },
};
const none = (reason: 'no_data' | 'incomplete'): PeriodComparison => ({ available: false, reason, changes: {} });

describe('wording a change', () => {
  it('volume in percent, rate in percentage points', () => {
    expect(formatChange(real.changes.total!)).toBe('+12.5%');
    expect(formatChange(real.changes.skipped!)).toBe('−4.0%');
    expect(formatChange(real.changes.successRate!)).toBe('+1.2 pts');
    expect(formatChange({ kind: 'points', value: -0.4 })).toBe('−0.4 pts');
    expect(formatChange({ kind: 'percent', value: 0 })).toBe('0.0%');
  });
});

describe('zero baseline, partial window, no data', () => {
  it('a measure whose previous value was zero has no change to show', () => {
    expect(changeFor(real, 'failed')).toBeUndefined();
  });
  it('a real comparison gives the change', () => {
    expect(changeFor(real, 'successRate')).toEqual({ kind: 'points', value: 1.2 });
  });
  it.each(['no_data', 'incomplete'] as const)('%s: no change on any tile', (reason) => {
    for (const key of ['total', 'successful', 'failed', 'skipped', 'successRate'] as const) {
      expect(changeFor(none(reason), key)).toBeUndefined();
    }
  });
  it('no comparison object at all (older server, or still loading): nothing shown, no note', () => {
    expect(changeFor(undefined, 'total')).toBeUndefined();
    expect(comparisonLabel(undefined)).toBe('');
    expect(comparisonNote(undefined)).toBe('');
  });
});

describe('the "vs previous period" label', () => {
  it('appears only with a real previous window', () => {
    expect(comparisonLabel(real)).toBe('vs previous period');
    expect(comparisonLabel(none('no_data'))).toBe('');
    expect(comparisonLabel(none('incomplete'))).toBe('');
  });
  it('is replaced by the plain note when there is no comparison', () => {
    expect(comparisonNote(none('no_data'))).toBe('No comparison: not enough history');
    expect(comparisonNote(none('incomplete'))).toBe('No comparison: not enough history');
    expect(comparisonNote(real)).toBe('');
  });
});
