'use strict';

/**
 * One policy for "may this delivery be sent again?" (issue #18).
 *
 * Every replay entry point (log list, log detail, canvas failure panel, bulk retry,
 * dead letters, ops, check-and-replay) asks this function before it offers the action,
 * and the server asks it again when the action is executed, so no screen can skip it.
 *
 *   replayEligibility(orgId, record, user, options) ->
 *     {
 *       eligible,                // false only when blocked
 *       verdict,                 // 'safe' | 'check_first' | 'blocked'
 *       reasons,                 // sentences for the person, one per reasonCodes entry
 *       reasonCodes,             // ALREADY_ACCEPTED, PROVIDER_HAS_IT, OUTCOME_UNKNOWN, TARGET_CHANGED,
 *                                // DESTINATION_CHANGED, PAYLOAD_REDACTED, PAYLOAD_MISSING, INTEGRATION_*,
 *                                // SENDING_PAUSED, NO_PERMISSION, NOT_REPLAYABLE
 *       requires,                // ['partner_check'?, 'confirm_changed_target'?]
 *       original, current,       // { target, revision, destination? } so a screen can show what changed
 *     }
 *
 * It reads and never writes: no delivery, no state change. `record` is a delivery log
 * or a dead-letter entry. options: { permission, deps, satisfied, payload (an edited payload sent with the request) }.
 */

const mongodb = require('../mongodb');
const config = require('../config');
const { userHasPermission } = require('../rbac/permissions');
const { hasUnsafeReplayValue } = require('../utils/replay-payload-safety');
const { resolveDestination } = require('./resolve-destination');
const { AppError } = require('../utils/errors');

const REPLAYABLE_LOG = ['FAILED', 'ABANDONED'];

const MESSAGES = {
  ALREADY_ACCEPTED: 'The partner already accepted this delivery',
  PROVIDER_HAS_IT: 'The provider reports it already has this message',
  OUTCOME_UNKNOWN: 'The last attempt was sent and the answer was lost: check partner status first',
  TARGET_CHANGED: 'The destination now points somewhere else than when this was sent',
  DESTINATION_CHANGED: 'Destination changed since this delivery: review before sending',
  PAYLOAD_REDACTED: 'The stored payload is redacted or truncated, so the partner would receive the wrong values',
  PAYLOAD_MISSING: 'The original payload is not stored, so there is nothing to send',
  INTEGRATION_UNAVAILABLE: 'The integration no longer exists',
  INTEGRATION_PAUSED: 'The integration is paused',
  INTEGRATION_HELD: 'The integration is held',
  SENDING_PAUSED: 'Sending is paused for the whole system',
  NO_PERMISSION: 'You do not have permission to send this again',
  NOT_REPLAYABLE: 'Only a failed or abandoned delivery can be sent again',
};

class ReplayBlockedError extends AppError {
  constructor(code, message, { status = 409, reasons = [], requires = [], eligibility = null } = {}) {
    super(message, status, code);
    this.status = status;
    this.code = code;
    this.reasons = reasons;
    this.requires = requires;
    this.eligibility = eligibility;
  }
}

const isoOrNull = (value) => (value ? new Date(value).toISOString() : null);
const hostOf = (url) => {
  try {
    return url ? new URL(url).host : null;
  } catch (_error) {
    return null;
  }
};
const sameTarget = (a, b) => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname;
  } catch (_error) {
    return a === b;
  }
};

const isDeadLetter = (record) => Boolean(record && record.dlqId);
const payloadOf = (record) => (isDeadLetter(record) ? record.payload : record.originalPayload || record.requestPayload || (record.request && record.request.body));

/** The reads this policy needs, from the database. Tests replace them. */
function defaultDeps() {
  return {
    // By id only: the record is already scoped to the organization, and an integration inherited
    // from a parent organization is stored under the parent, not under the record's organization.
    loadIntegration: async (_orgId, id) => {
      const db = await mongodb.getDbSafe();
      const _id = mongodb.toObjectId(id);
      const doc = _id ? await db.collection('integration_configs').findOne({ _id }) : null;
      return doc ? { ...doc, id: String(doc._id) } : null;
    },
    // A later delivery of the same event to the same destination that the partner accepted.
    findAccepted: async (orgId, record) => {
      if (isDeadLetter(record) || !record.eventId || !record.actionId) return null;
      const db = await mongodb.getDbSafe();
      return db.collection('execution_logs').findOne({ orgId, eventId: record.eventId, actionId: record.actionId, status: 'SUCCESS' }, { projection: { _id: 1 } });
    },
    // What the delivery's own provider check last said, when one is set up: { status, safeToResend }.
    verification: async (orgId, record, integration) => {
      if (isDeadLetter(record)) return null;
      const { verifyingStage } = require('../stages/verified-replay');
      const store = require('../stages/store');
      const stage = verifyingStage(integration, record);
      if (!stage) return null;
      const state = (await store.state.getStates(orgId, String(record._id))).find((entry) => entry.stageId === stage.id);
      if (!state || state.status === null || state.status === undefined) return null;
      return { status: state.status, safeToResend: stage.verification.resendWhen.includes(state.status) };
    },
    sendingPaused: () => Boolean(config.sending && config.sending.paused),
  };
}

async function replayEligibility(orgId, record, user, options = {}) {
  const deps = { ...defaultDeps(), ...(options.deps || {}) };
  const permission = options.permission || 'ops:replay';
  const found = new Map(); // code -> message
  const requires = new Set();
  const add = (code, message) => { if (!found.has(code)) found.set(code, message || MESSAGES[code]); };
  let original = { target: hostOf(record && record.targetUrl), revision: isoOrNull(record && record.integrationRevision) };
  let current = null;

  if (!userHasPermission(user, permission)) add('NO_PERMISSION');
  if (deps.sendingPaused()) add('SENDING_PAUSED');

  // The record's own state.
  if (isDeadLetter(record)) {
    if (record.status === 'resolved') add('ALREADY_ACCEPTED');
  } else if (record.status === 'SUCCESS') {
    add('ALREADY_ACCEPTED');
  } else if (!REPLAYABLE_LOG.includes(record.status)) {
    add('NOT_REPLAYABLE');
  }
  if (record.destinationReview && record.destinationReview.required) add('DESTINATION_CHANGED', record.destinationReview.reason);
  if (record.outcomeUnknown) {
    add('OUTCOME_UNKNOWN');
    requires.add('partner_check');
  }

  // The payload that would be sent.
  // An edited payload supplied with the request replaces the stored one (that is its purpose).
  const edited = options.payload !== undefined && options.payload !== null;
  if (!edited && record.redaction && record.redaction.applied) add('PAYLOAD_REDACTED');
  const payload = edited ? options.payload : payloadOf(record);
  if (payload === undefined || payload === null) add('PAYLOAD_MISSING');
  else if (hasUnsafeReplayValue(payload)) add('PAYLOAD_REDACTED');

  // The integration, and which destination the record was for.
  const integrationId = record.integrationConfigId ? String(record.integrationConfigId) : null;
  const integration = integrationId ? await deps.loadIntegration(orgId, integrationId) : null;
  if (!integration) {
    add('INTEGRATION_UNAVAILABLE');
  } else {
    if (integration.isActive === false) add('INTEGRATION_PAUSED');
    if (integration.holdPaused) add('INTEGRATION_HELD');

    const destination = resolveDestination(integration, record);
    if (destination.ambiguous) {
      add('DESTINATION_CHANGED', destination.reason);
    } else {
      const owner = destination.action || integration;
      current = {
        destination: { id: destination.action ? destination.action.id : integration.primaryActionId || null, name: owner.name || integration.name || null },
        target: hostOf(owner.targetUrl),
        revision: isoOrNull(integration.updatedAt),
      };
      const recordedUrl = record.targetUrl;
      if (recordedUrl && owner.targetUrl && !sameTarget(recordedUrl, owner.targetUrl)) {
        add('TARGET_CHANGED');
        requires.add('confirm_changed_target');
      }
    }

    if (!found.has('ALREADY_ACCEPTED')) {
      if (await deps.findAccepted(orgId, record)) add('ALREADY_ACCEPTED', 'The partner already accepted this event at this destination');
      const verified = await deps.verification(orgId, record, integration);
      if (verified && verified.safeToResend === false) add('PROVIDER_HAS_IT', `The provider reports this message as ${verified.status}`);
    }
  }

  const reasonCodes = [...found.keys()];
  const blocking = reasonCodes.filter((code) => !['OUTCOME_UNKNOWN', 'TARGET_CHANGED'].includes(code));
  const verdict = blocking.length > 0 ? 'blocked' : requires.size > 0 ? 'check_first' : 'safe';
  return {
    eligible: verdict !== 'blocked',
    verdict,
    reasons: reasonCodes.map((code) => found.get(code)),
    reasonCodes,
    requires: verdict === 'blocked' ? [] : [...requires],
    original,
    current,
  };
}

/**
 * The server's re-check when the action is executed. Throws ReplayBlockedError:
 *   REPLAY_BLOCKED       the verdict is blocked
 *   REPLAY_NEEDS_CHECK   check_first, and something it requires is not in `satisfied`
 */
async function assertReplayAllowed(orgId, record, user, options = {}) {
  const result = await replayEligibility(orgId, record, user, options);
  if (result.verdict === 'blocked') {
    throw new ReplayBlockedError('REPLAY_BLOCKED', result.reasons.join('. '), { reasons: result.reasons, eligibility: result, status: result.reasonCodes.includes('NO_PERMISSION') ? 403 : 409 });
  }
  const satisfied = new Set(options.satisfied || []);
  const missing = result.requires.filter((item) => !satisfied.has(item));
  if (missing.length > 0) {
    throw new ReplayBlockedError('REPLAY_NEEDS_CHECK', result.reasons.join('. '), { reasons: result.reasons, requires: missing, eligibility: result });
  }
  return result;
}

/** The JSON a route answers when assertReplayAllowed refused: reasons, what is required, and what changed. */
function blockedBody(error) {
  return {
    error: error.message,
    code: error.code,
    state: 'refused',
    verdict: error.eligibility ? error.eligibility.verdict : 'blocked',
    reasons: error.reasons || [],
    requires: error.requires || [],
    original: error.eligibility ? error.eligibility.original : null,
    current: error.eligibility ? error.eligibility.current : null,
  };
}

/** What the person has already done that satisfies a requirement, from the request body. */
function satisfiedBy(body = {}, extra = []) {
  return [...extra, ...(body && body.confirmChangedTarget === true ? ['confirm_changed_target'] : [])];
}

module.exports = { blockedBody, satisfiedBy, replayEligibility, assertReplayAllowed, ReplayBlockedError, MESSAGES };
