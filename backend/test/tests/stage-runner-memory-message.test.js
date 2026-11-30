'use strict';

const { probeIsolation } = require('../../src/stages/runtime/probe');

describe('stage runner memory probe message', () => {
  it('tells the operator to raise STAGE_MEMORY_MB when the memory probe cannot complete', async () => {
    const pool = { run: jest.fn()
      .mockResolvedValueOnce({ outcome: 'ok', value: { network: 'blocked', uid: 61000, protectedFile: 'unreadable' } })
      .mockResolvedValueOnce({ outcome: 'error', error: 'runner exited before probe completed' }) };
    const result = await probeIsolation(pool, { protectedFile: '/secret', memoryMb: 48, parentUid: 0 });
    expect(result.ok).toBe(false);
    expect(result.problems.join(' ')).toMatch(/raise STAGE_MEMORY_MB/);
  });
});
