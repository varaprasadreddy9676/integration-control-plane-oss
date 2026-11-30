'use strict';

const { buildLogKey } = require('../../src/data/logs');

describe('multi-action log keys', () => {
  it('distinguishes action rows sharing one trace', () => {
    expect(buildLogKey({ integrationConfigId: 'integration-1', traceId: 'trace-1', actionIndex: 0 })).not.toBe(buildLogKey({ integrationConfigId: 'integration-1', traceId: 'trace-1', actionIndex: 1 }));
  });
});
