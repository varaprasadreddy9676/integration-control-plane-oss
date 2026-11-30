'use strict';

const { mapIntegrationFromMongo } = require('../../src/data/helpers');
const { retryCountOrDefault } = require('../../src/utils/retry-config');

describe('retryCount zero', () => {
  it('preserves zero when normalizing integration configuration', () => {
    expect(mapIntegrationFromMongo({ _id: { toString: () => 'id' }, orgId: 1, targetUrl: 'https://example.test', retryCount: 0 }).retryCount).toBe(0);
  });

  it('uses zero as the runtime retry limit instead of falling back to three', () => {
    expect(retryCountOrDefault({ retryCount: 0 })).toBe(0);
    expect(retryCountOrDefault({})).toBe(3);
  });
});
