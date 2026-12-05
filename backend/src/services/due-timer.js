'use strict';

const { log } = require('../logger');

// setTimeout cannot wait longer than ~24.8 days; a farther due time re-arms once at that limit.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * One timer per queue, armed for the earliest moment work becomes due (a scheduled run time or an
 * expired lease). Not polling: it fires once, at that moment, and is re-armed after each pass and
 * whenever a change stream reports new or changed work.
 *
 * @param {object} options
 * @param {() => Promise<Date|number|null>} options.nextDueAt earliest future due time, or null when nothing is waiting
 * @param {() => void} options.onDue runs the queue's normal claim pass
 * @param {string} options.name for logs
 * @param {() => number} [options.now]
 */
function createDueTimer({ nextDueAt, onDue, name, now = () => Date.now() }) {
  let timer = null;
  let stopped = false;

  function clear() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  async function arm() {
    if (stopped) return null;
    let due;
    try {
      due = await nextDueAt();
    } catch (error) {
      log('warn', 'Could not read the next due time', { queue: name, error: error.message });
      return null;
    }
    if (stopped) return null;
    clear();
    if (due === null || due === undefined) return null;
    const at = due instanceof Date ? due.getTime() : Number(due);
    if (!Number.isFinite(at)) return null;
    const delay = Math.min(Math.max(0, at - now()), MAX_TIMEOUT_MS);
    timer = setTimeout(() => {
      timer = null;
      if (!stopped) onDue();
    }, delay);
    if (timer.unref) timer.unref();
    return at;
  }

  return {
    arm,
    stop() {
      stopped = true;
      clear();
    },
    start() {
      stopped = false;
    },
    get armed() {
      return timer !== null;
    },
  };
}

/** Earliest of several optional dates (Date, number or null). */
function earliest(...values) {
  const times = values
    .map((value) => (value instanceof Date ? value.getTime() : value == null ? NaN : Number(value)))
    .filter(Number.isFinite);
  return times.length ? Math.min(...times) : null;
}

module.exports = { createDueTimer, earliest, MAX_TIMEOUT_MS };
