'use strict';

/**
 * May a failed delayed delivery be sent again? The same policy as every other resend
 * (processor/replay-eligibility.js), fed with what is known about the scheduled row and its delivery logs.
 *
 * A row can stand for one send or for one send per destination, so the policy is asked once for each
 * destination that has not succeeded yet, and the strictest answer counts. It reads and never writes.
 */

const data = require('../data');
const scheduledData = require('../data/scheduled-integrations');
const eligibility = require('../processor/replay-eligibility');
const { successfulDestinations, resolveDestination } = require('../processor/resolve-destination');
const { classifySendError } = require('../processor/replay-outcome');
const { deriveOutcomes } = require('../utils/delivery-outcome');

// The partner answered, or nothing was handed to it. Any other failure may have reached the partner.
const KNOWN_FAILURE_CODES = new Set([
  'RATE_LIMIT', 'SERVER_ERROR', 'CLIENT_ERROR', 'ACTION_FAILURE', 'PARTIAL_FAILURE',
  'INVALID_URL', 'SIGNING_FAILED', 'PRE_DELIVERY_CHECK_FAILED', 'STAGE_GATE_FAILED',
]);
const LOST_ANSWER = /time[d ]?out|abort|socket hang up|ECONNRESET|EPIPE/i;
// What the scheduler writes on the row itself when it cannot tell whether the partner has the message.
const ROW_LOST_ANSWER = /^(Request timeout after|Provider acceptance unknown)/i;

/** True when this attempt may have reached the partner although no answer came back. */
function answerWasLost(entry) {
  if (entry.outcomeUnknown || entry.partnerOutcome === 'unknown' || deriveOutcomes(entry).partnerOutcome === 'unknown') return true;
  const code = entry.error?.code || entry.errorCode;
  const message = entry.errorMessage || entry.error?.message || '';
  if (KNOWN_FAILURE_CODES.has(code)) return false;
  if (code) return classifySendError({ code, message }) === 'outcome_unknown';
  return LOST_ANSWER.test(message);
}

/** One record per send that is still outstanding, in the shape the policy reads. */
function outstandingRecords(row, integration, logs) {
  const base = {
    _id: row._id,
    status: row.status,
    integrationConfigId: row.integrationConfigId,
    // The scheduler sends the row's own payload, whatever the logs were allowed to store.
    originalPayload: row.payload ?? row.originalPayload,
    outcomeUnknown: ROW_LOST_ANSWER.test(row.errorMessage || ''),
  };
  const rowId = String(row._id);
  const failed = logs.filter((entry) => entry.status !== 'SUCCESS');
  const actions = Array.isArray(integration?.actions) ? integration.actions : [];

  if (actions.length === 0) {
    const latest = failed[0];
    return [{
      ...base,
      status: logs.some((entry) => entry.status === 'SUCCESS') ? 'SUCCESS' : base.status,
      targetUrl: row.targetUrl,
      outcomeUnknown: base.outcomeUnknown || failed.some(answerWasLost),
      ...(latest ? { _id: latest._id, destinationReview: latest.destinationReview } : {}),
    }];
  }

  const isActionLog = (entry) => entry.eventId === rowId && Number.isInteger(entry.actionIndex);
  const done = successfulDestinations(integration, logs.filter((entry) => entry.status === 'SUCCESS' && isActionLog(entry)));
  if (done.held) return [{ ...base, destinationReview: { required: true, reason: done.held } }];

  const attempts = failed.filter(isActionLog);
  const records = [];
  actions.forEach((action, index) => {
    if (done.indexes.includes(index)) return;
    const own = attempts.filter((entry) => {
      const found = resolveDestination(integration, entry);
      return !found.ambiguous && found.index === index;
    });
    records.push({
      ...base,
      _id: own[0]?._id || base._id,
      actionId: action.id,
      actionName: action.name,
      targetUrl: own[0]?.targetUrl || action.targetUrl,
      destinationReview: own[0]?.destinationReview,
      outcomeUnknown: own.some(answerWasLost),
    });
  });
  return records.length > 0 ? records : [{ ...base, status: 'SUCCESS' }];
}

const unique = (values) => [...new Set(values)];

async function scheduledRetryEligibility(orgId, row, user, { deps = {} } = {}) {
  const integration = row.integrationConfigId ? await data.getIntegrationById(String(row.integrationConfigId)) : null;
  const logs = await scheduledData.getScheduledDeliveryLogs(row._id, orgId);
  const results = [];
  for (const record of outstandingRecords(row, integration, logs)) {
    results.push(await eligibility.replayEligibility(orgId, record, user, {
      permission: 'scheduled:create',
      deps: { loadIntegration: async () => integration, ...deps },
    }));
  }

  const strictest = results.find((result) => result.verdict === 'blocked')
    || results.find((result) => result.requires.includes('confirm_changed_target'))
    || results.find((result) => result.verdict === 'check_first')
    || results[0];
  const merged = {
    ...strictest,
    reasons: unique(results.flatMap((result) => result.reasons)),
    reasonCodes: unique(results.flatMap((result) => result.reasonCodes)),
    requires: strictest.verdict === 'blocked' ? [] : unique(results.flatMap((result) => result.requires)),
    // The delivery log that explains the last attempt, so a screen can open it.
    deliveryLogId: logs[0] ? String(logs[0]._id) : null,
    integration,
  };
  // The scheduler sends one reminder per appointment time and drops a second one, so do not offer it.
  if (row.reminderDispatchAt) {
    return {
      ...merged,
      eligible: false,
      verdict: 'blocked',
      requires: [],
      reasons: unique(['This reminder already went out once, and the gateway does not send the same reminder twice', ...merged.reasons]),
      reasonCodes: unique(['ALREADY_DISPATCHED', ...merged.reasonCodes]),
    };
  }
  return merged;
}

/** The server's check when the retry runs. Throws the same errors as assertReplayAllowed. */
async function assertScheduledRetryAllowed(orgId, row, user, { satisfied = [], ...options } = {}) {
  const result = await scheduledRetryEligibility(orgId, row, user, options);
  const refuse = (code, extra) => {
    throw new eligibility.ReplayBlockedError(code, result.reasons.join('. '), { reasons: result.reasons, eligibility: result, ...extra });
  };
  if (result.verdict === 'blocked') refuse('REPLAY_BLOCKED', { status: result.reasonCodes.includes('NO_PERMISSION') ? 403 : 409 });
  const missing = result.requires.filter((item) => !satisfied.includes(item));
  if (missing.length > 0) refuse('REPLAY_NEEDS_CHECK', { requires: missing });
  return result;
}

module.exports = { scheduledRetryEligibility, assertScheduledRetryAllowed, answerWasLost };
