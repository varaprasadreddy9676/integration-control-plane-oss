'use strict';

jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const { createThrottledCheck } = require('../../src/services/throttled-check');
const { createWorkerHealthWatcher, DOWN_ALERT_AFTER_MS } = require('../../src/services/worker-health');
const { startAlertChecks } = require('../../src/services/alert-checks');
const { createMemoryEpisodes } = require('./helpers/memory-episodes');

const flush = (ms = 0) => jest.advanceTimersByTimeAsync(ms);

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('throttled alert check', () => {
  it('runs one check at a time, at most every 15 seconds, and once more after the last change', async () => {
    let running = 0;
    let most = 0;
    const check = jest.fn(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 20_000));
      running -= 1;
    });
    const throttled = createThrottledCheck({ name: 't', check });
    for (let i = 0; i < 500; i += 1) { throttled.trigger(); await flush(10); }
    expect(check).toHaveBeenCalledTimes(1);
    await flush(15_100);
    expect(check).toHaveBeenCalledTimes(2); // the changes made while the first was running
    await flush(120_000);
    expect(check).toHaveBeenCalledTimes(2);
    expect(most).toBe(1);

    const fast = jest.fn(async () => null);
    const second = createThrottledCheck({ name: 't', check: fast });
    second.trigger();
    await flush();
    second.trigger();
    second.trigger();
    await flush(14_000);
    expect(fast).toHaveBeenCalledTimes(1);
    await flush(1_000);
    expect(fast).toHaveBeenCalledTimes(2);
  });

  it('checks again when something becomes due without a change, after an error, and never once stopped', async () => {
    const dueAt = Date.now() + 3_600_000;
    const check = jest.fn().mockResolvedValueOnce(dueAt).mockRejectedValueOnce(new Error('mongo down')).mockResolvedValue(null);
    const throttled = createThrottledCheck({ name: 't', check });
    throttled.trigger();
    await flush(3_599_000);
    expect(check).toHaveBeenCalledTimes(1);
    await flush(1_000);
    expect(check).toHaveBeenCalledTimes(2);
    await flush(60_000);
    expect(check).toHaveBeenCalledTimes(3);
    await throttled.stop();
    throttled.trigger();
    await flush(60_000);
    expect(check).toHaveBeenCalledTimes(3);
  });
});

describe('worker health', () => {
  function setup({ status = 'healthy', episodes = createMemoryEpisodes(), isPaused } = {}) {
    const worker = { displayName: 'Delivery Worker', status, lastErrorMessage: null };
    const raise = jest.fn();
    const watcher = createWorkerHealthWatcher({
      getStatus: () => ({ deliveryWorker: worker }), episodes, resolveOrg: async () => 7, raise, log: jest.fn(), isPaused,
    });
    return { worker, raise, watcher, episodes, types: () => raise.mock.calls.map(([, alert]) => alert.type) };
  }

  it.each(['stopped', 'stale'])('alerts once when a worker is %s for five minutes, and once when it works again', async (status) => {
    const t = setup();
    t.watcher.start();
    await flush();
    t.worker.status = status;
    await flush(DOWN_ALERT_AFTER_MS - 1_000);
    expect(t.raise).not.toHaveBeenCalled();
    await flush(20 * 60_000);
    expect(t.types()).toEqual(['WORKER_DOWN']);
    expect(t.raise.mock.calls[0][0]).toBe(7);
    t.worker.status = 'healthy';
    await flush(10 * 60_000);
    expect(t.types()).toEqual(['WORKER_DOWN', 'WORKER_RECOVERED']);
    t.watcher.stop();
  });

  it.each(['paused', 'disabled', 'starting'])('never alerts for a worker that is %s', async (status) => {
    const t = setup({ status });
    t.watcher.start();
    await flush(60 * 60_000);
    expect(t.raise).not.toHaveBeenCalled();
    t.watcher.stop();
  });

  it('never alerts while sending is paused or the process shuts down', async () => {
    const t = setup({ status: 'stopped', isPaused: () => true });
    t.watcher.start();
    await flush(60 * 60_000);
    expect(t.raise).not.toHaveBeenCalled();
    t.watcher.stop();
  });

  it('reports the recovery of a worker that went down before a restart', async () => {
    const episodes = createMemoryEpisodes();
    await episodes.openEpisode('worker-down', 'deliveryWorker');
    const t = setup({ episodes });
    t.watcher.start();
    await flush(60_000);
    expect(t.types()).toEqual(['WORKER_RECOVERED']);
    t.watcher.stop();
  });
});

describe('alert checks have their own triggers', () => {
  it('runs on changes to failures, the dead-letter queue and events, without the realtime publisher', async () => {
    const wakeups = [];
    const createWakeup = (options) => {
      const wakeup = { ...options, start: jest.fn(), stop: jest.fn(async () => {}) };
      wakeups.push(wakeup);
      return wakeup;
    };
    const data = { listFailingOrAlertedIntegrations: jest.fn(async () => []), latestAlertType: jest.fn(async () => null) };
    const countBacklogByOrg = jest.fn(async () => new Map());
    const stop = startAlertChecks({
      data, countBacklogByOrg, episodes: createMemoryEpisodes(), getDb: async () => { throw new Error('unused'); },
      raise: jest.fn(), sendAlertEmail: jest.fn(), resolveOrg: async () => 1, getWorkers: () => ({}), isPaused: () => false, log: jest.fn(), createWakeup,
    });
    await flush();
    expect(wakeups.map((wakeup) => wakeup.collection)).toEqual(['integration_configs', 'failed_deliveries', 'event_audit']);
    for (const wakeup of wakeups) expect(wakeup.start).toHaveBeenCalled();
    await flush(20_000);
    await wakeups[0].onChange({});
    await wakeups[1].onChange({});
    await flush();
    expect(data.listFailingOrAlertedIntegrations).toHaveBeenCalledTimes(2);
    expect(countBacklogByOrg).toHaveBeenCalledTimes(2);
    await stop();
    for (const wakeup of wakeups) expect(wakeup.stop).toHaveBeenCalled();
  });
});
