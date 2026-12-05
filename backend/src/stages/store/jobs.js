'use strict';

/**
 * stage_jobs: the deferred stages of a delivery (after_delivery checks,
 * on_failure), generalizing delivery_follow_ups. One job per logical key
 * (orgId, deliveryId, stageId, trigger, failureSeq); the job advances through its
 * checks (seq) itself.
 *
 * Execution is at least once. The commit point is this document:
 *   claim     state PENDING -> RUNNING with a fresh lease token and the
 *             claimedDefinitionHash (a RUNNING job whose lease ran out can be
 *             claimed again: its worker is presumed dead)
 *   commit    one conditional update matching _id, state RUNNING, the lease token
 *             and claimedDefinitionHash sets the next state and stores the masked
 *             run record in `projection`; a stale worker's commit matches nothing
 *   project   the run is projected (store/index.js projectRun), then `projection`
 *             is cleared; the repair worker re-projects any job still holding one
 *
 * Raw execution inputs (`input`: the accepted response and context) live only
 * here, are never returned by an API, and are removed when the job ends.
 */

const crypto = require('crypto');
const mongodb = require('../../mongodb');

const COLLECTION = 'stage_jobs';
const LEASE_MS = 3 * 60 * 1000; // > the longest deferred stage (60 s) with room; no renewal needed
const KEEP_FINISHED_DAYS = 30;
const DAY_MS = 24 * 3600 * 1000;

const FINAL_STATES = ['COMPLETED', 'FAILED', 'DEAD', 'CANCELLED', 'EXPIRED'];

const collection = async () => (await mongodb.getDbSafe()).collection(COLLECTION);
const unwrap = (result) => (result && Object.prototype.hasOwnProperty.call(result, 'value') ? result.value : result);

/**
 * Create the job for an intent unless it exists (same logical key). Resolves to
 * { created, job }.
 */
async function createJob(job) {
  const col = await collection();
  const key = {
    orgId: job.orgId,
    deliveryId: String(job.deliveryId),
    stageId: job.stageId,
    trigger: job.trigger,
    failureSeq: job.failureSeq || 0,
  };
  if (job.logicalDeliveryKey) key.logicalDeliveryKey = String(job.logicalDeliveryKey);
  const now = new Date();
  const doc = {
    ...key,
    integrationId: job.integrationId,
    integrationRevision: job.integrationRevision || null,
    integrationVersionMode: job.integrationVersionMode || null,
    definitionHash: job.definitionHash,
    // A job handed over from the old follow-up starts where it was (see migration/).
    state: job.state || 'PENDING',
    seq: job.seq || 1,
    executionAttempt: 1,
    checksDone: job.checksDone || 0,
    lastStatus: job.lastStatus || null,
    ...(job.shadow ? { shadow: true, compared: false } : {}),
    nextRunAt: job.firstRunAt,
    acceptedAt: job.acceptedAt,
    input: job.input,
    traceId: job.traceId || null,
    chainStageIds: job.chainStageIds || null,
    chainStages: job.chainStages || null,
    chainIndex: 0,
    chainOutputs: {},
    waitUntilAt: null,
    lease: null,
    claimedDefinitionHash: null,
    createdAt: now,
    updatedAt: now,
    // Kept until well after the last possible check; reset when the job ends.
    purgeAt: new Date((job.lastRunBy || job.firstRunAt).getTime() + KEEP_FINISHED_DAYS * DAY_MS),
  };
  try {
    const result = await col.updateOne(key, { $setOnInsert: doc }, { upsert: true });
    return { created: result.upsertedCount === 1 };
  } catch (error) {
    if (error.code === 11000) return { created: false };
    throw error;
  }
}

/**
 * Claim the next due job (oldest due first), skipping `excludeOrgs`. Resolves to
 * the claimed job (with its lease token) or null.
 */
async function claimDue({ now = new Date(), excludeOrgs = [] } = {}) {
  const col = await collection();
  const token = crypto.randomBytes(12).toString('hex');
  const due = {
    holdPaused: { $ne: true },
    $or: [
      { state: 'PENDING', nextRunAt: { $lte: now } },
      { state: 'RUNNING', 'lease.until': { $lt: now } }, // its worker died
    ],
  };
  if (excludeOrgs.length) due.orgId = { $nin: excludeOrgs };
  const claimed = unwrap(
    await col.findOneAndUpdate(
      due,
      [
        {
          $set: {
            // A reclaimed job is another execution of the same check.
            executionAttempt: { $cond: [{ $eq: ['$state', 'RUNNING'] }, { $add: ['$executionAttempt', 1] }, '$executionAttempt'] },
            state: 'RUNNING',
            lease: { token, until: new Date(now.getTime() + LEASE_MS) },
            claimedDefinitionHash: '$definitionHash',
            updatedAt: now,
          },
        },
      ],
      { sort: { nextRunAt: 1 }, returnDocument: 'after' }
    )
  );
  return claimed || null;
}

/**
 * The fenced commit: applies `update` ($set fields) only if `job` is still held
 * with this lease and definition. Resolves to { committed }.
 */
async function commit(job, set, unset = {}) {
  const col = await collection();
  const update = { $set: { ...set, updatedAt: new Date() } };
  if (Object.keys(unset).length) update.$unset = unset;
  const result = await col.updateOne(
    { _id: job._id, state: 'RUNNING', 'lease.token': job.lease.token, claimedDefinitionHash: job.claimedDefinitionHash },
    update
  );
  return { committed: result.modifiedCount === 1 };
}

async function clearProjection(jobId, runId) {
  const col = await collection();
  await col.updateOne({ _id: jobId, 'projection.runId': runId }, { $unset: { projection: 1 } });
}

async function unfinalizedChains({ limit = 100 } = {}) {
  const col = await collection();
  return col.find({ state: 'COMPLETED', chainStageIds: { $exists: true }, chainFinalizedAt: { $exists: false } }).limit(limit).toArray();
}

async function markChainFinalized(jobId, at = new Date()) {
  const col = await collection();
  return col.updateOne({ _id: jobId, state: 'COMPLETED', chainFinalizedAt: { $exists: false } }, { $set: { chainFinalizedAt: at, updatedAt: at } });
}

/** Jobs whose committed run was not projected yet (a crash right after the commit). */
async function findUnprojected({ limit = 100, olderThan = new Date(Date.now() - 30000) } = {}) {
  const col = await collection();
  return col.find({ projection: { $exists: true }, updatedAt: { $lt: olderThan } }).limit(limit).toArray();
}

const pendingOf = (orgId, integrationId, stageId) => ({
  orgId,
  integrationId: String(integrationId),
  ...(stageId ? { stageId } : {}),
});

/** Disabling a stage or integration pauses its pending work (not marked complete). */
async function pauseJobs(orgId, integrationId, stageId) {
  const col = await collection();
  const result = await col.updateMany(
    { ...pendingOf(orgId, integrationId, stageId), state: 'PENDING' },
    { $set: { state: 'PAUSED', pausedAt: new Date(), updatedAt: new Date() } }
  );
  return result.modifiedCount;
}

async function holdJobs(orgId, integrationId, now = new Date()) {
  const col = await collection();
  const result = await col.updateMany({ ...pendingOf(orgId, integrationId), state: { $in: ['PENDING', 'RUNNING'] } }, { $set: { holdPaused: true, heldAt: now, updatedAt: now } });
  return result.modifiedCount;
}

async function resumeHeldJobs(orgId, integrationId, now = new Date(), ratePerSecond = 5) {
  const col = await collection();
  const rows = await col.find({ ...pendingOf(orgId, integrationId), state: { $in: ['PENDING', 'RUNNING'] }, holdPaused: true }).sort({ nextRunAt: 1, createdAt: 1, _id: 1 }).toArray();
  let resumed = 0;
  for (const [index, row] of rows.entries()) {
    const staleRunning = row.state === 'RUNNING' && (!row.lease || row.lease.until <= now);
    const schedule = row.state === 'PENDING' || staleRunning;
    const nextRunAt = new Date(now.getTime() + Math.ceil(index * 1000 / ratePerSecond));
    const update = { $set: { ...(schedule ? { state: 'PENDING', nextRunAt, resumedAt: now } : {}), updatedAt: now }, $unset: { heldAt: 1, holdPaused: 1 } };
    if (staleRunning) update.$unset.lease = 1;
    const result = await col.updateOne({ _id: row._id, state: row.state, holdPaused: true }, update);
    resumed += result.modifiedCount;
  }
  return resumed;
}

/** Resuming runs the next eligible check now; missed slots are not caught up (see schedule.js). */
async function resumeJobs(orgId, integrationId, stageId, now = new Date(), ratePerSecond = 0) {
  const col = await collection();
  if (ratePerSecond > 0) {
    const rows = await col.find({ ...pendingOf(orgId, integrationId, stageId), state: 'PAUSED' }).sort({ nextRunAt: 1, createdAt: 1, _id: 1 }).toArray();
    let resumed = 0;
    for (const [index, row] of rows.entries()) {
      const nextRunAt = new Date(now.getTime() + Math.ceil(index * 1000 / ratePerSecond));
      const result = await col.updateOne({ _id: row._id, state: 'PAUSED' }, { $set: { state: 'PENDING', nextRunAt, resumedAt: now, updatedAt: now }, $unset: { pausedAt: 1 } });
      resumed += result.modifiedCount;
    }
    return resumed;
  }
  const result = await col.updateMany(
    { ...pendingOf(orgId, integrationId, stageId), state: 'PAUSED' },
    { $set: { state: 'PENDING', nextRunAt: now, resumedAt: now, updatedAt: now }, $unset: { pausedAt: 1 } }
  );
  return result.modifiedCount;
}

/** Deleting a stage cancels its pending work; history (stage_runs) is kept. */
async function cancelJobs(orgId, integrationId, stageId) {
  const col = await collection();
  const now = new Date();
  const result = await col.updateMany(
    { ...pendingOf(orgId, integrationId, stageId), state: { $in: ['PENDING', 'PAUSED', 'HELD', 'HANDOVER'] } },
    { $set: { state: 'CANCELLED', input: null, finishedAt: now, updatedAt: now, purgeAt: new Date(now.getTime() + KEEP_FINISHED_DAYS * DAY_MS) } }
  );
  await require('../waiters').cancelForStage(orgId, integrationId, stageId, now);
  return result.modifiedCount;
}

/**
 * Re-pin: move a stage's unclaimed pending jobs to its current definition, so a
 * fixed script reaches work already scheduled. A re-pin racing a claim loses (the
 * filter requires PENDING with no lease); keys and idempotency keys are unchanged.
 */
async function repinJobs(orgId, integrationId, stageId, definitionHash) {
  const col = await collection();
  const result = await col.updateMany(
    { ...pendingOf(orgId, integrationId, stageId), state: { $in: ['PENDING', 'PAUSED'] }, lease: null, definitionHash: { $ne: definitionHash } },
    { $set: { definitionHash, repinnedAt: new Date(), updatedAt: new Date() } }
  );
  return result.modifiedCount;
}

/** The stages that have paused work, as { orgId, integrationId, stageId } (small: paused jobs only). */
async function pausedGroups({ limit = 50 } = {}) {
  const col = await collection();
  const rows = await col
    .aggregate([
      { $match: { state: 'PAUSED' } },
      { $group: { _id: { orgId: '$orgId', integrationId: '$integrationId', stageId: '$stageId' } } },
      { $limit: limit },
    ])
    .toArray();
  return rows.map((row) => row._id);
}

async function hasPausedChain(orgId, integrationId, stageId) {
  const col = await collection();
  return Boolean(await col.findOne({ ...pendingOf(orgId, integrationId, stageId), state: 'PAUSED', chainStageIds: { $exists: true } }, { projection: { _id: 1 } }));
}

/** Counts by state for a stage (console). */
async function countByState(orgId, integrationId, stageId) {
  const col = await collection();
  const rows = await col
    .aggregate([{ $match: pendingOf(orgId, integrationId, stageId) }, { $group: { _id: '$state', count: { $sum: 1 } } }])
    .toArray();
  return Object.fromEntries(rows.map((row) => [row._id, row.count]));
}

/**
 * Unfinished scheduled work of an integration grouped by stage, state and pinned
 * definition, as [{ stageId, state, definitionHash, count }] (what a save would
 * leave behind, edit, pause or cancel). Running jobs are not included: they hold
 * the definition they claimed.
 */
async function hashCounts(orgId, integrationId) {
  const col = await collection();
  const rows = await col
    .aggregate([
      { $match: { ...pendingOf(orgId, integrationId), state: { $in: ['PENDING', 'PAUSED', 'HANDOVER'] } } },
      { $group: { _id: { stageId: '$stageId', state: '$state', definitionHash: '$definitionHash' }, count: { $sum: 1 } } },
    ])
    .toArray();
  return rows.map((row) => ({ ...row._id, count: row.count }));
}

async function ensureJobIndexes(db, safeCreateIndexes = (col, specs) => col.createIndexes(specs)) {
  await safeCreateIndexes(db.collection(COLLECTION), [
    { key: { orgId: 1, deliveryId: 1, stageId: 1, trigger: 1, failureSeq: 1 }, unique: true, name: 'logical_key_unique' },
    { key: { orgId: 1, logicalDeliveryKey: 1, stageId: 1, trigger: 1, failureSeq: 1 }, unique: true, name: 'stable_delivery_key_unique', partialFilterExpression: { logicalDeliveryKey: { $exists: true } } },
    { key: { state: 1, nextRunAt: 1 }, name: 'state_next_run_idx' },
    { key: { 'lease.until': 1 }, name: 'lease_until_idx', partialFilterExpression: { state: 'RUNNING' } },
    { key: { orgId: 1, integrationId: 1, stageId: 1 }, name: 'paused_idx', partialFilterExpression: { state: 'PAUSED' } },
    { key: { orgId: 1, integrationId: 1, stageId: 1, state: 1 }, name: 'org_integration_stage_state_idx' },
    { key: { updatedAt: 1 }, name: 'unprojected_idx', partialFilterExpression: { projection: { $exists: true } } },
    { key: { purgeAt: 1 }, expireAfterSeconds: 0, name: 'purge_ttl_idx' },
    { key: { state: 1, updatedAt: 1 }, name: 'shadow_uncompared_idx', partialFilterExpression: { shadow: true, compared: false } },
  ]);
}

/**
 * The next moment a job becomes claimable: the earliest future run time of a waiting job, or the earliest
 * lease expiry of a running one (its worker may have died). Null when nothing is waiting.
 */
async function nextDueAt({ now = new Date() } = {}) {
  const col = await collection();
  const [pending] = await col
    .find({ state: 'PENDING', holdPaused: { $ne: true }, nextRunAt: { $gt: now } }, { projection: { nextRunAt: 1 } })
    .sort({ nextRunAt: 1 })
    .limit(1)
    .toArray();
  const [leased] = await col
    .find({ state: 'RUNNING', 'lease.until': { $gt: now } }, { projection: { lease: 1 } })
    .sort({ 'lease.until': 1 })
    .limit(1)
    .toArray();
  const times = [pending?.nextRunAt, leased?.lease?.until].filter(Boolean).map((value) => new Date(value).getTime());
  return times.length ? new Date(Math.min(...times)) : null;
}

module.exports = {
  createJob,
  claimDue,
  nextDueAt,
  commit,
  clearProjection,
  unfinalizedChains,
  markChainFinalized,
  findUnprojected,
  pauseJobs,
  holdJobs,
  resumeHeldJobs,
  resumeJobs,
  cancelJobs,
  repinJobs,
  pausedGroups,
  hasPausedChain,
  countByState,
  hashCounts,
  ensureJobIndexes,
  FINAL_STATES,
  LEASE_MS,
  KEEP_FINISHED_DAYS,
  COLLECTION,
};
