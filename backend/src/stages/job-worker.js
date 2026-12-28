'use strict';

/**
 * Runs due deferred stages (stage_jobs; see store/jobs.js for the claim, fenced
 * commit and projection), and repairs what a crash left behind: delivery logs
 * with outbox work (outbox.js) and committed jobs not yet projected.
 *
 * Before running, a job is checked against the integration as it is now, even
 * though it runs its pinned definition: a deleted stage cancels the job; a
 * disabled stage or integration, or a kill switch, pauses it; work past its
 * window expires. Org fairness: one org holds at most `maxPerOrg` of this
 * worker's slots.
 */

const config = require('../config');
const mongodb = require('../mongodb');
const { createDueTimer } = require('../services/due-timer');
const { createMongoChangeWakeup } = require('../services/mongo-change-wakeup');
const { log } = require('../logger');
const store = require('./store');
const jobs = require('./store/jobs');
const outbox = require('./outbox');
const { executeStage, executeDeps } = require('./executor');
const { findStage, stageRunsNow } = require('./targets');
const { normalizeStage } = require('./config');
const { nextJobState, isExpired, finalState } = require('./schedule');

const INTEGRATION_CACHE_MS = 5000;
const ORG_TIMEZONE_CACHE_MS = 30000;
const orgTimezoneCache = new Map();

async function loadOrgTimezone(orgId) {
  const hit = orgTimezoneCache.get(orgId);
  if (hit && hit.until > Date.now()) return hit.timezone;
  let timezone = null;
  try {
    timezone = await require('../data/organizations').getOrganizationTimezone(orgId);
  } catch (_error) {
    // A missing organization setting retains the documented UTC fallback.
  }
  orgTimezoneCache.set(orgId, { timezone, until: Date.now() + ORG_TIMEZONE_CACHE_MS });
  return timezone;
}

function defaultLoadIntegration() {
  const cache = new Map();
  return async (orgId, integrationId) => {
    const key = `${orgId}:${integrationId}`;
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = await require('../data/integrations').getOrgIntegration(orgId, integrationId);
    cache.set(key, { value, until: Date.now() + INTEGRATION_CACHE_MS });
    return value;
  };
}

function scopeFor(job, stage, integration) {
  const input = job.input || {};
  const schedule = stage.schedule || {};
  return {
    event: input.event || {},
    eventType: input.eventType || null,
    eventId: input.eventId || null,
    sendGeneration: input.sendGeneration || null,
    delivery: {
      request: input.request || null,
      response: input.response || null,
      attempt: input.attempt || null,
      status: input.status || null,
      errorMessage: input.errorMessage || null,
      failureSeq: job.trigger === 'failure' ? job.failureSeq : null,
      acceptedAt: job.acceptedAt,
      traceId: job.traceId || null,
    },
    stages: { ...(input.stages || {}), ...(job.chainOutputs || {}) },
    vars: integration.variables || {},
    run: {
      seq: job.seq,
      executionAttempt: job.executionAttempt,
      lastStatus: job.lastStatus || null,
      waitUntilAt: job.waitUntilAt || null,
      ...(schedule.checkAfterSeconds ? { of: schedule.checkAfterSeconds.length } : {}),
    },
  };
}

async function resolveIntegrationVersion(job, current, getRevision = (orgId, integrationId, revision) => require('../data/integration-revisions').getRevision(orgId, integrationId, revision)) {
  if (!current || job.integrationVersionMode !== 'pinned') return { integration: current, missingRevision: false };
  if (!Number.isInteger(Number(job.integrationRevision))) return { integration: current, missingRevision: true };
  const revision = await getRevision(job.orgId, job.integrationId, Number(job.integrationRevision));
  if (!revision) return { integration: current, missingRevision: true };
  return {
    integration: { ...current, ...revision.snapshot, _id: current._id, id: current.id, orgId: current.orgId, isActive: current.isActive, versionMode: 'pinned' },
    missingRevision: false,
  };
}

/** Process one claimed job. Resolves to the state it committed (or null when stale). */
async function processJob(job, { deps, loadIntegration, onDeadLetter = () => {} }) {
  const now = new Date();
  const definition = await store.definitions.getDefinition(job.orgId, job.claimedDefinitionHash);
  if (!definition) {
    await jobs.commit(job, finalState('FAILED', now, { lastError: 'The stage definition is missing' }));
    return 'FAILED';
  }
  const currentIntegration = await loadIntegration(job.orgId, job.integrationId);
  const resolved = await resolveIntegrationVersion(job, currentIntegration);
  let integration = resolved.integration;
  if (resolved.missingRevision) {
    const { committed } = await jobs.commit(job, finalState('FAILED', now, { lastError: `Pinned integration revision ${job.integrationRevision} is missing` }));
    return committed ? 'FAILED' : null;
  }
  const liveIntegration = currentIntegration;
  if (liveIntegration && liveIntegration.holdPaused) {
    const { committed } = await jobs.commit(job, { state: 'PENDING', holdPaused: true, heldAt: now, nextRunAt: job.nextRunAt, lease: null });
    return committed ? 'PENDING' : null;
  }
  const activeStageId = Array.isArray(job.chainStageIds) ? job.chainStageIds[job.chainIndex || 0] : job.stageId;
  if (job.integrationVersionMode === 'latest' && Array.isArray(job.chainStages) && Array.isArray(integration && integration.actions)) {
    const refreshed = require('./action-steps').mapActionsToStages(integration, Number(integration.multiActionDelayMs) || 0);
    job.chainStages = refreshed;
    job.chainStageIds = refreshed.map((candidate) => candidate.id);
  }
  const found = Array.isArray(job.chainStages)
    ? { stage: job.chainStages[job.chainIndex || 0] }
    : findStage(integration, activeStageId);
  const current = found && found.stage;
  if (!current) {
    const { committed } = await jobs.commit(job, finalState('CANCELLED', now, { lastError: 'The stage or integration was deleted' }));
    return committed ? 'CANCELLED' : null;
  }
  if (!stageRunsNow(integration, current)) {
    const { committed } = await jobs.commit(job, { state: 'PAUSED', pausedAt: now, lease: null });
    return committed ? 'PAUSED' : null;
  }

  // The pinned definition runs; the current name is what people see.
  const stage = job.integrationVersionMode === 'latest'
    ? normalizeStage(current)
    : normalizeStage({ ...definition, id: current.id, name: current.name });
  if (stage.runner && stage.runner.type === 'wait') {
    const timezone = await loadOrgTimezone(job.orgId);
    if (timezone) integration = { ...integration, orgTimezone: timezone };
  }
  if (isExpired(stage, job, now)) {
    const { committed } = await jobs.commit(job, finalState('EXPIRED', now));
    return committed ? 'EXPIRED' : null;
  }

  const result = await executeStage({
    stage,
    integration,
    scope: scopeFor(job, stage, integration),
    deadline: Date.now() + stage.timeoutMs,
    meta: {
      orgId: job.orgId,
      deliveryId: job.deliveryId,
      integrationId: job.integrationId,
      integrationRevision: job.integrationRevision,
      definitionHash: job.integrationVersionMode === 'latest' ? store.definitions.definitionHash(job.orgId, stage) : job.claimedDefinitionHash,
      seq: job.trigger === 'failure' ? job.failureSeq : job.seq,
      executionAttempt: job.executionAttempt,
      jobId: String(job._id),
      acceptedAt: job.acceptedAt,
      traceId: job.traceId || null,
      shadow: job.shadow === true,
    },
    deps,
  });

  const committedAt = new Date();
  const { set: nextSet, record } = nextJobState({ job, stage, result, now: committedAt });
  const set = nextSet;
  if (job.integrationVersionMode === 'latest' && Array.isArray(job.chainStages)) {
    set.chainStages = job.chainStages;
    set.chainStageIds = job.chainStageIds;
  }
  const ignoredChainFailure = result.outcome !== 'ok' && result.outcome !== 'skipped' && stage.onError?.action === 'ignore' && !result.decision?.failed;
  // A check that repeats until done stays where it is until it is done; only then does the chain move on.
  const repeats = Boolean(stage.schedule) && set.state === 'PENDING' && !result.nextRunAt;
  if (record && !repeats && Array.isArray(job.chainStageIds) && (result.outcome === 'ok' || result.outcome === 'skipped' || ignoredChainFailure)) {
    const chainOutputs = { ...(job.chainOutputs || {}) };
    if (result.outcome === 'ok') chainOutputs[stage.id] = { status: result.status || null, output: result.data || {} };
    const branch = result.data && result.data.branch;
    let nextIndex = (job.chainIndex || 0) + 1;
    if (typeof branch === 'string' && branch.startsWith('goto:')) nextIndex = job.chainStageIds.indexOf(branch.slice(5));
    if (branch === 'skip_rest') nextIndex = job.chainStageIds.length;
    if (result.nextRunAt && new Date(result.nextRunAt) > committedAt) {
      Object.assign(set, { state: 'PENDING', nextRunAt: new Date(result.nextRunAt), waitUntilAt: new Date(result.nextRunAt), chainOutputs, lease: null });
    } else if (nextIndex >= 0 && nextIndex < job.chainStageIds.length) {
        const nextFound = Array.isArray(job.chainStages)
          ? { stage: job.chainStages[nextIndex] }
          : findStage(integration, job.chainStageIds[nextIndex]);
      if (nextFound) {
        const nextStage = normalizeStage(nextFound.stage);
        const delay = nextStage.runner && nextStage.runner.type === 'send' ? nextStage.runner.config?.delay : null;
        const delayMs = Number.isFinite(delay?.afterMilliseconds) ? delay.afterMilliseconds : Number.isInteger(delay?.afterSeconds) ? delay.afterSeconds * 1000 : 0;
        const nextRunAt = delayMs ? new Date(committedAt.getTime() + delayMs) : committedAt;
        Object.assign(set, {
          state: 'PENDING', nextRunAt, chainIndex: nextIndex,
          definitionHash: store.definitions.definitionHash(job.orgId, nextStage),
          seq: nextIndex + 1, executionAttempt: 1, chainOutputs, waitUntilAt: null, lease: null,
        });
      } else Object.assign(set, finalState('FAILED', committedAt, { failedReason: `Chain stage ${job.chainStageIds[nextIndex]} is missing` }));
    } else if (nextIndex < 0) {
      Object.assign(set, finalState('FAILED', committedAt, { failedReason: `Unknown chain branch ${branch}` }));
    } else {
      Object.assign(set, { state: 'COMPLETED', chainOutputs, input: null, lease: null, finishedAt: committedAt });
    }
  }
  if (record) set.projection = result.record;
  const { committed } = await jobs.commit(job, set);
  if (!committed) {
    // Our lease ran out and someone else holds the job now; this run is discarded.
    log('warn', 'Stage job commit lost its lease', { jobId: String(job._id), stageId: job.stageId });
    return null;
  }
  if (record) {
    await store.projectRun(result.record);
    await jobs.clearProjection(job._id, result.record.runId);
  }
  if (set.state === 'COMPLETED' && Array.isArray(job.chainStageIds) && job.chainStages) {
    await finishActionChain(job, set.chainOutputs || job.chainOutputs || {});
    await jobs.markChainFinalized(job._id);
  }
  if (set.state === 'DEAD') onDeadLetter({ job, stage, integration, record: result.record });
  return set.state;
}

async function finishActionChain(job, outputs) {
  const sendStages = (job.chainStages || []).filter((stage) => stage.id.endsWith('_send'));
  // A chain of follow-up steps sends to no destinations: the delivery keeps the status it has.
  if (!sendStages.length) return;
  const results = sendStages.map((stage) => ({
    action: stage.name,
    status: outputs[stage.id] && outputs[stage.id].output ? outputs[stage.id].output.deliveryStatus : 'SKIPPED',
  }));
  const statuses = results.map((result) => result.status);
  const successCount = statuses.filter((value) => value === 'SUCCESS').length;
  const skippedCount = statuses.filter((value) => value === 'SKIPPED').length;
  const retrying = statuses.some((value) => ['RETRYING', 'PENDING'].includes(value));
  const failureCount = statuses.filter((value) => !['SUCCESS', 'SKIPPED', 'RETRYING', 'PENDING'].includes(value)).length;
  const status = retrying ? 'RETRYING' : successCount > 0 && failureCount > 0 ? 'PARTIAL_SUCCESS' : failureCount > 0 ? 'FAILED' : successCount > 0 ? 'SUCCESS' : 'SKIPPED';
  const logs = require('../data/execution-logs');
  await logs.updateExecutionLog({ executionLogId: job.deliveryId, traceId: job.traceId, orgId: job.orgId, integrationConfigId: job.integrationId }, {
    status,
    finishedAt: new Date(),
    response: { statusCode: status === 'SUCCESS' ? 200 : status === 'SKIPPED' ? 204 : 500, body: { results } },
    metadata: { actionsAsSteps: true, successCount, failureCount, skippedCount, results },
  }, { integrationConfigId: job.integrationId });
}

const COMPARE_GIVE_UP_MS = 3 * 24 * 3600 * 1000;

/**
 * Finished shadow follow-ups, compared with the old follow-up of the same
 * delivery once that one has finished too: the final status is what counts.
 */
async function compareShadowFollowUps({ limit = 100 } = {}) {
  const db = await mongodb.getDbSafe();
  const { recordComparison } = require('./migration/shadow');
  const finished = await db
    .collection(jobs.COLLECTION)
    .find({ shadow: true, compared: false, state: { $in: jobs.FINAL_STATES } })
    .limit(limit)
    .toArray();
  for (const job of finished) {
    const id = mongodb.toObjectId(job.deliveryId);
    const logDoc = id ? await db.collection('execution_logs').findOne({ _id: id, orgId: job.orgId }, { projection: { followUp: 1 } }) : null;
    const legacy = logDoc && logDoc.followUp;
    const settled = legacy && legacy.done;
    const tooLong = Date.now() - new Date(job.finishedAt || job.updatedAt).getTime() > COMPARE_GIVE_UP_MS;
    if (legacy && !settled && !tooLong) continue; // the old one is still checking
    if (settled) {
      const [state] = (await store.state.getStates(job.orgId, job.deliveryId)).filter((s) => s.stageId === job.stageId);
      await recordComparison({
        orgId: job.orgId,
        integrationId: job.integrationId,
        source: 'deliveryFollowUp',
        deliveryId: job.deliveryId,
        legacy: { decision: 'done', status: legacy.status },
        shadow: { decision: 'done', status: state ? state.status : null },
      });
    }
    await db.collection(jobs.COLLECTION).updateOne({ _id: job._id }, { $set: { compared: true } });
  }
}

/**
 * Project committed runs a crash left on their jobs, drain left-behind outboxes,
 * and resume paused work whose integration and stage are switched on again
 * (whichever path switched them: an edit, a bulk enable, a restore).
 */
async function repair({ loadIntegration = defaultLoadIntegration() } = {}) {
  for (const job of await jobs.findUnprojected()) {
    await store.projectRun(job.projection);
    await jobs.clearProjection(job._id, job.projection.runId);
  }
  for (const pending of await outbox.findPendingLogs()) {
    await outbox.drainLog(pending.orgId, pending._id);
  }
  for (const chain of await jobs.unfinalizedChains()) {
    await finishActionChain(chain, chain.chainOutputs || {});
    await jobs.markChainFinalized(chain._id);
  }
  await compareShadowFollowUps();
  // Follow-up checks of switched integrations still waiting to be handed over.
  await require('./migration').sweepHandovers();
  if ((config.stages || {}).disabled) return;
  for (const group of await jobs.pausedGroups()) {
    const integration = await loadIntegration(group.orgId, group.integrationId);
    const found = findStage(integration, group.stageId);
    if (found && stageRunsNow(integration, found.stage)) {
      await jobs.resumeJobs(group.orgId, group.integrationId, group.stageId);
    } else if (!found && integration && (await jobs.hasPausedChain(group.orgId, group.integrationId, group.stageId)) && stageRunsNow(integration, { enabled: true })) {
      await jobs.resumeJobs(group.orgId, group.integrationId, group.stageId);
    }
  }
}

function createJobWorker({ concurrency = 4, maxPerOrg = 2, deps = executeDeps(), loadIntegration = defaultLoadIntegration(), onDeadLetter } = {}) {
  let running = 0;
  const perOrg = new Map();
  let pollTimer = null;
  let ticking = false;
  let stopped = false;

  function scheduleTick(delayMs) {
    if (stopped) return;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      tick();
    }, delayMs);
    if (pollTimer.unref) pollTimer.unref();
  }

  // Wakes the worker exactly when a "Later" step comes due or a dead worker's lease runs out.
  const dueTimer = createDueTimer({ name: 'stage_jobs', nextDueAt: () => jobs.nextDueAt(), onDue: () => scheduleTick(0) });

  const wakeup = createMongoChangeWakeup({
    collection: jobs.COLLECTION,
    checkpointId: 'stage-job-worker',
    pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] }, 'fullDocument.state': 'PENDING' } }],
    onChange: async () => scheduleTick(0),
    onState: (active) => {
      if (active) repair({ loadIntegration }).catch((error) => log('warn', 'Stage repair failed', { error: error.message }));
      scheduleTick(0);
    },
  });

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      while (!stopped && running < concurrency) {
        const busyOrgs = [...perOrg].filter(([, count]) => count >= maxPerOrg).map(([orgId]) => orgId);
        const job = await jobs.claimDue({ excludeOrgs: busyOrgs });
        if (!job) break;
        running += 1;
        perOrg.set(job.orgId, (perOrg.get(job.orgId) || 0) + 1);
        processJob(job, { deps, loadIntegration, onDeadLetter })
          .catch((error) => log('error', 'Stage job failed to process', { jobId: String(job._id), error: error.message }))
          .finally(() => {
            running -= 1;
            const left = (perOrg.get(job.orgId) || 1) - 1;
            if (left > 0) perOrg.set(job.orgId, left);
            else perOrg.delete(job.orgId);
            if (!stopped) scheduleTick(0);
          });
      }
    } catch (error) {
      log('warn', 'Stage job worker tick failed', { error: error.message });
    } finally {
      ticking = false;
      if (!stopped) void dueTimer.arm();
    }
  }

  return {
    start() {
      if (pollTimer) return;
      stopped = false;
      dueTimer.start();
      wakeup.start();
      scheduleTick(0);
      repair({ loadIntegration }).catch((error) => log('warn', 'Stage repair failed', { error: error.message }));
    },
    async stop() {
      stopped = true;
      dueTimer.stop();
      await wakeup.stop();
      clearTimeout(pollTimer);
      pollTimer = null;
    },
    tick,
    get running() {
      return running;
    },
  };
}

module.exports = { createJobWorker, processJob, repair, scopeFor, resolveIntegrationVersion, compareShadowFollowUps };
