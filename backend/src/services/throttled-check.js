'use strict';

const { log } = require('../logger');
const { MAX_TIMEOUT_MS } = require('./due-timer');

const MIN_GAP_MS = 15 * 1000;
const RETRY_AFTER_ERROR_MS = 60 * 1000;

/**
 * Runs an alert check when something changed: one at a time, at most once every
 * `minGapMs`, and once more after the last change. Not polling: with nothing
 * changed and nothing due, no timer is armed.
 *
 * @param {object} options
 * @param {string} options.name for logs
 * @param {() => Promise<number|null|void>} options.check resolves to the time something becomes due
 *   without any further change (ms), if there is such a time
 */
function createThrottledCheck({ name, check, minGapMs = MIN_GAP_MS, now = () => Date.now() }) {
  let stopped = false;
  let current = null;
  let again = false;
  let lastStartedAt = -Infinity;
  let timer = null;
  let timerAt = Infinity;

  function arm(at) {
    if (stopped) return;
    const due = Math.max(at, lastStartedAt + minGapMs, now());
    if (timer && timerAt <= due) return;
    clearTimeout(timer);
    timerAt = due;
    timer = setTimeout(() => {
      timer = null;
      timerAt = Infinity;
      if (now() < due) arm(due);
      else void run();
    }, Math.min(due - now(), MAX_TIMEOUT_MS));
    timer.unref?.();
  }

  async function run() {
    if (stopped) return;
    if (current) {
      again = true;
      return;
    }
    again = false;
    lastStartedAt = now();
    let dueAt = null;
    current = Promise.resolve().then(check);
    try {
      dueAt = await current;
    } catch (error) {
      log('warn', 'Alert check failed; trying again in a minute', { check: name, error: error.message });
      dueAt = now() + RETRY_AFTER_ERROR_MS;
    } finally {
      current = null;
    }
    if (again) arm(now());
    if (Number.isFinite(dueAt) && dueAt !== null) arm(dueAt);
  }

  return {
    /** Something changed: check now, or as soon as the gap allows. */
    trigger() {
      if (current) again = true;
      else arm(now());
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      timer = null;
      await current?.catch(() => {});
    },
  };
}

module.exports = { createThrottledCheck, MIN_GAP_MS };
