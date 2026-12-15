'use strict';

const crypto = require('crypto');
const { ObjectId } = require('bson');
const { createArchive, restoreArchive } = require('./archive');
const { acquireLock } = require('./lock');

// Collections that only ever grow and make up almost all of the size. They are saved as
// "recent slices" every night and as a full "baseline" once a month; everything else is
// small and saved in full every night.
const LARGE_LOG_COLLECTIONS = ['execution_logs', 'event_audit'];
// Bookkeeping of the backup feature itself is not part of a backup.
const NOT_BACKED_UP = ['backup_runs', 'backup_state'];
const OVERLAP_MS = 60 * 60 * 1000; // a slice starts an hour before the last one ended, to catch late updates
const BASELINE_EVERY_MS = 30 * 24 * 3600 * 1000;
const KEEP_BASELINES = 2;

function stamp(date) { return date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15); }
function fileName(kind, date) { return `${kind}-${stamp(date)}.icpbackup.gz`; }

function createRunner({ db, scratchDb, destination, settings, now = () => new Date(), lock = acquireLock }) {
  const state = () => db.collection('backup_state');

  async function highWater(collection) {
    const doc = await state().findOne({ _id: 'highWater' });
    return doc && Number.isFinite(doc[collection]) ? doc[collection] : null;
  }
  async function setHighWater(collection, ms) { await state().updateOne({ _id: 'highWater' }, { $set: { [collection]: ms } }, { upsert: true }); }

  async function checkPiece(name, sha256, written) {
    try {
      await scratchDb.dropDatabase();
      const source = destination.get(name);
      const hash = crypto.createHash('sha256');
      source.on('data', (chunk) => hash.update(chunk));
      const read = await restoreArchive(source, scratchDb, { createIndexes: false });
      if (hash.digest('hex') !== sha256) return { ok: false, message: 'The file read back from the destination is not the file that was written' };
      for (const [collection, count] of Object.entries(written)) {
        const restored = await scratchDb.collection(collection).countDocuments({});
        if ((read[collection] || 0) !== count || restored !== count) return { ok: false, message: `${collection}: saved ${count}, restored ${restored}` };
      }
      return { ok: true, message: 'Restored into a scratch database and the counts match' };
    } catch (error) {
      return { ok: false, message: `Could not restore it: ${error.message}` };
    } finally {
      await scratchDb.dropDatabase().catch(() => {});
    }
  }

  async function writePiece(kind, plan) {
    const name = fileName(kind, now());
    const { stream, counts } = createArchive(db, plan);
    const { bytes, sha256 } = await destination.put(name, stream);
    const item = { kind, name, bytes, sha256, docs: { ...counts } };
    if (settings.restoreCheck) item.check = await checkPiece(name, sha256, counts);
    return item;
  }

  const passed = (item) => !item.check || item.check.ok;

  async function prune(kind, keep) {
    const files = await destination.list(`${kind}-`);
    const removed = [];
    for (const file of files.slice(keep)) { await destination.remove(file.name); removed.push(file.name); }
    return removed;
  }

  async function needsBaseline(startMs) {
    const newest = (await destination.list('baseline-'))[0];
    if (!newest || startMs - new Date(newest.modifiedAt).getTime() > BASELINE_EVERY_MS) return true;
    for (const c of LARGE_LOG_COLLECTIONS) if ((await highWater(c)) === null) return true;
    return false;
  }

  async function execute(items) {
    const startMs = now().getTime();
    if (await needsBaseline(startMs)) {
      const item = await writePiece('baseline', LARGE_LOG_COLLECTIONS.map((collection) => ({ collection })));
      items.push(item);
      if (passed(item)) for (const c of LARGE_LOG_COLLECTIONS) await setHighWater(c, startMs - OVERLAP_MS);
    }

    const names = (await db.listCollections({ type: 'collection' }).toArray()).map((c) => c.name)
      .filter((n) => !LARGE_LOG_COLLECTIONS.includes(n) && !NOT_BACKED_UP.includes(n) && !n.startsWith('system.'));
    items.push(await writePiece('state', names.map((collection) => ({ collection }))));

    const sliceStart = now().getTime();
    const plan = [];
    for (const c of LARGE_LOG_COLLECTIONS) {
      const from = await highWater(c);
      if (from !== null) plan.push({ collection: c, query: { _id: { $gte: ObjectId.createFromTime(Math.floor(from / 1000)) } } });
    }
    const slice = await writePiece('slice', plan);
    items.push(slice);
    if (passed(slice)) for (const { collection } of plan) await setHighWater(collection, sliceStart - OVERLAP_MS);

    if (items.every(passed)) {
      const pruned = [
        ...await prune('state', settings.keepStateCopies),
        ...await prune('slice', settings.keepLogDays),
        ...await prune('baseline', KEEP_BASELINES),
      ];
      return pruned;
    }
    return [];
  }

  /** Runs one backup now. Returns the run record, or { status: 'skipped' } when another one is in progress. */
  async function run({ trigger = 'schedule' } = {}) {
    const held = lock ? await lock(db, { now: now() }) : { release: async () => {} };
    if (!held) return { status: 'skipped', message: 'A backup is already running' };
    const record = { _id: `run-${stamp(now())}-${crypto.randomBytes(2).toString('hex')}`, startedAt: now(), trigger, destination: destination.describe(), status: 'running', items: [] };
    await db.collection('backup_runs').insertOne(record);
    try {
      record.pruned = await execute(record.items);
      record.status = record.items.every(passed) ? 'ok' : 'warning';
    } catch (error) {
      record.status = 'failed';
      record.error = error.message;
    } finally {
      record.finishedAt = now();
      await db.collection('backup_runs').replaceOne({ _id: record._id }, record);
      await held.release();
    }
    return record;
  }

  return { run };
}

module.exports = { createRunner, LARGE_LOG_COLLECTIONS, fileName };
