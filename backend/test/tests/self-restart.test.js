'use strict';

// A service that hangs without crashing is not restarted by Docker. These cover the two
// ways it restarts itself, and, as important, the cases where it must not.
const path = require('path');
const { spawnSync } = require('child_process');

jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const { beginRun, findStuck, startSelfRestart } = require('../../src/services/self-restart');

const MIN = 60000;
const NOW = Date.parse('2026-12-27T12:00:00Z');
const polling = (orgId, minutesAgo) => ({ orgId, polling: true, lastPollStartedAt: new Date(NOW - minutesAgo * MIN).toISOString() });

describe('finding work that is stuck', () => {
  it('reports a source poll that has not finished for longer than the limit', () => {
    expect(findStuck({ sources: [polling(145, 21)], now: NOW, stuckAfterMs: 20 * MIN })).toEqual(['event source of org 145']);
  });

  it('leaves a slow but recent poll, and an idle source with an old last poll', () => {
    const idle = { orgId: 9, polling: false, lastPollStartedAt: new Date(NOW - 600 * MIN).toISOString() };
    expect(findStuck({ sources: [polling(145, 19), idle], now: NOW, stuckAfterMs: 20 * MIN })).toEqual([]);
  });

  it('reports a worker run that never ended, and nothing once it ends', () => {
    const done = beginRun('dlqWorker', NOW - 30 * MIN);
    expect(findStuck({ now: NOW, stuckAfterMs: 20 * MIN })).toEqual(['dlqWorker']);
    done();
    expect(findStuck({ now: NOW, stuckAfterMs: 20 * MIN })).toEqual([]);
  });
});

describe('restarting', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const start = (extra) => {
    const onStuck = jest.fn();
    const stop = startSelfRestart({ getSources: async () => [polling(145, 60)], onStuck, now: () => NOW, ...extra });
    return { onStuck, stop };
  };

  it('asks for a restart once, naming what is stuck', async () => {
    const { onStuck, stop } = start();
    await jest.advanceTimersByTimeAsync(5 * MIN);
    expect(onStuck).toHaveBeenCalledTimes(1);
    expect(onStuck).toHaveBeenCalledWith(['event source of org 145']);
    stop();
  });

  it('does not restart while sending is paused or the process is already stopping', async () => {
    const { onStuck, stop } = start({ isPaused: () => true });
    await jest.advanceTimersByTimeAsync(5 * MIN);
    expect(onStuck).not.toHaveBeenCalled();
    stop();
  });

  it('does not restart when the status cannot be read', async () => {
    const { onStuck, stop } = start({ getSources: async () => { throw new Error('database down'); } });
    await jest.advanceTimersByTimeAsync(5 * MIN);
    expect(onStuck).not.toHaveBeenCalled();
    stop();
  });
});

describe('frozen process', () => {
  const modulePath = path.join(__dirname, '../../src/services/event-loop-watchdog.js');
  const run = (body) => spawnSync(process.execPath, ['-e', `
    const { startEventLoopWatchdog } = require(${JSON.stringify(modulePath)});
    startEventLoopWatchdog({ checkMs: 50, missedChecks: 6 });
    ${body}
  `], { timeout: 15000 });

  it('is killed when its event loop stops turning', () => {
    const result = run('setTimeout(() => { for (;;) {} }, 200);');
    expect(result.signal).toBe('SIGKILL');
    expect(String(result.stderr)).toMatch(/event loop/i);
  });

  it('is left alone while it is working normally', () => {
    const result = run('setTimeout(() => process.exit(0), 1200);');
    expect(result.status).toBe(0);
  });
});
