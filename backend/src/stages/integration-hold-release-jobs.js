'use strict';

const crypto = require('crypto');
const mongodb = require('../mongodb');
const { log } = require('../logger');
const { createMongoChangeWakeup } = require('../services/mongo-change-wakeup');

const JOBS = 'integration_hold_release_jobs';
const HELD = 'integration_held_events';
const MAX_ROWS = 10000;
const JOB_LEASE_MS = 3 * 60 * 1000;
const HOLD_LEASE_MS = 5 * 60 * 1000;
const ROW_LEASE_MS = 3 * 60 * 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date();

function publicJob(job) {
  if (!job) return null;
  const { candidateIds, lockToken, leaseUntil, ...safe } = job;
  return safe;
}

function unwrapped(result) {
  return result && Object.prototype.hasOwnProperty.call(result, 'value') ? result.value : result;
}

function createHoldReleaseJobs({ jobsCollection, heldCollection, integrationsCollection, deliver, loadIntegration, resumeStageJobs, wait = sleep, clock = now } = {}) {
  const collection = async (explicit, name) => explicit || (await mongodb.getDbSafe()).collection(name);
  let timer = null;
  let wakeup = null;
  let processing = false;

  async function create({ orgId, integration, ratePerSecond = 5 }) {
    const org = Number(orgId);
    const integrationId = String(integration.id || integration._id);
    const rate = Number(ratePerSecond);
    if (!Number.isInteger(rate) || rate < 1 || rate > 100) throw new Error('ratePerSecond must be an integer from 1 to 100');
    // Events past their time to live are not sent.
    await require('./integration-hold').expireDue(org, integrationId, clock);
    const held = await (await collection(heldCollection, HELD)).find({
      orgId: org, integrationId,
      $or: [{ state: 'HELD' }, { state: 'RELEASING', 'lease.until': { $lte: clock() } }],
    }).sort({ sequence: 1, _id: 1 }).limit(MAX_ROWS + 1).toArray();
    if (held.length > MAX_ROWS) throw new Error('Resume is capped at 10,000 held deliveries per job');

    const at = clock();
    const lockToken = crypto.randomBytes(12).toString('hex');
    const id = mongodb.toObjectId(integrationId);
    const locked = unwrapped(await (await collection(integrationsCollection, 'integration_configs')).findOneAndUpdate(
      { _id: id, orgId: org, $or: [{ 'holdRelease.until': { $lte: at } }, { holdRelease: { $exists: false } }] },
      { $set: { holdRelease: { owner: lockToken, until: new Date(at.getTime() + HOLD_LEASE_MS) }, updatedAt: at } },
      { returnDocument: 'after' }
    ));
    if (!locked) return { locked: false, job: null };

    const job = {
      _id: crypto.randomUUID(), orgId: org, integrationId, candidateIds: held.map((row) => String(row._id)),
      lockToken, ratePerSecond: rate, total: held.length, done: 0, released: 0, failed: 0, skipped: 0, cursor: 0,
      status: 'QUEUED', createdAt: at, updatedAt: at, finishedAt: null,
    };
    try {
      await (await collection(jobsCollection, JOBS)).insertOne(job);
    } catch (error) {
      await releaseIntegrationLock(org, integrationId, lockToken, false);
      throw error;
    }
    return { locked: true, job: publicJob(job) };
  }

  async function get(jobId, orgId, integrationId) {
    const job = await (await collection(jobsCollection, JOBS)).findOne({
      _id: String(jobId), orgId: Number(orgId), integrationId: String(integrationId),
    });
    return publicJob(job);
  }

  async function cancel(jobId, orgId, integrationId) {
    const at = clock();
    const job = await (await collection(jobsCollection, JOBS)).findOne({
      _id: String(jobId), orgId: Number(orgId), integrationId: String(integrationId), status: { $in: ['QUEUED', 'RUNNING'] },
    });
    if (!job) return false;
    const result = await (await collection(jobsCollection, JOBS)).updateOne(
      { _id: String(jobId), orgId: Number(orgId), integrationId: String(integrationId), status: { $in: ['QUEUED', 'RUNNING'] } },
      { $set: { status: 'CANCELLED', cancelledAt: at, updatedAt: at, finishedAt: at }, $unset: { leaseUntil: 1 } }
    );
    if (result.modifiedCount === 1 && (job.status === 'QUEUED' || !job.leaseUntil || job.leaseUntil <= at)) {
      await releaseIntegrationLock(job.orgId, job.integrationId, job.lockToken, false);
    }
    return result.modifiedCount === 1;
  }

  async function claim(jobId) {
    const at = clock();
    const filter = jobId
      ? { _id: String(jobId), $or: [{ status: 'QUEUED' }, { status: 'RUNNING', leaseUntil: { $lte: at } }] }
      : { $or: [{ status: 'QUEUED' }, { status: 'RUNNING', leaseUntil: { $lte: at } }] };
    const result = await (await collection(jobsCollection, JOBS)).findOneAndUpdate(
      filter,
      { $set: { status: 'RUNNING', leaseUntil: new Date(at.getTime() + JOB_LEASE_MS), updatedAt: at } },
      { sort: { createdAt: 1 }, returnDocument: 'after' }
    );
    return unwrapped(result) || null;
  }

  async function releaseIntegrationLock(orgId, integrationId, lockToken, unpause) {
    const update = { $unset: { holdRelease: 1 }, $set: { updatedAt: clock() } };
    if (unpause) update.$set.holdPaused = false;
    return (await collection(integrationsCollection, 'integration_configs')).updateOne(
      { _id: mongodb.toObjectId(integrationId), orgId: Number(orgId), 'holdRelease.owner': lockToken }, update
    );
  }

  async function finish(job, status = 'COMPLETED') {
    const at = clock();
    await (await collection(jobsCollection, JOBS)).updateOne(
      { _id: job._id, orgId: job.orgId, status: { $in: ['RUNNING', 'CANCELLED'] } },
      { $set: { status, finishedAt: at, updatedAt: at }, $unset: { leaseUntil: 1 } }
    );
    await releaseIntegrationLock(job.orgId, job.integrationId, job.lockToken, status === 'COMPLETED');
    if (status === 'COMPLETED') {
      const resume = resumeStageJobs || require('./store/jobs').resumeHeldJobs;
      await resume(job.orgId, job.integrationId, at, job.ratePerSecond);
    }
    return get(job._id, job.orgId, job.integrationId);
  }

  async function process(jobId, { maxItems = Infinity } = {}) {
    let job = await claim(jobId);
    if (!job) return null;
    const jobs = await collection(jobsCollection, JOBS);
    const heldRows = await collection(heldCollection, HELD);
    let processed = 0;
    try {
      while (job.cursor < job.candidateIds.length && processed < maxItems) {
        const current = await jobs.findOne({ _id: job._id, orgId: job.orgId });
        if (!current || current.status === 'CANCELLED') return finish(job, 'CANCELLED');
        const at = clock();
        const lock = await (await collection(integrationsCollection, 'integration_configs')).updateOne(
          { _id: mongodb.toObjectId(job.integrationId), orgId: job.orgId, 'holdRelease.owner': job.lockToken },
          { $set: { 'holdRelease.until': new Date(at.getTime() + HOLD_LEASE_MS), updatedAt: at } }
        );
        if (!lock.matchedCount) {
          await jobs.updateOne({ _id: job._id, orgId: job.orgId, status: 'RUNNING' }, { $set: { status: 'CANCELLED', error: 'Integration resume lock was lost', updatedAt: at, finishedAt: at }, $unset: { leaseUntil: 1 } });
          return get(job._id, job.orgId, job.integrationId);
        }

        const heldId = String(job.candidateIds[job.cursor]);
        const rowLeaseUntil = new Date(at.getTime() + ROW_LEASE_MS);
        const held = unwrapped(await heldRows.findOneAndUpdate(
          { _id: heldId, orgId: job.orgId, integrationId: job.integrationId, $or: [{ state: 'HELD' }, { state: 'RELEASING', 'lease.until': { $lte: at } }] },
          { $set: { state: 'RELEASING', lease: { token: job.lockToken, until: rowLeaseUntil }, updatedAt: at } },
          { returnDocument: 'after' }
        ));

        let result = held ? 'failed' : 'skipped';
        if (held) {
          try {
            const integration = loadIntegration
              ? await loadIntegration(job.orgId, job.integrationId)
              : await require('../data').getOrgIntegration(job.orgId, job.integrationId);
            const deliverToIntegration = deliver || require('../processor/delivery-engine').deliverToIntegration;
            if (!integration) throw new Error('Integration no longer exists');
            const delivered = await deliverToIntegration(
              integration,
              { id: held.eventId || `held-${held._id}`, event_type: held.eventType, payload: held.payload, orgId: job.orgId },
              false, 0, null, null, true
            );
            const status = typeof delivered === 'string' ? delivered : delivered?.status;
            if (status === 'SUCCESS' || status === 'SKIPPED') {
              await heldRows.updateOne(
                { _id: held._id, state: 'RELEASING', 'lease.token': job.lockToken },
                { $set: { state: 'RELEASED', releasedAt: clock(), expiresAt: new Date(clock().getTime() + 90 * 24 * 3600 * 1000), updatedAt: clock() }, $unset: { lease: 1 } }
              );
              result = 'released';
            } else {
              await heldRows.updateOne(
                { _id: held._id, state: 'RELEASING', 'lease.token': job.lockToken },
                { $set: { state: 'HELD', lastError: `Release returned ${status || 'UNKNOWN'}`, updatedAt: clock() }, $unset: { lease: 1 } }
              );
            }
          } catch (error) {
            await heldRows.updateOne(
              { _id: held._id, state: 'RELEASING', 'lease.token': job.lockToken },
              { $set: { state: 'HELD', lastError: String(error.message).slice(0, 500), updatedAt: clock() }, $unset: { lease: 1 } }
            );
            log('warn', 'Held delivery release failed', { jobId: job._id, heldEventId: held._id, error: error.message });
          }
        }

        const nextCursor = job.cursor + 1;
        const inc = { done: 1, ...(result === 'released' ? { released: 1 } : {}), ...(result === 'failed' ? { failed: 1 } : {}), ...(result === 'skipped' ? { skipped: 1 } : {}) };
        await jobs.updateOne(
          { _id: job._id, orgId: job.orgId, status: 'RUNNING' },
          { $set: { cursor: nextCursor, leaseUntil: new Date(clock().getTime() + JOB_LEASE_MS), updatedAt: clock() }, $inc: inc }
        );
        job = { ...job, cursor: nextCursor, done: job.done + 1, released: job.released + (result === 'released' ? 1 : 0), failed: job.failed + (result === 'failed' ? 1 : 0), skipped: job.skipped + (result === 'skipped' ? 1 : 0) };
        processed += 1;
        if (job.cursor < job.candidateIds.length && processed < maxItems) await wait(Math.ceil(1000 / job.ratePerSecond));
      }
      const latest = await jobs.findOne({ _id: job._id, orgId: job.orgId });
      if (latest?.status === 'CANCELLED') return finish(job, 'CANCELLED');
      if (job.cursor >= job.candidateIds.length) return finish(job, 'COMPLETED');
      await jobs.updateOne({ _id: job._id, orgId: job.orgId, status: 'RUNNING' }, { $set: { status: 'QUEUED', updatedAt: clock() }, $unset: { leaseUntil: 1 } });
      return get(job._id, job.orgId, job.integrationId);
    } catch (error) {
      await jobs.updateOne({ _id: job._id, orgId: job.orgId, status: 'RUNNING' }, { $set: { status: 'QUEUED', lastError: String(error.message).slice(0, 500), updatedAt: clock() }, $unset: { leaseUntil: 1 } }).catch(() => {});
      throw error;
    }
  }

  async function tick() {
    if (processing) return;
    processing = true;
    try { await process(); }
    catch (error) { log('warn', 'Held delivery release worker tick failed', { error: error.message }); }
    finally { processing = false; }
  }

  return {
    create, get, cancel, process, tick,
    start(intervalMs = 1000) {
      if (timer) return;
      collection(jobsCollection, JOBS).then((col) => col.createIndex?.({ status: 1, leaseUntil: 1, createdAt: 1 }, { name: 'hold_release_job_claim_idx' })).catch((error) => log('warn', 'Could not index held delivery release jobs', { error: error.message }));
      wakeup = createMongoChangeWakeup({ collection: JOBS, checkpointId: 'integration-hold-release-jobs', pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] }, 'fullDocument.status': { $in: ['QUEUED', 'RUNNING'] } } }], onChange: tick });
      timer = wakeup;
      wakeup.start();
    },
    stop() { if (wakeup) void wakeup.stop(); wakeup = null; timer = null; },
  };
}

const singleton = createHoldReleaseJobs();
module.exports = { ...singleton, createHoldReleaseJobs, JOBS, MAX_ROWS };
