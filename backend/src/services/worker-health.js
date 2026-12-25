'use strict';

/**
 * Alerts when a background worker that should be running has been stopped or
 * stale (no heartbeat, or its change stream is lost) for DOWN_ALERT_AFTER_MS,
 * and once more when it works again. A worker that is off, paused or starting
 * is not down.
 *
 * The check reads the in-memory heartbeats of this process only. The database is
 * touched when a worker goes down or comes back: the open alert is stored, so a
 * restarted process still reports the recovery.
 */

const os = require('os');
const { formatDuration } = require('../utils/format-duration');

const DOWN_ALERT_AFTER_MS = 5 * 60 * 1000;
const CHECK_EVERY_MS = 30 * 1000;
const EPISODE = 'worker-down';
const DOWN = new Set(['stopped', 'stale']);

function createWorkerHealthWatcher({
  getStatus,
  episodes,
  resolveOrg,
  raise,
  log,
  isPaused = () => false,
  now = () => Date.now(),
  downAfterMs = DOWN_ALERT_AFTER_MS,
  instance = `${os.hostname()}:${process.pid}:${Date.now()}`,
}) {
  const downSince = new Map(); // worker -> when this process first saw it down
  let open = null; // workers with an open alert that this process reports the recovery of
  let timer = null;
  let checking = false;

  async function alertDown(name, worker, since, current) {
    const orgId = await resolveOrg();
    if (!orgId) {
      log('warn', 'A stopped worker has no organization to alert', { worker: name });
      return;
    }
    if (!(await episodes.openEpisode(EPISODE, name, { instance }))) return;
    open.add(name);
    const subject = `${worker.displayName} has not been working for ${formatDuration(current - since)}`;
    log('error', subject, { worker: name, status: worker.status, error: worker.lastErrorMessage });
    await raise(orgId, {
      type: 'WORKER_DOWN',
      status: 'FAILED',
      subject,
      errorMessage: `The worker is ${worker.status === 'stopped' ? 'stopped' : 'not responding'}. Work waits until it runs again; restarting the gateway usually helps.`,
      payload: { worker: name },
      windowStart: new Date(since),
      windowEnd: new Date(current),
    });
  }

  async function alertRecovered(name, worker, current) {
    const closed = await episodes.closeEpisode(EPISODE, name);
    open.delete(name);
    const orgId = closed ? await resolveOrg() : null;
    if (!orgId) return;
    const subject = `${worker.displayName} works again`;
    log('info', subject, { worker: name });
    await raise(orgId, { type: 'WORKER_RECOVERED', status: 'RESOLVED', subject, payload: { worker: name }, windowEnd: new Date(current) });
  }

  async function check() {
    if (checking) return;
    checking = true;
    try {
      // Alerts still open when this process started belong to one that is gone.
      if (!open) open = new Set((await episodes.listEpisodes(EPISODE)).map((episode) => episode.ref));
      const current = now();
      for (const [name, worker] of Object.entries(getStatus())) {
        if (!DOWN.has(worker.status) || isPaused()) {
          downSince.delete(name);
          if (open.has(name) && worker.status === 'healthy') await alertRecovered(name, worker, current);
          continue;
        }
        if (!downSince.has(name)) downSince.set(name, current);
        const since = downSince.get(name);
        if (!open.has(name) && current - since >= downAfterMs) await alertDown(name, worker, since, current);
      }
    } catch (error) {
      log('warn', 'Worker health check failed; trying again', { error: error.message });
    } finally {
      checking = false;
    }
  }

  return {
    check,
    start() {
      void check();
      timer = setInterval(() => void check(), CHECK_EVERY_MS);
      timer.unref?.();
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
  };
}

module.exports = { createWorkerHealthWatcher, DOWN_ALERT_AFTER_MS };
