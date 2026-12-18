'use strict';

/**
 * Background operations (issue #39): one record for everything that runs after a request returns or takes
 * long enough to leave the screen: exports, imports, bulk operations, manual job runs, publishing and
 * held-event releases.
 *
 * A record says what was asked and by whom, how far it got, and how it ended. It lives in the database, so
 * it survives a reload and a restart. A browser request that is still waiting is never a finished job: a
 * synchronous operation is `running` until its work returns, and a record that stops moving is shown as
 * `outcome_unknown`, not as completed.
 */

const crypto = require('crypto');
const mongodb = require('../mongodb');
const { log } = require('../logger');

const COLLECTION = 'operations';
const KINDS = ['export', 'import', 'bulk', 'job_run', 'publish', 'held_release'];
const STATES = ['requested', 'running', 'completed', 'partially_completed', 'failed', 'cancelled', 'not_started', 'outcome_unknown'];
const ACTIVE = ['requested', 'running'];
const KEEP_MS = 7 * 24 * 3600 * 1000;
// A running operation that has not reported progress for this long is no longer known to be running.
const STALE_MS = 15 * 60 * 1000;

const cancellers = new Map();
const sources = new Map();

const defaultClock = () => new Date();
const collection = async () => (await mongodb.getDbSafe()).collection(COLLECTION);

/**
 * Recording is bookkeeping: it must never make the work it describes fail. Errors are logged and swallowed.
 */
async function safely(label, work) {
  try {
    return await work();
  } catch (error) {
    log('warn', `Could not record operation (${label})`, { error: error.message });
    return null;
  }
}

const present = (row) => row && ({
  id: row._id, kind: row.kind, scope: row.scope || {}, requestedBy: row.requestedBy || null, state: row.state,
  progress: { done: row.done ?? null, total: row.total ?? null },
  message: row.message || null, resultLink: row.resultLink || null, cancellable: ACTIVE.includes(row.state) && cancellers.has(row.kind),
  createdAt: row.createdAt, startedAt: row.startedAt || null, finishedAt: row.finishedAt || null, expiresAt: row.expiresAt || null,
});

/** Start recording an operation. `id` may be the source job's own id, so the two can be matched. */
function start({ id, orgId, kind, scope = {}, requestedBy = null, total = null, resultLink = null, state = 'requested', clock = defaultClock }) {
  if (!KINDS.includes(kind)) throw new Error(`Unknown operation kind: ${kind}`);
  if (!STATES.includes(state)) throw new Error(`Unknown operation state: ${state}`);
  const at = clock();
  const row = {
    _id: id ? String(id) : `op_${crypto.randomUUID()}`, orgId: Number(orgId), kind, scope, requestedBy: requestedBy ? String(requestedBy) : null,
    state, done: 0, total: total === null ? null : Number(total), message: null, resultLink,
    createdAt: at, startedAt: state === 'running' ? at : null, finishedAt: null, updatedAt: at, expiresAt: new Date(at.getTime() + KEEP_MS),
  };
  return safely('start', async () => {
    await (await collection()).updateOne({ _id: row._id, orgId: row.orgId }, { $setOnInsert: row }, { upsert: true });
    return present(row);
  }).then((result) => result || present(row));
}

/** Progress or state change while it runs. */
const update = (id, orgId, patch = {}, { clock = defaultClock } = {}) => safely('update', async () => {
  const at = clock();
  const set = { updatedAt: at };
  if (patch.state) {
    if (!STATES.includes(patch.state)) throw new Error(`Unknown operation state: ${patch.state}`);
    set.state = patch.state;
    if (patch.state === 'running') set.startedAt = at;
  }
  for (const key of ['done', 'total', 'message', 'resultLink']) if (patch[key] !== undefined) set[key] = patch[key];
  // A finished operation is never moved back to running.
  await (await collection()).updateOne({ _id: String(id), orgId: Number(orgId), state: { $in: ACTIVE } }, { $set: set });
});

/** How it ended. */
const finish = (id, orgId, state, patch = {}, { clock = defaultClock } = {}) => safely('finish', async () => {
  if (!STATES.includes(state) || ACTIVE.includes(state)) throw new Error(`Not a final state: ${state}`);
  const at = clock();
  const set = { state, finishedAt: at, updatedAt: at, expiresAt: new Date(at.getTime() + KEEP_MS) };
  for (const key of ['done', 'total', 'message', 'resultLink']) if (patch[key] !== undefined) set[key] = patch[key];
  await (await collection()).updateOne({ _id: String(id), orgId: Number(orgId), state: { $in: ACTIVE } }, { $set: set });
});

/** Operations that stopped moving are no longer "running": we do not know how they ended. */
async function markStale(orgId, { clock = defaultClock } = {}) {
  const at = clock();
  await (await collection()).updateMany(
    { orgId: Number(orgId), state: { $in: ACTIVE }, updatedAt: { $lte: new Date(at.getTime() - STALE_MS) } },
    { $set: { state: 'outcome_unknown', message: 'This stopped reporting progress, so we do not know how it ended.', finishedAt: at, updatedAt: at, expiresAt: new Date(at.getTime() + KEEP_MS) } }
  );
}

/**
 * A kind whose work has its own job record (exports, held-event releases) says how to read it. While an
 * operation is active, the list asks the source what it says now, so the centre never shows a job as
 * running after the job has ended, and never needs the browser to poll.
 * `read(row)` returns { state, done, total, message, resultLink } or null when the job cannot be found.
 */
const registerSource = (kind, read) => sources.set(kind, read);

async function syncFromSources(orgId, { clock = defaultClock } = {}) {
  const col = await collection();
  const active = await col.find({ orgId: Number(orgId), state: { $in: ACTIVE } }).limit(100).toArray();
  for (const row of active) {
    const read = sources.get(row.kind);
    if (!read) continue;
    let seen = null;
    try { seen = await read(row); } catch (error) { log('warn', 'Could not read a background job', { kind: row.kind, error: error.message }); }
    if (!seen) continue;
    const { state, ...rest } = seen;
    if (state && !ACTIVE.includes(state)) await finish(row._id, orgId, state, rest, { clock });
    else await update(row._id, orgId, { ...rest, ...(state && state !== row.state ? { state } : {}) }, { clock });
  }
}

/**
 * What the activity centre shows: running operations first, then recent ones. People see their own; those
 * who may read operations (`seeAll`) see the whole organization's.
 */
async function list({ orgId, userId, seeAll = false, limit = 30, clock = defaultClock }) {
  await safely('job sync', () => syncFromSources(orgId, { clock }));
  await safely('stale sweep', () => markStale(orgId, { clock }));
  const filter = { orgId: Number(orgId), ...(seeAll ? {} : { requestedBy: String(userId) }) };
  const rows = await (await collection()).find(filter).sort({ createdAt: -1 }).limit(Math.min(Math.max(Number(limit) || 30, 1), 100)).toArray();
  const running = rows.filter((r) => ACTIVE.includes(r.state));
  const recent = rows.filter((r) => !ACTIVE.includes(r.state));
  return { running: running.map(present), recent: recent.map(present) };
}

async function get({ orgId, userId, seeAll = false, id }) {
  const row = await (await collection()).findOne({ _id: String(id), orgId: Number(orgId) });
  if (!row || (!seeAll && row.requestedBy !== String(userId))) return null;
  return present(row);
}

/** A kind registers how it is cancelled; kinds that cannot be cancelled are not registered. */
const registerCanceller = (kind, fn) => cancellers.set(kind, fn);

/**
 * Cancel an operation that is still active, and say what was already done. Never claims to undo work.
 */
async function cancel({ orgId, userId, seeAll = false, id }) {
  const row = await (await collection()).findOne({ _id: String(id), orgId: Number(orgId) });
  if (!row || (!seeAll && row.requestedBy !== String(userId))) return { found: false };
  if (!ACTIVE.includes(row.state)) return { found: true, cancelled: false, reason: 'ALREADY_FINISHED', operation: present(row) };
  const canceller = cancellers.get(row.kind);
  if (!canceller) return { found: true, cancelled: false, reason: 'NOT_CANCELLABLE', operation: present(row) };
  const outcome = await canceller(row);
  const done = outcome && Number.isFinite(outcome.done) ? outcome.done : row.done;
  await finish(row._id, orgId, 'cancelled', {
    done, message: `Cancelled after ${done ?? 0}${row.total != null ? ` of ${row.total}` : ''}. Work already done is not undone.`,
  });
  return { found: true, cancelled: true, done, total: row.total ?? null, operation: present(await (await collection()).findOne({ _id: row._id })) };
}

/** Does this job already have a run that has not finished? */
async function activeFor({ orgId, kind, key, value }) {
  return (await collection()).findOne({ orgId: Number(orgId), kind, [`scope.${key}`]: String(value), state: { $in: ACTIVE } });
}

/**
 * Wrap work that runs inside a request (bulk and import). It is `running` until the work returns, then
 * `completed`, `partially_completed` (the work says some items failed) or `failed`.
 */
async function track({ orgId, kind, scope, requestedBy, total = null }, work) {
  const op = await start({ orgId, kind, scope, requestedBy, total, state: 'running' });
  try {
    const result = await work(op);
    const summary = (result && result.operationSummary) || {};
    const failed = Number(summary.failed) || 0;
    const done = summary.done;
    const state = failed > 0 && done > 0 ? 'partially_completed' : failed > 0 ? 'failed' : 'completed';
    await finish(op.id, orgId, state, { done, total: summary.total ?? total, message: failed ? `${failed} failed` : null, resultLink: summary.resultLink });
    return result;
  } catch (error) {
    await finish(op.id, orgId, 'failed', { message: String(error.message || 'Failed').slice(0, 200) });
    throw error;
  }
}

async function ensureIndexes(db, safeCreateIndexes = (col, specs) => col.createIndexes(specs)) {
  await safeCreateIndexes(db.collection(COLLECTION), [
    { key: { orgId: 1, createdAt: -1 }, name: 'org_created_idx' },
    { key: { orgId: 1, kind: 1, 'scope.jobId': 1, state: 1 }, name: 'org_kind_job_state_idx' },
    { key: { expiresAt: 1 }, expireAfterSeconds: 0, name: 'expires_ttl_idx' },
  ]);
}

module.exports = { COLLECTION, KINDS, STATES, STALE_MS, start, update, finish, list, get, cancel, activeFor, track, registerCanceller, registerSource, markStale, ensureIndexes };
