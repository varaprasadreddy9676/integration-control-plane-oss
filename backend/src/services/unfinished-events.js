'use strict';

/**
 * Every received event must end in one final state (delivered, skipped with a
 * reason, failed and queued, duplicate). An event still RECEIVED or PROCESSING
 * long after it arrived was dropped mid-way (a crash, a lost worker): this
 * watcher finds those and alerts, once per org per episode, with a recovery
 * alert when the org has none left.
 *
 * Not polling: a new event arms one timer for the moment it could become
 * overdue; a check re-arms only while unfinished events remain.
 */

const UNFINISHED_STATES = ['RECEIVED', 'PROCESSING'];
const UNFINISHED_AFTER_MINUTES = 15;

async function findUnfinished(db, { olderThan }) {
  return db.collection('event_audit').aggregate([
    { $match: { status: { $in: UNFINISHED_STATES }, receivedAt: { $lt: olderThan } } },
    { $group: { _id: '$orgId', count: { $sum: 1 }, oldest: { $min: '$receivedAt' }, sample: { $first: '$eventId' } } },
  ]).toArray();
}

async function oldestUnfinishedAt(db) {
  const doc = await db.collection('event_audit')
    .find({ status: { $in: UNFINISHED_STATES } }, { projection: { receivedAt: 1 } })
    .sort({ receivedAt: 1 }).limit(1).next();
  return doc && doc.receivedAt ? new Date(doc.receivedAt).getTime() : null;
}

function createUnfinishedEventsWatcher({
  getDb,
  recordAlert,
  log,
  now = () => Date.now(),
  limitMinutes = UNFINISHED_AFTER_MINUTES,
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return t; },
  clearTimer = (t) => clearTimeout(t),
}) {
  const limitMs = limitMinutes * 60000;
  const alerted = new Set(); // orgIds with an open episode
  let timer = null;
  let dueAt = null;
  let started = false;

  function arm(at) {
    if (!started) return;
    if (timer && dueAt !== null && dueAt <= at) return; // an earlier check is already due
    if (timer) clearTimer(timer);
    dueAt = at;
    timer = setTimer(() => { timer = null; dueAt = null; void check(); }, Math.max(1000, at - now()));
  }

  async function check() {
    let db;
    try {
      db = await getDb();
    } catch (error) {
      log('warn', 'Unfinished events check could not reach the database', { error: error.message });
      return;
    }
    const current = now();
    let groups = [];
    try {
      groups = await findUnfinished(db, { olderThan: new Date(current - limitMs) });
    } catch (error) {
      log('warn', 'Unfinished events check failed', { error: error.message });
      return;
    }
    const seen = new Set();
    for (const group of groups) {
      const orgId = group._id;
      seen.add(String(orgId));
      if (alerted.has(String(orgId))) continue;
      alerted.add(String(orgId));
      const subject = `${group.count} event(s) received but never finished for org ${orgId}; oldest at ${new Date(group.oldest).toISOString()}`;
      log('error', subject, { orgId, sampleEventId: group.sample });
      await recordAlert(orgId, {
        channel: 'SYSTEM', recipients: [], type: 'EVENTS_UNFINISHED', status: 'FAILED', subject,
        errorMessage: `Still RECEIVED or PROCESSING after ${limitMinutes} minutes (for example event ${group.sample})`,
        windowStart: new Date(group.oldest), windowEnd: new Date(current),
      }).catch((error) => log('error', 'Could not record unfinished events alert', { orgId, error: error.message }));
    }
    for (const orgId of [...alerted]) {
      if (seen.has(orgId)) continue;
      alerted.delete(orgId);
      const subject = `No unfinished events left for org ${orgId}`;
      log('info', subject, { orgId });
      await recordAlert(Number(orgId), { channel: 'SYSTEM', recipients: [], type: 'EVENTS_UNFINISHED_RESOLVED', status: 'RESOLVED', subject, windowEnd: new Date(current) })
        .catch(() => {});
    }
    // Re-arm while anything is still unfinished: for the moment the oldest becomes overdue.
    const oldest = await oldestUnfinishedAt(db).catch(() => null);
    if (oldest !== null) arm(Math.max(oldest + limitMs, current + 60000));
  }

  return {
    check,
    /** A new event arrived: it could be overdue at now + limit. */
    poke() { arm(now() + limitMs); },
    start() { started = true; return check(); },
    stop() { started = false; if (timer) clearTimer(timer); timer = null; dueAt = null; },
    get armed() { return timer !== null; },
  };
}

module.exports = { createUnfinishedEventsWatcher, findUnfinished, UNFINISHED_STATES, UNFINISHED_AFTER_MINUTES };
