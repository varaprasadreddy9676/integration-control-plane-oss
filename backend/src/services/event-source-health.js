'use strict';

/**
 * Turns the event sources' own failure counters into alerts. Production's org
 * 783 source failed every 30s for 19 days and nobody knew: the adapter counted
 * consecutiveErrors, but nothing ever looked at them.
 *
 * One alert per failure episode once a source has been failing for
 * FAILING_ALERT_AFTER_MS, and one when it recovers. The alert goes to the
 * server log (error level) and to that org's Alert Center.
 */

const { formatDuration } = require('../utils/format-duration');

const FAILING_ALERT_AFTER_MS = 30 * 60 * 1000;
// Defaults for the progress checks; a source can override them in its config
// (alerts: { stallAfterMinutes, lagAlertMinutes }).
const STALL_AFTER_MINUTES = 5;
const LAG_ALERT_MINUTES = 15;

/** Flatten manager status into { orgId, name, failing, lastSuccessAt, message }. */
function readSources(status) {
  const sources = new Map();
  for (const adapter of status?.adapters || []) {
    sources.set(Number(adapter.orgId), {
      orgId: Number(adapter.orgId),
      name: adapter.name || adapter.adapterName || `org ${adapter.orgId}`,
      failing: Number(adapter.consecutiveErrors) > 0 || adapter.connectionStatus === 'error',
      lastSuccessAt: adapter.lastSuccessAt || null,
      message: adapter.lastErrorMessage || adapter.statusError || null,
      sourceType: adapter.sourceType || null,
      checkpoint: adapter.lastCheckpoint ?? null,
      rowsWaiting: Number(adapter.lastRowsFetched) || 0,
      pendingSince: adapter.pendingSince || null,
      concurrency: adapter.concurrency ?? null,
      configuredConcurrency: adapter.configuredConcurrency ?? null,
      alertSettings: adapter.alertSettings || {},
    });
  }
  // A source that could not even be started never shows up as a running adapter.
  for (const desired of status?.desiredConfigs || []) {
    const orgId = Number(desired.orgId);
    if (desired.state !== 'error' || sources.has(orgId)) continue;
    sources.set(orgId, {
      orgId,
      name: `${desired.sourceType || 'event'} source for org ${orgId}`,
      failing: true,
      lastSuccessAt: null,
      message: desired.error?.message || 'Event source failed to start',
    });
  }
  return [...sources.values()];
}

/**
 * @param {{
 *   getStatus: () => Promise<object>,
 *   recordAlert: (orgId: number, alert: object) => Promise<unknown>,
 *   log: (level: string, message: string, meta?: object) => void,
 *   now?: () => number,
 *   alertAfterMs?: number,
 * }} deps
 */
function createEventSourceHealthWatcher({
  getStatus,
  recordAlert,
  log,
  now = () => Date.now(),
  alertAfterMs = FAILING_ALERT_AFTER_MS,
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return t; },
  clearTimer = (t) => clearTimeout(t),
}) {
  /** `${orgId}:${kind}` -> { since, alerted } for stalled / lagging / concurrency */
  const progress = new Map();
  /** orgId -> { checkpoint, changedAt } */
  const checkpoints = new Map();
  let timer = null;
  let started = false;
  /** Earliest moment a stall or lag limit could be reached, over all sources. */
  let nextDueAt = null;
  /** orgId -> { failingSince: number|null, alerted: boolean } */
  const episodes = new Map();

  async function raise(orgId, alert) {
    try {
      await recordAlert(orgId, { channel: 'SYSTEM', recipients: [], ...alert });
    } catch (error) {
      log('error', 'Could not record event source health alert', { orgId, error: error.message });
    }
  }

  function noteDue(at) {
    if (nextDueAt === null || at < nextDueAt) nextDueAt = at;
  }

  // Not polling: one timer, armed only while some source has events waiting,
  // for the moment its stall or lag limit would be reached.
  function armDueTimer(current) {
    if (timer) clearTimer(timer);
    timer = null;
    if (!started || nextDueAt === null) return;
    timer = setTimer(() => { timer = null; void check(); }, Math.max(1000, nextDueAt - current + 1000));
  }

  async function trackCondition(source, kind, active, current, detail) {
    const key = `${source.orgId}:${kind}`;
    const state = progress.get(key) || { alerted: false };
    if (active && !state.alerted) {
      state.alerted = true;
      log('error', detail.subject, { orgId: source.orgId, kind });
      await raise(source.orgId, { type: `EVENT_SOURCE_${kind}`, status: 'FAILED', windowEnd: new Date(current), ...detail });
    } else if (!active && state.alerted) {
      state.alerted = false;
      const subject = `Event source back to normal (${kind.toLowerCase()}): ${source.name}`;
      log('info', subject, { orgId: source.orgId });
      await raise(source.orgId, { type: `EVENT_SOURCE_${kind}_RESOLVED`, status: 'RESOLVED', subject, windowEnd: new Date(current) });
    }
    progress.set(key, state);
  }

  // Progress checks from what the source already reports: no extra queries
  // against the source database.
  async function checkProgress(source, current) {
    const settings = source.alertSettings || {};
    const stallMs = (Number(settings.stallAfterMinutes) || STALL_AFTER_MINUTES) * 60000;
    const lagMs = (Number(settings.lagAlertMinutes) || LAG_ALERT_MINUTES) * 60000;

    // 1. Checkpoint not moving while events are waiting.
    const previous = checkpoints.get(source.orgId);
    if (!previous || String(previous.checkpoint) !== String(source.checkpoint)) {
      checkpoints.set(source.orgId, { checkpoint: source.checkpoint, changedAt: current });
    }
    const unchangedFor = current - checkpoints.get(source.orgId).changedAt;
    const stalled = source.rowsWaiting > 0 && unchangedFor >= stallMs;
    if (source.rowsWaiting > 0 && !stalled) noteDue(checkpoints.get(source.orgId).changedAt + stallMs);
    await trackCondition(source, 'STALLED', stalled, current, {
      subject: `Event source stalled: ${source.name} has events waiting but has not moved past ${source.checkpoint} for ${formatDuration(unchangedFor)}`,
      errorMessage: `Checkpoint ${source.checkpoint} unchanged; ${source.rowsWaiting} events in the last read`,
    });

    // 2. Oldest waiting event too old.
    const pendingSince = source.pendingSince ? Date.parse(source.pendingSince) : NaN;
    const lag = Number.isFinite(pendingSince) ? current - pendingSince : 0;
    if (Number.isFinite(pendingSince) && lag < lagMs) noteDue(pendingSince + lagMs);
    await trackCondition(source, 'LAGGING', lag >= lagMs, current, {
      subject: `Event source behind: ${source.name} oldest waiting event is ${formatDuration(lag)} old`,
      errorMessage: `Oldest waiting event since ${source.pendingSince}`,
    });

    // 3. Running with a different concurrency than configured.
    const unexpected = source.configuredConcurrency != null && source.concurrency != null
      && Number(source.configuredConcurrency) !== Number(source.concurrency);
    await trackCondition(source, 'CONCURRENCY', unexpected, current, {
      subject: `Event source concurrency: ${source.name} runs ${source.concurrency} at once, configured ${source.configuredConcurrency}`,
      errorMessage: 'Concurrency is limited to 1-20; check the source configuration',
    });
  }

  async function check() {
    let status;
    try {
      status = await getStatus();
    } catch (error) {
      log('warn', 'Event source health check could not read source status', { error: error.message });
      return;
    }

    const current = now();
    const seen = new Set();
    nextDueAt = null;

    for (const source of readSources(status)) {
      seen.add(source.orgId);
      const episode = episodes.get(source.orgId) || { failingSince: null, alerted: false };

      if (source.failing) {
        if (episode.failingSince === null) {
          const lastSuccess = source.lastSuccessAt ? Date.parse(source.lastSuccessAt) : NaN;
          episode.failingSince = Number.isFinite(lastSuccess) ? lastSuccess : current;
        }
        const failingFor = current - episode.failingSince;
        if (!episode.alerted && failingFor >= alertAfterMs) {
          episode.alerted = true;
          const subject = `Event source down: ${source.name} has been failing for ${formatDuration(failingFor)}`;
          log('error', subject, { orgId: source.orgId, error: source.message });
          await raise(source.orgId, {
            type: 'EVENT_SOURCE_DOWN',
            status: 'FAILED',
            subject,
            errorMessage: source.message || 'Unknown error',
            windowStart: new Date(episode.failingSince),
            windowEnd: new Date(current),
          });
        }
      } else if (episode.alerted) {
        const subject = `Event source recovered: ${source.name}`;
        log('info', subject, { orgId: source.orgId });
        await raise(source.orgId, {
          type: 'EVENT_SOURCE_RECOVERED',
          status: 'RESOLVED',
          subject,
          windowStart: new Date(episode.failingSince),
          windowEnd: new Date(current),
        });
        episode.failingSince = null;
        episode.alerted = false;
      } else {
        episode.failingSince = null;
      }
      episodes.set(source.orgId, episode);
      if (!source.failing) await checkProgress(source, current);
    }

    // Sources that were removed or deactivated are no longer tracked.
    for (const orgId of episodes.keys()) {
      if (!seen.has(orgId)) episodes.delete(orgId);
    }
    for (const key of progress.keys()) {
      if (!seen.has(Number(key.split(':')[0]))) progress.delete(key);
    }
    for (const orgId of checkpoints.keys()) {
      if (!seen.has(orgId)) checkpoints.delete(orgId);
    }
    armDueTimer(current);
  }

  return {
    check,
    start() {
      started = true;
      return check();
    },
    stop() {
      started = false;
      if (timer) clearTimer(timer);
      timer = null;
    },
  };
}

module.exports = { createEventSourceHealthWatcher, FAILING_ALERT_AFTER_MS, STALL_AFTER_MINUTES, LAG_ALERT_MINUTES };
