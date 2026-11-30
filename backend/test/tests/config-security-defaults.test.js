'use strict';

describe('security defaults', () => {
  it('keeps unrestricted Node process jobs disabled unless explicitly opted in', () => {
    const oldValue = process.env.ALLOW_NODE_PROCESS_JOBS;
    delete process.env.ALLOW_NODE_PROCESS_JOBS;
    jest.resetModules();
    const config = require('../../src/config');
    expect(config.security.allowNodeProcessJobs).toBe(false);
    if (oldValue === undefined) delete process.env.ALLOW_NODE_PROCESS_JOBS;
    else process.env.ALLOW_NODE_PROCESS_JOBS = oldValue;
  });
});
