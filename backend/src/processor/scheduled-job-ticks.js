'use strict';

/**
 * What scheduled jobs remember in the database, so a restart or a second
 * process neither repeats nor silently loses a run:
 *
 *   scheduled_job_ticks  one document per job and scheduled time; the unique _id
 *                        lets one process run it. Expires after a week.
 *   scheduled_job_state  per job that is on: when it was turned on, its last run
 *                        time, and up to when missed runs were reported.
 */

const cron = require('node-cron');
const { log } = require('../logger');

const TICKS = 'scheduled_job_ticks';
const STATE = 'scheduled_job_state';
const LOGS = 'scheduled_job_logs';
const LOCKS = 'scheduled_job_locks';
const TICK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ON_TIME_MS = 5000; // a timer this late still counts as on time, so intervals do not drift
const MAX_MISSED_COUNTED = 1000;
const SOON_MS = 60 * 60 * 1000; // a job that was down briefly and runs again this soon needs no alert

const timeOf = (value) => (value ? new Date(value).getTime() || 0 : 0);

async function insertOnce(db, doc) {
  try {
    await db.collection(TICKS).insertOne(doc);
    return true;
  } catch (error) {
    if (error?.code === 11000) return false;
    throw error;
  }
}

/**
 * Claim the run of a job at a scheduled time. `startedAt` is when it counts as
 * started, the same for the process that runs it and for one that came second.
 */
async function claimTick(db, jobId, scheduledFor, now = new Date()) {
  const _id = `${jobId}:${scheduledFor.toISOString()}`;
  const startedAt = now - scheduledFor < ON_TIME_MS ? scheduledFor : now;
  const claimed = await insertOnce(db, { _id, jobId, scheduledFor, startedAt, expiresAt: new Date(now.getTime() + TICK_TTL_MS) });
  if (!claimed) {
    const other = await db.collection(TICKS).findOne({ _id });
    return { claimed: false, startedAt: other?.startedAt || startedAt };
  }
  await db.collection(STATE).updateOne({ _id: jobId }, { $max: { lastTickAt: startedAt }, $unset: { paused: '' } }, { upsert: true });
  return { claimed: true, startedAt };
}

/** The job was turned on: its interval, and the runs it can miss, count from here. */
async function markTurnedOn(db, jobId, at) {
  await db.collection(STATE).updateOne({ _id: jobId }, { $max: { turnedOnAt: at }, $unset: { paused: '' } }, { upsert: true });
}

/** The job was turned off or deleted. */
async function forget(db, jobId) {
  await db.collection(STATE).deleteOne({ _id: jobId });
}

/** When the current interval of a job began: its last start, or when it was turned on. */
async function intervalStart(db, jobConfig, now = new Date()) {
  const jobId = jobConfig._id.toString();
  const state = await db.collection(STATE).findOne({ _id: jobId });
  const known = Math.max(timeOf(state?.lastTickAt), timeOf(state?.turnedOnAt));
  if (known) return new Date(Math.min(known, now.getTime()));
  // Jobs from before this state was kept: the run history knows the last start.
  const [last] = await db.collection(LOGS)
    .find({ integrationId: jobConfig._id, trigger: 'SCHEDULE' }, { projection: { startedAt: 1 } })
    .sort({ startedAt: -1 }).limit(1).toArray();
  const start = last?.startedAt ? new Date(last.startedAt) : now;
  await markTurnedOn(db, jobId, start);
  return start;
}

/** The scheduled times of a cron job after `from` and up to `until`: { first, last, count, next }, or null; `next` is the one after `until`. */
function missedRuns(schedule, from, until) {
  const task = cron.createTask(schedule.expression, () => {}, { timezone: schedule.timezone || 'UTC' });
  try {
    const next = (date) => task.timeMatcher.getNextMatch(date);
    let slot = next(from);
    if (!(slot <= until)) return null;
    const found = { first: slot, last: slot, count: 0 };
    while (slot <= until && found.count < MAX_MISSED_COUNTED) {
      found.last = slot;
      found.count += 1;
      const following = next(slot);
      if (!(following > slot)) break;
      slot = following;
    }
    return { ...found, next: next(until) };
  } finally {
    task.destroy();
  }
}

function formatTime(date, timezone) {
  return `${new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).format(date)} (${timezone})`;
}

/**
 * At start-up: one alert for each cron job that is on and missed runs while the
 * gateway was down. The runs are not made up for.
 */
async function reportMissedRuns(db, jobs, { raise, now = new Date() }) {
  const states = new Map((await db.collection(STATE).find({}).toArray()).map((state) => [state._id, state]));
  for (const job of jobs) {
    const jobId = job._id.toString();
    try {
      if (job.schedule?.type !== 'CRON' || !cron.validate(job.schedule.expression)) continue;
      const state = states.get(jobId);
      if (!state || state.paused) {
        await markTurnedOn(db, jobId, now);
        continue;
      }
      // An edit restarts the count: times of the schedule it had before are not known.
      const from = Math.max(timeOf(state.lastTickAt), timeOf(state.turnedOnAt), timeOf(state.checkedUntil), timeOf(job.updatedAt));
      const missed = from ? missedRuns(job.schedule, new Date(from), now) : null;
      await db.collection(STATE).updateOne({ _id: jobId }, { $max: { checkedUntil: now } }, { upsert: true });
      if (!missed) continue;
      const { first, last, count, next } = missed;
      if (now - first < SOON_MS && next - now < SOON_MS) continue;
      // Another process may have run it, or be reporting the same times.
      if (await db.collection(TICKS).findOne({ _id: `${jobId}:${last.toISOString()}` })) continue;
      const reported = await insertOnce(db, { _id: `missed:${jobId}:${first.toISOString()}`, jobId, expiresAt: new Date(now.getTime() + TICK_TTL_MS) });
      if (!reported) continue;
      const timezone = job.schedule.timezone || 'UTC';
      const at = formatTime(first, timezone);
      const total = count >= MAX_MISSED_COUNTED ? `more than ${MAX_MISSED_COUNTED}` : count;
      await raise(job.orgId, {
        type: 'SCHEDULED_JOB_MISSED',
        status: 'FAILED',
        subject: `Scheduled job did not run at ${at}: ${job.name}`,
        errorMessage: `The gateway was not running at ${at}, so this run was missed and will not be made up for.${
          count > 1 ? ` ${total} runs were missed in all, the last at ${formatTime(last, timezone)}.` : ''
        } Run the job by hand if it is still needed.`,
        payload: { jobId, jobName: job.name, missedAt: first, lastMissedAt: last, missedCount: count },
        windowStart: first,
        windowEnd: now,
      });
    } catch (error) {
      log('warn', 'Could not check a scheduled job for missed runs', { jobId, error: error.message });
    }
  }
}

/** Forget jobs that were turned off or deleted while no process was running. */
async function forgetInactive(db, activeJobIds) {
  await db.collection(STATE).deleteMany({ _id: { $nin: activeJobIds } });
}

/** Runs skipped because sending is paused on purpose are not "missed". */
async function markPaused(db) {
  await db.collection(STATE).updateMany({}, { $set: { paused: true } });
}

/**
 * Runs whose process is gone (still RUNNING, but their lock is not held any more)
 * are marked INTERRUPTED. Resolves to when the last lock still held runs out, or null.
 *
 * @param {object} [filter] limits which runs are looked at
 */
async function markInterruptedRuns(db, filter = {}, now = new Date()) {
  const runs = await db.collection(LOGS)
    .find({ ...filter, status: 'RUNNING' }, { projection: { integrationId: 1, correlationId: 1, startedAt: 1 } })
    .toArray();
  let heldUntil = null;
  for (const run of runs) {
    const lock = await db.collection(LOCKS).findOne({ _id: String(run.integrationId) });
    if (lock && lock.owner === run.correlationId && lock.lockedUntil > now) {
      heldUntil = Math.max(heldUntil ?? 0, lock.lockedUntil.getTime());
      continue;
    }
    const message = 'The gateway stopped while this run was in progress. It may have done part of its work.';
    const marked = await db.collection(LOGS).updateOne(
      { _id: run._id, status: 'RUNNING' },
      { $set: { status: 'INTERRUPTED', error: { message, code: 'INTERRUPTED', timestamp: now }, completedAt: now, updatedAt: now } }
    );
    if (marked.modifiedCount !== 1) continue;
    log('warn', 'Scheduled job run was interrupted', { jobId: String(run.integrationId), correlationId: run.correlationId });
    await db.collection('execution_logs').updateOne(
      { traceId: run.correlationId, direction: { $in: ['SCHEDULED', 'SCRIPT_JOB'] }, status: { $in: ['pending', 'PENDING', 'processing', 'PROCESSING'] } },
      { $set: { status: 'FAILED', shouldRetry: false, errorMessage: message, finishedAt: now, updatedAt: now } }
    );
  }
  return heldUntil;
}

module.exports = {
  claimTick,
  forget,
  forgetInactive,
  intervalStart,
  markInterruptedRuns,
  markPaused,
  markTurnedOn,
  missedRuns,
  reportMissedRuns,
};
