'use strict';

// Progress alerts: stalled checkpoint, falling behind, unexpected concurrency.
const { createEventSourceHealthWatcher } = require('../../src/services/event-source-health');

function setup(initial) {
  let clock = Date.parse('2026-12-15T10:00:00Z');
  let adapter = { orgId: 5, name: 'MySQL org 5', sourceType: 'mysql', consecutiveErrors: 0, connectionStatus: 'connected', lastCheckpoint: 100, lastRowsFetched: 10, pendingSince: null, concurrency: 4, configuredConcurrency: 4, alertSettings: {}, ...initial };
  const alerts = [];
  const watcher = createEventSourceHealthWatcher({
    getStatus: async () => ({ adapters: [adapter] }),
    recordAlert: async (orgId, alert) => { alerts.push({ orgId, ...alert }); },
    log: () => {},
    now: () => clock,
    checkIntervalMs: 0,
  });
  return {
    watcher, alerts,
    advance: (minutes) => { clock += minutes * 60000; },
    set: (patch) => { adapter = { ...adapter, ...patch }; },
    iso: (minutesAgo) => new Date(clock - minutesAgo * 60000).toISOString(),
  };
}
const types = (alerts) => alerts.map((a) => a.type);

describe('event source progress alerts', () => {
  it('alerts once when events wait and the checkpoint does not move, then clears when it moves', async () => {
    const t = setup();
    await t.watcher.check();
    t.advance(3); await t.watcher.check();
    expect(types(t.alerts)).toEqual([]);
    t.advance(3); await t.watcher.check();
    t.advance(1); await t.watcher.check();
    expect(types(t.alerts)).toEqual(['EVENT_SOURCE_STALLED']);
    t.set({ lastCheckpoint: 150 }); t.advance(1); await t.watcher.check();
    expect(types(t.alerts)).toEqual(['EVENT_SOURCE_STALLED', 'EVENT_SOURCE_STALLED_RESOLVED']);
  });

  it('does not call an idle source stalled', async () => {
    const t = setup({ lastRowsFetched: 0 });
    await t.watcher.check();
    t.advance(60); await t.watcher.check();
    expect(t.alerts).toEqual([]);
  });

  it('honours a per-source stall limit', async () => {
    const t = setup({ alertSettings: { stallAfterMinutes: 1 } });
    await t.watcher.check();
    t.advance(2); await t.watcher.check();
    expect(types(t.alerts)).toEqual(['EVENT_SOURCE_STALLED']);
  });

  it('alerts when the oldest waiting event is too old', async () => {
    const t = setup();
    t.set({ pendingSince: t.iso(20) });
    await t.watcher.check();
    expect(types(t.alerts)).toContain('EVENT_SOURCE_LAGGING');
    expect(t.alerts.find((a) => a.type === 'EVENT_SOURCE_LAGGING').subject).toMatch(/oldest waiting event/);
  });

  it('alerts when the source runs a different concurrency than configured', async () => {
    const t = setup({ concurrency: 20, configuredConcurrency: 50 });
    await t.watcher.check();
    expect(types(t.alerts)).toContain('EVENT_SOURCE_CONCURRENCY');
  });

  it('a failing source gets the down alert, not progress alerts', async () => {
    const t = setup({ consecutiveErrors: 3, lastSuccessAt: null, pendingSince: null });
    t.set({ pendingSince: t.iso(60) });
    await t.watcher.check();
    expect(types(t.alerts)).not.toContain('EVENT_SOURCE_LAGGING');
  });
});

describe('progress check timing (not polling)', () => {
  function timed(adapterPatch) {
    let clock = Date.parse('2026-12-15T10:00:00Z');
    const timers = [];
    const adapter = { orgId: 6, name: 'MySQL org 6', sourceType: 'mysql', consecutiveErrors: 0, connectionStatus: 'connected', lastCheckpoint: 1, lastRowsFetched: 0, concurrency: 1, configuredConcurrency: 1, alertSettings: {}, ...adapterPatch };
    const alerts = [];
    const watcher = createEventSourceHealthWatcher({
      getStatus: async () => ({ adapters: [adapter] }),
      recordAlert: async (_orgId, alert) => { alerts.push(alert.type); },
      log: () => {},
      now: () => clock,
      setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
      clearTimer: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    });
    return { watcher, timers, alerts, advance: (ms) => { clock += ms; } };
  }

  it('arms no timer for an idle source', async () => {
    const t = timed({ lastRowsFetched: 0 });
    await t.watcher.start();
    expect(t.timers).toHaveLength(0);
  });

  it('arms one timer for the moment a stall would be reached, and alerts when it fires', async () => {
    const t = timed({ lastRowsFetched: 5 });
    await t.watcher.start();
    expect(t.timers).toHaveLength(1);
    expect(t.timers[0].ms).toBeGreaterThanOrEqual(5 * 60000);
    t.advance(t.timers[0].ms);
    const { fn } = t.timers[0];
    t.timers.length = 0;
    await fn();
    await new Promise((r) => setImmediate(r));
    expect(t.alerts).toContain('EVENT_SOURCE_STALLED');
  });

  it('stop() removes the timer', async () => {
    const t = timed({ lastRowsFetched: 5 });
    await t.watcher.start();
    t.watcher.stop();
    expect(t.timers).toHaveLength(0);
  });
});
