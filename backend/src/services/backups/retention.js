'use strict';

const { ObjectId } = require('bson');
const { LARGE_LOG_COLLECTIONS } = require('./runner');

const DAY_MS = 24 * 3600 * 1000;

function cutoffFor(days, now) { return ObjectId.createFromTime(Math.floor((now.getTime() - days * DAY_MS) / 1000)); }

/** How many rows are older than the limit; changes nothing. */
async function previewCleanup(db, { days, now = new Date() }) {
  const cutoff = cutoffFor(days, now);
  const counts = {};
  for (const name of LARGE_LOG_COLLECTIONS) counts[name] = await db.collection(name).countDocuments({ _id: { $lt: cutoff } });
  return { days, olderThan: cutoff.getTimestamp ? cutoff.getTimestamp() : new Date(now.getTime() - days * DAY_MS), counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
}

/**
 * Removes log rows older than `days`, but only when the newest backup finished cleanly and a full copy
 * of the logs exists, so what is removed can still be restored from the backups.
 */
async function runCleanup(db, destination, { days, now = new Date() }) {
  const [latest] = await db.collection('backup_runs').find({}).sort({ startedAt: -1 }).limit(1).toArray();
  const baselines = await destination.list('baseline-');
  if (!latest || latest.status !== 'ok' || baselines.length === 0) {
    throw Object.assign(new Error('Old logs are only removed after a full backup of the logs has been saved and checked. Run a backup first.'), { statusCode: 409 });
  }
  const cutoff = cutoffFor(days, now);
  const deleted = {};
  for (const name of LARGE_LOG_COLLECTIONS) deleted[name] = (await db.collection(name).deleteMany({ _id: { $lt: cutoff } })).deletedCount;
  const record = { _id: `cleanup-${now.getTime()}`, at: now, days, deleted };
  await db.collection('backup_cleanups').insertOne(record);
  return record;
}

module.exports = { previewCleanup, runCleanup };
