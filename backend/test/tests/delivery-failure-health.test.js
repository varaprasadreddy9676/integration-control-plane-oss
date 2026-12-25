'use strict';

/**
 * One integration failed every delivery with 401 for weeks and nothing ever
 * raised it: the event-source watcher only covers a source going quiet. This
 * watches the failures in a row kept by data/delivery.js: one alert per
 * episode once it has lasted an hour, and one on recovery.
 */

const { createDeliveryFailureHealthWatcher, FAILING_ALERT_AFTER_MS } = require('../../src/services/delivery-failure-health');
const { createMemoryEpisodes } = require('./helpers/memory-episodes');

const MIN = 60 * 1000;
const START = Date.parse('2026-09-28T10:00:00Z');

const failing = (overrides = {}) => ({
  id: 'int-1', orgId: 12, name: 'Appointment Confirmation', failuresInARow: 9,
  failingSince: new Date(START), lastFailureMessage: 'Auth error: 401 - Token may be expired', ...overrides,
});
const healthy = (overrides = {}) => failing({ failuresInARow: 0, failingSince: null, lastFailureMessage: null, ...overrides });

function setup(initial, { episodes = createMemoryEpisodes(), ...deps } = {}) {
  const state = { now: START, candidates: initial, alerts: [] };
  const watcher = createDeliveryFailureHealthWatcher({
    listCandidates: async () => state.candidates,
    episodes,
    recordAlert: async (orgId, alert) => state.alerts.push({ orgId, ...alert }),
    log: () => undefined,
    now: () => state.now,
    ...deps,
  });
  return { watcher, state, episodes, types: () => state.alerts.map((alert) => alert.type) };
}

describe('delivery failure health watcher', () => {
  it('alerts once an integration has failed every delivery for an hour, not before, and says when to look again', async () => {
    const t = setup([failing()]);
    t.state.now += FAILING_ALERT_AFTER_MS - MIN;
    await expect(t.watcher.check()).resolves.toBe(START + FAILING_ALERT_AFTER_MS);
    expect(t.state.alerts).toHaveLength(0);

    t.state.now += MIN;
    await t.watcher.check();
    expect(t.state.alerts).toHaveLength(1);
    expect(t.state.alerts[0]).toMatchObject({
      orgId: 12, type: 'INTEGRATION_DELIVERY_FAILING', status: 'FAILED', channel: 'SYSTEM', windowStart: new Date(START),
      payload: { integrationId: 'int-1', integrationName: 'Appointment Confirmation' },
    });
    expect(t.state.alerts[0].subject).toContain('Appointment Confirmation');
    expect(t.state.alerts[0].errorMessage).toContain('401');
  });

  it('does not alert for one failure on an integration that last worked long ago', async () => {
    const t = setup([failing({ failuresInARow: 1, lastSuccessAt: '2026-09-01T00:00:00Z' })]);
    await t.watcher.check();
    t.state.now += 5 * FAILING_ALERT_AFTER_MS;
    await t.watcher.check();
    expect(t.state.alerts).toHaveLength(0);
    t.state.candidates = [failing({ failuresInARow: 3 })];
    await t.watcher.check();
    expect(t.types()).toEqual(['INTEGRATION_DELIVERY_FAILING']);
  });

  it('raises one alert and one recovery per episode with overlapping checks, two processes and a restart', async () => {
    const episodes = createMemoryEpisodes();
    const [a, b] = [setup([failing()], { episodes }), setup([failing()], { episodes })];
    a.state.now = b.state.now = START + FAILING_ALERT_AFTER_MS;
    await Promise.all([a.watcher.check(), a.watcher.check(), b.watcher.check()]);
    await a.watcher.check();
    expect([...a.types(), ...b.types()]).toEqual(['INTEGRATION_DELIVERY_FAILING']);

    const restarted = setup([failing()], { episodes });
    restarted.state.now = a.state.now + MIN;
    await restarted.watcher.check();
    expect(restarted.state.alerts).toHaveLength(0);
    restarted.state.candidates = b.state.candidates = [healthy()];
    await Promise.all([restarted.watcher.check(), b.watcher.check()]);
    await restarted.watcher.check();
    expect([...a.types(), ...b.types(), ...restarted.types()].sort()).toEqual(['INTEGRATION_DELIVERY_FAILING', 'INTEGRATION_DELIVERY_RECOVERED']);
  });

  it('reports the recovery, then counts a new run of failures from its own start', async () => {
    const t = setup([failing()]);
    t.state.now += FAILING_ALERT_AFTER_MS;
    await t.watcher.check();
    const again = t.state.now + MIN;
    t.state.candidates = [failing({ failingSince: new Date(again), failuresInARow: 4 })];
    t.state.now = again + MIN;
    await t.watcher.check();
    expect(t.types()).toEqual(['INTEGRATION_DELIVERY_FAILING', 'INTEGRATION_DELIVERY_RECOVERED']);
    t.state.now = again + FAILING_ALERT_AFTER_MS;
    await t.watcher.check();
    expect(t.types()).toHaveLength(3);
  });

  it('reports no recovery for an integration that was turned off or deleted', async () => {
    const t = setup([failing()]);
    t.state.now += FAILING_ALERT_AFTER_MS;
    await t.watcher.check();
    t.state.candidates = [];
    await t.watcher.check();
    expect(t.types()).toEqual(['INTEGRATION_DELIVERY_FAILING']);
    await expect(t.episodes.listEpisodes('integration-failing')).resolves.toEqual([]);
  });

  it('does not report a recovery for a blip that never reached the alert threshold', async () => {
    const t = setup([failing()]);
    await t.watcher.check();
    t.state.candidates = [healthy()];
    await t.watcher.check();
    expect(t.state.alerts).toHaveLength(0);
  });

  it('keeps open alerts when the integrations cannot be read', async () => {
    const t = setup([failing()]);
    t.state.now += FAILING_ALERT_AFTER_MS;
    await t.watcher.check();
    const broken = setup([], { episodes: t.episodes, listCandidates: async () => { throw new Error('mongo down'); } });
    await expect(broken.watcher.check()).rejects.toThrow('mongo down');
    await expect(t.episodes.listEpisodes('integration-failing')).resolves.toHaveLength(1);
  });

  it('keeps checking other integrations when recording one alert fails, and also notifies people', async () => {
    const recorded = [];
    const notified = [];
    const t = setup([failing({ id: 'a', orgId: 1 }), failing({ id: 'b', orgId: 2 })], {
      recordAlert: async (orgId) => {
        if (orgId === 1) throw new Error('mongo down');
        recorded.push(orgId);
      },
      notify: async (orgId, alert) => notified.push([orgId, alert.type]),
    });
    t.state.now += FAILING_ALERT_AFTER_MS;
    await t.watcher.check();
    expect(recorded).toEqual([2]);
    expect(notified).toEqual([[1, 'INTEGRATION_DELIVERY_FAILING'], [2, 'INTEGRATION_DELIVERY_FAILING']]);
  });
});
