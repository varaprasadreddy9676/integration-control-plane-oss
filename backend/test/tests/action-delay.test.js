const { resolveActionDelay, normalizeActionDelay } = require('../../src/utils/action-delay');

describe('action delay', () => {
  test('integration setting wins, including 0', () => {
    expect(resolveActionDelay({ actionDelayMs: 0 }, 10000)).toBe(0);
    expect(resolveActionDelay({ actionDelayMs: 2500 }, 10000)).toBe(2500);
  });
  test('falls back to the org/default value, capped', () => {
    expect(resolveActionDelay({}, 10000)).toBe(10000);
    expect(resolveActionDelay({ actionDelayMs: null }, 500000)).toBe(60000);
    expect(resolveActionDelay(null, undefined)).toBe(0);
  });
  test('normalize rejects junk and clamps', () => {
    expect(normalizeActionDelay('')).toBeNull();
    expect(normalizeActionDelay(-5)).toBeNull();
    expect(normalizeActionDelay('abc')).toBeNull();
    expect(normalizeActionDelay(999999)).toBe(60000);
    expect(normalizeActionDelay('1500')).toBe(1500);
  });
});
