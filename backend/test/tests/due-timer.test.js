'use strict';

const { createDueTimer, MAX_TIMEOUT_MS } = require('../../src/services/due-timer');
const heartbeat = require('../../src/worker-heartbeat');

describe('due-time timer (wakes a queue exactly when work comes due, never on a cadence)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('fires once at the earliest due time and stays quiet until re-armed', async () => {
    const onDue = jest.fn();
    const timer = createDueTimer({ name: 't', nextDueAt: async () => Date.now() + 5_000, onDue });
    await timer.arm();
    jest.advanceTimersByTime(4_999);
    expect(onDue).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(onDue).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(600_000);
    expect(onDue).toHaveBeenCalledTimes(1);
  });

  it('arms nothing when no work is waiting, and re-arming replaces an earlier timer', async () => {
    const onDue = jest.fn();
    let due = null;
    const timer = createDueTimer({ name: 't', nextDueAt: async () => due, onDue });
    await timer.arm();
    expect(timer.armed).toBe(false);
    due = Date.now() + 10_000;
    await timer.arm();
    due = Date.now() + 2_000;
    await timer.arm();
    jest.advanceTimersByTime(2_000);
    expect(onDue).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(20_000);
    expect(onDue).toHaveBeenCalledTimes(1);
  });

  it('fires immediately for work already due and clamps very distant times to the timer limit', async () => {
    const onDue = jest.fn();
    const past = createDueTimer({ name: 't', nextDueAt: async () => Date.now() - 1_000, onDue });
    await past.arm();
    jest.advanceTimersByTime(0);
    expect(onDue).toHaveBeenCalledTimes(1);
    const far = createDueTimer({ name: 't', nextDueAt: async () => Date.now() + 60 * 24 * 3600 * 1000, onDue: jest.fn() });
    const at = await far.arm();
    expect(at).toBeGreaterThan(Date.now() + MAX_TIMEOUT_MS);
    expect(far.armed).toBe(true);
    far.stop();
    expect(far.armed).toBe(false);
  });
});

describe('event-driven worker health', () => {
  it('is healthy while listening even when it has not run for a long time, and stale once the stream is lost', () => {
    heartbeat.setWorkerState('dueTimerTestWorker', { enabled: true, running: true, eventDriven: true, startedAt: new Date(Date.now() - 3_600_000), thresholdMs: 30_000 });
    heartbeat.setWorkerState('dueTimerTestWorker', { listening: true });
    const status = () => heartbeat.getWorkersStatus().dueTimerTestWorker.status;
    expect(status()).toBe('healthy');
    heartbeat.setWorkerState('dueTimerTestWorker', { listening: false });
    expect(status()).toBe('stale');
  });
});
