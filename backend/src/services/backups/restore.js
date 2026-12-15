'use strict';

const crypto = require('crypto');
const { restoreArchive } = require('./archive');
const { acquireLock } = require('./lock');

const STAMP_LENGTH = 15; // YYYYMMDD-HHmmss
const stampOf = (name, kind) => name.slice(kind.length + 1, kind.length + 1 + STAMP_LENGTH);

/**
 * Files to restore, in order: newest baseline, log slices from then on (oldest first), newest state copy.
 * Slices made before the baseline are already inside it.
 */
function restorePlan(files) {
  const newestFirst = (kind) => files.filter((f) => f.name.startsWith(`${kind}-`)).sort((a, b) => (a.name < b.name ? 1 : -1));
  const baseline = newestFirst('baseline')[0];
  const slices = newestFirst('slice')
    .filter((f) => !baseline || stampOf(f.name, 'slice') >= stampOf(baseline.name, 'baseline'))
    .reverse();
  return [baseline, ...slices, newestFirst('state')[0]].filter(Boolean);
}

/**
 * Puts the newest backup set back, into a separate "preview" database or into the live one.
 * Existing documents are never overwritten or removed: a restore only adds what is missing.
 */
function createRestorer({ db, destination, now = () => new Date(), lock = acquireLock }) {
  async function run({ targetDb, targetName, live }) {
    const held = lock ? await lock(db, { now: now() }) : { release: async () => {} };
    if (!held) return { status: 'skipped', message: 'A backup or restore is already running' };
    const record = { _id: `restore-${now().getTime()}-${crypto.randomBytes(2).toString('hex')}`, startedAt: now(), target: targetName, live: Boolean(live), status: 'running', files: [] };
    await db.collection('backup_restores').insertOne(record);
    try {
      const plan = restorePlan(await destination.list());
      if (plan.length === 0) throw new Error('There are no backups to restore');
      for (const file of plan) {
        const docs = await restoreArchive(destination.get(file.name), targetDb);
        record.files.push({ name: file.name, docs });
      }
      record.status = 'ok';
    } catch (error) {
      record.status = 'failed';
      record.error = error.message;
    } finally {
      record.finishedAt = now();
      await db.collection('backup_restores').replaceOne({ _id: record._id }, record);
      await held.release();
    }
    return record;
  }
  return { run, plan: async () => restorePlan(await destination.list()) };
}

module.exports = { createRestorer, restorePlan };
