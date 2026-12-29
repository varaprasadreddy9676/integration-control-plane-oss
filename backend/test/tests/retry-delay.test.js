'use strict';

const { normalizeRetryDelay, retryDelaySeconds } = require('../../src/utils/retry-config');

describe('wait between tries', () => {
  it('uses the integration\'s own wait for every try', () => {
    expect([1, 2, 3].map((n) => retryDelaySeconds(n, { retryDelaySeconds: 40 }))).toEqual([40, 40, 40]);
  });

  it('keeps the automatic waits when none is set', () => {
    expect([1, 2, 3, 10].map((n) => retryDelaySeconds(n, {}))).toEqual([10, 20, 40, 240]);
    expect(retryDelaySeconds(1, undefined)).toBe(10);
  });

  it('accepts whole seconds up to an hour', () => {
    expect([40, '40', 0, -1, 1.5, null, 99999].map(normalizeRetryDelay)).toEqual([40, 40, null, null, null, null, 3600]);
  });
});
