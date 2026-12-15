'use strict';

// Events that never reached a final state are found and alerted, never silent.
const { createUnfinishedEventsWatcher } = require('../../src/services/unfinished-events');

function setup(events) {
  let clock = Date.parse('2026-12-15T10:00:00Z');
  const timers = [];
  const alerts = [];
  const rows = events.map((e) => ({ ...e }));
  const db = {
    collection: () => ({
      aggregate: (pipeline) => ({
        toArray: async () => {
          const { receivedAt } = pipeline[0].$match;
          const groups = new Map();
          for (const r of rows) {
            if (!['RECEIVED', 'PROCESSING'].includes(r.status) || !(r.receivedAt < receivedAt.$lt)) continue;
            const g = groups.get(r.orgId) || { _id: r.orgId, count: 0, oldest: r.receivedAt, sample: r.eventId };
            g.count += 1;
            if (r.receivedAt < g.oldest) g.oldest = r.receivedAt;
            groups.set(r.orgId, g);
          }
          return [...groups.values()];
        },
      }),
      find: () => ({ sort: () => ({ limit: () => ({ next: async () => {
        const open = rows.filter((r) => ['RECEIVED', 'PROCESSING'].includes(r.status)).sort((a, b) => a.receivedAt - b.receivedAt);
        return open[0] || null;
      } }) }) }),
    }),
  };
  const watcher = createUnfinishedEventsWatcher({
    getDb: async () => db,
    recordAlert: async (orgId, alert) => { alerts.push({ orgId, type: alert.type }); },
    log: () => {},
    now: () => clock,
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimer: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
  });
  return { watcher, alerts, timers, rows, at: (min) => new Date(clock - min * 60000), advance: (min) => { clock += min * 60000; } };
}

describe('unfinished events', () => {
  it('alerts once per org for events stuck past the limit, and clears when they finish', async () => {
    const t = setup([]);
    t.rows.push({ orgId: 3, eventId: 'e1', status: 'PROCESSING', receivedAt: t.at(30) });
    t.rows.push({ orgId: 3, eventId: 'e2', status: 'RECEIVED', receivedAt: t.at(20) });
    t.rows.push({ orgId: 4, eventId: 'e3', status: 'DELIVERED', receivedAt: t.at(30) });
    await t.watcher.start();
    await t.watcher.check();
    expect(t.alerts).toEqual([{ orgId: 3, type: 'EVENTS_UNFINISHED' }]);
    t.rows.forEach((r) => { r.status = 'DELIVERED'; });
    await t.watcher.check();
    expect(t.alerts.map((a) => a.type)).toEqual(['EVENTS_UNFINISHED', 'EVENTS_UNFINISHED_RESOLVED']);
  });

  it('ignores events that are simply still in progress within the limit', async () => {
    const t = setup([]);
    t.rows.push({ orgId: 3, eventId: 'e1', status: 'PROCESSING', receivedAt: t.at(2) });
    await t.watcher.start();
    expect(t.alerts).toEqual([]);
    expect(t.timers).toHaveLength(1); // re-check when that one could be overdue
  });

  it('arms no timer on an idle install; a new event arms one for when it could be overdue', async () => {
    const t = setup([]);
    await t.watcher.start();
    expect(t.timers).toHaveLength(0);
    t.watcher.poke();
    expect(t.timers).toHaveLength(1);
    expect(t.timers[0].ms).toBe(15 * 60000);
    t.watcher.poke();
    expect(t.timers).toHaveLength(1); // not one timer per event
    t.watcher.stop();
    expect(t.timers).toHaveLength(0);
  });
});
