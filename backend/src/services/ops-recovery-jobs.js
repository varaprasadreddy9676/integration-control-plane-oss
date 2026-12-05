'use strict';

const crypto = require('crypto');
const mongodb = require('../mongodb');
const { replayEvent } = require('../processor/retry-handler');
const { log } = require('../logger');
const { createMongoChangeWakeup } = require('./mongo-change-wakeup');

const COLLECTION = 'ops_recovery_jobs';
const LEASE_MS = 60 * 1000;
const MAX_ROWS = 10000;
const DEFAULT_RATE = 5;
const MAX_RATE = 100;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date();

function publicJob(job) {
  if (!job) return null;
  const { candidateIds, leaseUntil, ...safe } = job;
  return safe;
}

function createRecoveryJobs({ collection, claimsCollection, replay = replayEvent, wait = sleep, clock = now } = {}) {
  const getCollection = async () => collection || (await mongodb.getDbSafe()).collection(COLLECTION);
  let timer = null;
  let wakeup = null;
  let processing = false;

  async function create({ orgId, candidateIds, reason = 'Bulk recovery request', ratePerSecond = DEFAULT_RATE, integrationId = null }) {
    if (!Array.isArray(candidateIds) || candidateIds.length > MAX_ROWS) throw new Error('Recovery is capped at 10,000 deliveries per job');
    const rate = Number(ratePerSecond);
    if (!Number.isInteger(rate) || rate < 1 || rate > MAX_RATE) throw new Error(`ratePerSecond must be an integer from 1 to ${MAX_RATE}`);
    const createdAt = clock();
    const job = {
      _id: crypto.randomUUID(), orgId: Number(orgId), integrationId: integrationId || null,
      reason: String(reason).slice(0, 500), candidateIds: candidateIds.map(String),
      total: candidateIds.length, done: 0, failed: 0, skipped: 0, cursor: 0,
      status: candidateIds.length ? 'QUEUED' : 'COMPLETED', ratePerSecond: rate,
      createdAt, updatedAt: createdAt, finishedAt: candidateIds.length ? null : createdAt,
    };
    await (await getCollection()).insertOne(job);
    return publicJob(job);
  }

  async function get(jobId, orgId) {
    const job = await (await getCollection()).findOne({ _id: String(jobId), orgId: Number(orgId) });
    return publicJob(job);
  }

  async function cancel(jobId, orgId) {
    const at = clock();
    const result = await (await getCollection()).updateOne(
      { _id: String(jobId), orgId: Number(orgId), status: { $in: ['QUEUED', 'RUNNING'] } },
      { $set: { status: 'CANCELLED', cancelledAt: at, finishedAt: at, updatedAt: at }, $unset: { leaseUntil: 1 } }
    );
    return result.modifiedCount === 1;
  }

  async function claim(jobId) {
    const at = clock();
    const col = await getCollection();
    const filter = jobId
      ? { _id: String(jobId), $or: [{ status: 'QUEUED' }, { status: 'RUNNING', leaseUntil: { $lte: at } }] }
      : { $or: [{ status: 'QUEUED' }, { status: 'RUNNING', leaseUntil: { $lte: at } }] };
    const result = await col.findOneAndUpdate(filter, { $set: { status: 'RUNNING', leaseUntil: new Date(at.getTime() + LEASE_MS), updatedAt: at } }, { returnDocument: 'after' });
    return result?.value || (result && !Object.prototype.hasOwnProperty.call(result, 'value') ? result : null);
  }

  async function process(jobId, { maxItems = Infinity } = {}) {
    let job = await claim(jobId);
    if (!job) return null;
    const col = await getCollection();
    let processed = 0;
    for (let index = Number(job.cursor) || 0; index < job.candidateIds.length && processed < maxItems; index += 1) {
      const current = await col.findOne({ _id: job._id, orgId: job.orgId });
      if (!current || current.status === 'CANCELLED') return publicJob(current);
      const originalLogId = String(job.candidateIds[index]);
      const key = crypto.createHash('sha256').update(`${job.orgId}:${originalLogId}`).digest('hex');
      const at = clock();
      let result;
      try {
        // Tests and deployments use the same persistent idempotency collection.
        const claims = claimsCollection || (await mongodb.getDbSafe()).collection('ops_recover_replays');
        const claimed = await claims.updateOne(
          { _id: key, orgId: job.orgId, originalLogId, $or: [{ state: { $exists: false } }, { state: 'FAILED' }, { state: 'STARTED', leaseUntil: { $lte: at } }] },
          { $set: { state: 'STARTED', idempotencyKey: key, leaseUntil: new Date(at.getTime() + 10 * 60 * 1000), updatedAt: at }, $setOnInsert: { createdAt: at } },
          { upsert: true }
        ).catch((error) => { if (error.code === 11000) return { modifiedCount: 0, upsertedCount: 0 }; throw error; });
        if (!(claimed.modifiedCount || claimed.upsertedCount)) {
          result = 'skipped';
        } else {
          const outcome = await replay(originalLogId, job.orgId, { source: 'ops_recover', reason: job.reason, replayEventId: `recover_${key}` });
          const successful = Boolean(outcome && outcome.success);
          await claims.updateOne({ _id: key, state: 'STARTED' }, { $set: { state: successful ? 'REPLAYED' : 'FAILED', resultStatus: successful ? 'SUCCESS' : 'FAILED', updatedAt: clock() }, $unset: { leaseUntil: 1 } });
          result = successful ? 'done' : 'failed';
        }
      } catch (error) {
        result = 'failed';
        await (claimsCollection || (await mongodb.getDbSafe()).collection('ops_recover_replays')).updateOne(
          { _id: key, state: 'STARTED' },
          { $set: { state: 'FAILED', error: String(error.message).slice(0, 500), updatedAt: clock() }, $unset: { leaseUntil: 1 } }
        ).catch(() => {});
        log('warn', 'Bulk recovery delivery failed', { jobId: job._id, originalLogId, error: error.message });
      }
      const inc = { done: 1, ...(result === 'failed' ? { failed: 1 } : {}), ...(result === 'skipped' ? { skipped: 1 } : {}) };
      await col.updateOne({ _id: job._id, orgId: job.orgId, status: 'RUNNING' }, {
        $set: { cursor: index + 1, leaseUntil: new Date(clock().getTime() + LEASE_MS), updatedAt: clock() }, $inc: inc,
      });
      job = { ...job, cursor: index + 1, done: job.done + 1, failed: job.failed + (result === 'failed' ? 1 : 0), skipped: job.skipped + (result === 'skipped' ? 1 : 0) };
      processed += 1;
      if (index + 1 < job.candidateIds.length && processed < maxItems) await wait(Math.ceil(1000 / job.ratePerSecond));
    }
    const at = clock();
    if (job.cursor >= job.candidateIds.length) {
      await col.updateOne({ _id: job._id, orgId: job.orgId, status: 'RUNNING' }, { $set: { status: 'COMPLETED', finishedAt: at, updatedAt: at }, $unset: { leaseUntil: 1 } });
    } else {
      await col.updateOne({ _id: job._id, orgId: job.orgId, status: 'RUNNING' }, { $set: { status: 'QUEUED', updatedAt: at }, $unset: { leaseUntil: 1 } });
    }
    return get(job._id, job.orgId);
  }

  async function tick() {
    if (processing) return;
    processing = true;
    try {
      await process();
    } catch (error) {
      log('warn', 'Bulk recovery worker tick failed', { error: error.message });
    } finally {
      processing = false;
    }
  }

  return {
    create, get, cancel, process, tick,
    start() {
      if (!timer) {
        getCollection().then((col) => col.createIndex?.({ status: 1, leaseUntil: 1 }, { name: 'ops_recovery_claim_idx' })).catch((error) => log('warn', 'Could not index bulk recovery jobs', { error: error.message }));
        wakeup = createMongoChangeWakeup({ collection: COLLECTION, checkpointId: 'ops-recovery-jobs', pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] }, 'fullDocument.status': { $in: ['QUEUED', 'RUNNING'] } } }], onChange: tick });
        timer = wakeup;
        wakeup.start();
      }
    },
    stop() { if (wakeup) void wakeup.stop(); wakeup = null; timer = null; },
  };
}

const singleton = createRecoveryJobs();
module.exports = { ...singleton, createRecoveryJobs, COLLECTION, MAX_ROWS, MAX_RATE };
