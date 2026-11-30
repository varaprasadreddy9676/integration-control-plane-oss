'use strict';

const { withProcessingHeartbeat } = require('../../src/processor/scheduler-worker');

describe('scheduled delivery heartbeat', () => {
  afterEach(() => jest.useRealTimers());

  it('refreshes a live PROCESSING row every 30 seconds and stops when the send ends', async () => {
    jest.useFakeTimers();
    const heartbeat = jest.fn(async () => true);
    let finish;
    const sending = new Promise((resolve) => { finish = resolve; });
    const live = withProcessingHeartbeat('scheduled-1', () => sending, { heartbeat, leaseToken: 'lease-1' });
    await jest.advanceTimersByTimeAsync(30000);
    expect(heartbeat).toHaveBeenCalledTimes(1);
    expect(heartbeat).toHaveBeenCalledWith('scheduled-1', 'lease-1');
    finish('done');
    await expect(live).resolves.toBe('done');
    await jest.advanceTimersByTimeAsync(60000);
    expect(heartbeat).toHaveBeenCalledTimes(1);
  });
});
