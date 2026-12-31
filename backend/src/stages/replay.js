'use strict';

/**
 * Manual replay of a stage run: run the stage again for the same delivery and
 * check (same seq), on purpose, recording who asked and why (audit log) and
 * linking the new run to the old (replayOfRunId).
 *
 * - It uses the revision the original run used, unless the caller explicitly asks
 *   for the stage's current definition.
 * - Its input comes from the delivery log (the event, the request and the
 *   target's answer), as kept there.
 * - It never changes the delivery's result, and does not touch pending jobs: a
 *   replay's outcome becomes the stage's latest state, nothing more.
 */

const mongodb = require('../mongodb');
const store = require('./store');
const { executeStage } = require('./executor');
const { normalizeStage } = require('./config');
const { findStage } = require('./targets');
const { fromLog } = require('./delivery-shape');
const { hasUnsafeReplayValue } = require('../utils/replay-payload-safety');
const { hasStrippedBase64 } = require('../utils/payload-sanitizer');

class ReplayError extends Error {
  constructor(status, message, { code = 'REPLAY_REFUSED', details } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const REDACTED_REPLAY_MESSAGE =
  'This delivery was stored with redacted fields, so it cannot be replayed from its log: the partner would receive the redacted values. Restore the original event from its source or send the source event again.';
const TRUNCATED_REPLAY_MESSAGE =
  'This delivery was stored with a truncated request body, so it cannot be replayed from its log. Restore the original event payload from the event store or send the source event again.';

function isTruncated(value) {
  if (!value || typeof value !== 'object') return false;
  if (value.truncated === true && Number.isFinite(value.originalBytes) && typeof value.sha256 === 'string') return true;
  return Array.isArray(value)
    ? value.some(isTruncated)
    : Object.keys(value).some((key) => isTruncated(value[key]));
}

function hasTruncatedRequest(logDoc) {
  return isTruncated(logDoc && logDoc.originalPayload) || isTruncated(logDoc && logDoc.requestPayload) || isTruncated(logDoc && logDoc.request && logDoc.request.body);
}

/** A redacted log can be read and traced, but never resent. */
function assertReplayable(logDoc, { originalPayloadAvailable = false } = {}) {
  if (logDoc && logDoc.redaction && logDoc.redaction.applied) {
    throw new ReplayError(409, REDACTED_REPLAY_MESSAGE, { code: 'REPLAY_REDACTED' });
  }
  if (hasTruncatedRequest(logDoc) && !originalPayloadAvailable) {
    throw new ReplayError(409, TRUNCATED_REPLAY_MESSAGE, { code: 'REPLAY_TRUNCATED' });
  }
  if (!originalPayloadAvailable && hasUnsafeReplayValue(logDoc && (logDoc.originalPayload || logDoc.requestPayload || logDoc.request?.body))) {
    throw new ReplayError(409, REDACTED_REPLAY_MESSAGE, { code: 'REPLAY_REDACTED' });
  }
}

/** The scope a stage sees, rebuilt from the delivery log. */
function scopeFromLog(logDoc, integration, run) {
  const { request, response } = fromLog(logDoc);
  return {
    event: logDoc.originalPayload || {},
    delivery: {
      request,
      response,
      attempt: logDoc.attemptCount || null,
      status: logDoc.status || null,
      errorMessage: logDoc.errorMessage || null,
      failureSeq: run.stage.hook === 'on_failure' ? run.seq : null,
      replayOf: run.runId,
    },
    stages: {},
    vars: (integration && integration.variables) || {},
    run: { seq: run.seq, executionAttempt: 1 },
  };
}

/**
 * replayRun(orgId, runId, { useCurrentRevision, user, reason }, deps)
 * deps: { executeDeps, loadIntegration, audit }
 * Resolves to the new run's record; throws ReplayError (404, 409, 400).
 */
async function replayRun(orgId, runId, { useCurrentRevision = false, user = null, reason } = {}, deps) {
  if (!reason || !String(reason).trim()) throw new ReplayError(400, 'Say why the stage is replayed');
  const original = await store.runs.getRun(orgId, runId);
  if (!original) throw new ReplayError(404, 'Stage run not found');

  const integration = await deps.loadIntegration(orgId, original.integrationId);
  const found = findStage(integration, original.stage.id);
  const current = found && found.stage;
  let definition;
  let definitionHash;
  if (useCurrentRevision) {
    if (!current) throw new ReplayError(409, 'The stage no longer exists, so it has no current revision');
    definition = current;
    definitionHash = await store.definitions.saveDefinition(orgId, normalizeStage(current));
  } else {
    definitionHash = original.stage.definitionHash;
    definition = definitionHash ? await store.definitions.getDefinition(orgId, definitionHash) : null;
    if (!definition) throw new ReplayError(409, 'The revision this run used is not available; replay with the current revision');
  }
  const stage = normalizeStage({ ...definition, id: original.stage.id, name: (current && current.name) || original.stage.name });

  const db = await mongodb.getDbSafe();
  const logId = mongodb.toObjectId(original.deliveryId);
  let logDoc = logId ? await db.collection('execution_logs').findOne({ _id: logId, orgId }) : null;
  if (!logDoc) throw new ReplayError(409, 'The delivery log is gone, so there is nothing to replay against');
  let originalPayloadAvailable = false;
  if (hasTruncatedRequest(logDoc)) {
    let originalPayload = deps.loadOriginalPayload ? await deps.loadOriginalPayload({ orgId, eventId: logDoc.eventId, logDoc }) : null;
    if (!originalPayload && logDoc.eventId) {
      const event = await db.collection('event_audit').findOne(
        { orgId, eventId: logDoc.eventId },
        { projection: { payload: 1 } }
      );
      originalPayload = event && event.payload;
    }
    if (!originalPayload || isTruncated(originalPayload)) assertReplayable(logDoc);
    // The audit copy is stripped of large base64 text; it cannot stand in for the message.
    else if (hasStrippedBase64(originalPayload)) throw new ReplayError(409, REDACTED_REPLAY_MESSAGE, { code: 'REPLAY_REDACTED' });
    originalPayloadAvailable = true;
    logDoc = {
      ...logDoc,
      originalPayload,
      ...(isTruncated(logDoc.requestPayload) ? { requestPayload: originalPayload } : {}),
      ...(logDoc.request && isTruncated(logDoc.request.body) ? { request: { ...logDoc.request, body: originalPayload } } : {}),
    };
  }
  assertReplayable(logDoc, { originalPayloadAvailable });

  const result = await executeStage({
    stage,
    integration: integration || {},
    scope: scopeFromLog(logDoc, integration, original),
    deadline: Date.now() + stage.timeoutMs,
    meta: {
      orgId,
      deliveryId: original.deliveryId,
      integrationId: original.integrationId,
      integrationRevision: original.integrationRevision,
      definitionHash,
      seq: original.seq,
      executionAttempt: 1,
      replayOfRunId: original.runId,
      acceptedAt: original.acceptedAt,
    },
    deps: deps.executeDeps,
  });
  await store.projectRun(result.record);
  await deps.audit({
    action: 'stage_replayed',
    resourceType: 'stage',
    resourceId: `${original.integrationId}:${original.stage.id}`,
    user,
    orgId,
    metadata: { runId: original.runId, newRunId: result.record.runId, deliveryId: original.deliveryId, useCurrentRevision, reason: String(reason) },
  });
  return result.record;
}

module.exports = { replayRun, scopeFromLog, ReplayError, assertReplayable, REDACTED_REPLAY_MESSAGE };
