'use strict';

const { checkSources } = require('../../src/services/post-restart-gate');

const run = (connectionStatus) =>
  checkSources({ getStatus: async () => ({ adapters: [{ orgId: 2, connectionStatus }] }) }, async () => [{ orgId: 2 }]);

describe('health check of event sources', () => {
  it('passes an HTTP push source, which has no connection to check', async () => {
    expect((await run('not_applicable')).ok).toBe(true);
  });

  it('still fails a source that lost its connection', async () => {
    expect(await run('error')).toMatchObject({ ok: false, detail: 'org 2: error' });
    expect((await run('degraded')).ok).toBe(false);
  });
});
