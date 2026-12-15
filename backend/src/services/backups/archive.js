'use strict';

const readline = require('readline');
const zlib = require('zlib');
const { pipeline, Readable } = require('stream');
const { EJSON } = require('bson');

const FORMAT = 'icp-backup-v1';
const BATCH = 1000;
const DUPLICATE_KEY = 11000;

/**
 * One archive is a gzip stream of JSON lines (header, then per collection its indexes and documents).
 * It uses only the database driver, so nothing outside the app has to be installed.
 * `plan` is a list of { collection, query }. `counts` fills in as the stream is read.
 */
function createArchive(db, plan, { now = () => new Date() } = {}) {
  const counts = {};
  async function* lines() {
    yield `${JSON.stringify({ t: 'header', format: FORMAT, createdAt: now().toISOString() })}\n`;
    for (const { collection, query } of plan) {
      counts[collection] = 0;
      const coll = db.collection(collection);
      for (const index of await coll.indexes()) {
        if (index.name !== '_id_') yield `${EJSON.stringify({ t: 'index', c: collection, spec: index })}\n`;
      }
      for await (const doc of coll.find(query || {})) {
        counts[collection] += 1;
        yield `${EJSON.stringify({ t: 'doc', c: collection, d: doc })}\n`;
      }
    }
  }
  const gzip = zlib.createGzip();
  pipeline(Readable.from(lines()), gzip, (error) => { if (error) gzip.destroy(error); });
  return { stream: gzip, counts };
}

/**
 * Read an archive into `targetDb`. Documents that already exist are skipped (so overlapping slices
 * restore cleanly). Returns how many documents were read per collection.
 */
async function restoreArchive(stream, targetDb, { collectionPrefix = '', createIndexes = true } = {}) {
  const gunzip = zlib.createGunzip();
  stream.on('error', (error) => gunzip.destroy(error));
  const rl = readline.createInterface({ input: stream.pipe(gunzip), crlfDelay: Infinity });
  const read = {};
  const pending = {};
  let sawHeader = false;
  const flush = async (name) => {
    const batch = pending[name];
    if (!batch || batch.length === 0) return;
    pending[name] = [];
    try { await targetDb.collection(collectionPrefix + name).insertMany(batch, { ordered: false }); }
    catch (error) { if (error.code !== DUPLICATE_KEY && !(error.writeErrors || []).every((e) => e.code === DUPLICATE_KEY)) throw error; }
  };
  for await (const line of rl) {
    if (!line) continue;
    const entry = EJSON.parse(line);
    if (entry.t === 'header') {
      if (entry.format !== FORMAT) throw new Error(`Not a backup this version can read: ${entry.format}`);
      sawHeader = true;
    } else if (!sawHeader) {
      throw new Error('Backup file does not start with a header');
    } else if (entry.t === 'index') {
      if (!createIndexes) continue;
      const { key, v, ns, ...options } = entry.spec;
      try { await targetDb.collection(collectionPrefix + entry.c).createIndex(key, options); }
      catch (error) { if (error.code !== 85 && error.code !== 86) throw error; }
    } else if (entry.t === 'doc') {
      read[entry.c] = (read[entry.c] || 0) + 1;
      (pending[entry.c] ||= []).push(entry.d);
      if (pending[entry.c].length >= BATCH) await flush(entry.c);
    }
  }
  for (const name of Object.keys(pending)) await flush(name);
  if (!sawHeader) throw new Error('Backup file is empty');
  return read;
}

module.exports = { createArchive, restoreArchive, FORMAT };
