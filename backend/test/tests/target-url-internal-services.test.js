'use strict';

const { validateTargetUrl } = require('../../src/utils/url-check');

describe('integration target URL validation', () => {
  it.each(['mongodb:27017', 'clickhouse:8123', 'stage-runner:3000', 'redis:6379', 'localhost:80', 'api.internal:443'])('rejects internal service host %s without an organization allowlist', (host) => {
    expect(validateTargetUrl(`http://${host}/`).valid).toBe(false);
  });
  it('accepts a specifically allowlisted hostname', () => {
    expect(validateTargetUrl('http://mongodb:27017/', { allowHosts: ['mongodb'] }).valid).toBe(true);
  });
});
