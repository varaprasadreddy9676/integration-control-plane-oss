'use strict';

/**
 * Docker restarts a process that exits, not one that hangs. This watches for work
 * that started and never finished, so the process can exit and be started again.
 *
 * Only work that is actually in progress counts. An idle worker, a lost database
 * connection or a slow partner are not reasons to restart: database calls time
 * out on their own, and a restart would not repair any of them.
 */

const { log } = require('../logger');

const STUCK_AFTER_MS = 20 * 60000;
const CHECK_EVERY_MS = 60000;

const runs = new Map();

/** Call when a worker run begins; call the returned function when it ends, however it ends. */
function beginRun(name, startedAt = Date.now()) {
  const token = { startedAt };
  runs.set(name, token);
  return () => {
    if (runs.get(name) === token) runs.delete(name);
  };
}

/** What has been in progress for longer than `stuckAfterMs`. */
function findStuck({ sources = [], now = Date.now(), stuckAfterMs = STUCK_AFTER_MS }) {
  const tooOld = (startedAt) => now - startedAt > stuckAfterMs;
  const workers = [...runs].filter(([, run]) => tooOld(run.startedAt)).map(([name]) => name);
  const stuckSources = sources
    .filter((source) => source.polling && tooOld(Date.parse(source.lastPollStartedAt)))
    .map((source) => `event source of org ${source.orgId}`);
  return [...workers, ...stuckSources];
}

/** Calls `onStuck(names)` once, the first time something is stuck. Returns a stop function. */
function startSelfRestart({
  getSources,
  onStuck,
  isPaused = () => false,
  now = Date.now,
  stuckAfterMs = STUCK_AFTER_MS,
  checkEveryMs = CHECK_EVERY_MS,
}) {
  const timer = setInterval(async () => {
    try {
      if (isPaused()) return;
      const stuck = findStuck({ sources: await getSources(), now: now(), stuckAfterMs });
      if (!stuck.length) return;
      clearInterval(timer);
      await onStuck(stuck);
    } catch (error) {
      log('warn', 'Could not check for stuck work', { error: error.message });
    }
  }, checkEveryMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

module.exports = { beginRun, findStuck, startSelfRestart, STUCK_AFTER_MS };
