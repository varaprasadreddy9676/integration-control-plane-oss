'use strict';

/**
 * What a replay actually did, in the partner's terms (issue #17).
 *
 *   state    completed | failed | outcome_unknown   (refused and running are decided by the caller)
 *   partner  accepted | rejected | no_answer | unknown
 *
 * `outcome_unknown` is for a request that was sent and whose answer was lost (timeout, reset):
 * the partner may or may not have it, so it must be checked before anything is sent again.
 */

const UNKNOWN_CODES = new Set(['ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'EPIPE', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET']);
const NEVER_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'SIGNING_FAILED']);

/** 'outcome_unknown' when the request may have reached the partner, else 'no_answer'. */
function classifySendError(error) {
  const code = error && error.code;
  if (NEVER_SENT_CODES.has(code)) return 'no_answer';
  if (UNKNOWN_CODES.has(code)) return 'outcome_unknown';
  const text = `${(error && error.name) || ''} ${(error && error.message) || ''}`;
  if (/abort|time[d ]?out/i.test(text)) return 'outcome_unknown';
  // When in doubt the partner may have the message: do not call it safe to send again.
  return 'outcome_unknown';
}

const isHttpStatus = (value) => Number.isFinite(value) && value >= 100 && value <= 599;

function replayOutcome(raw = {}) {
  const status = raw.status;
  if (raw.outcomeUnknown) return { state: 'outcome_unknown', partner: 'unknown', reason: 'Check partner status' };
  if (status === 'SUCCESS') {
    return { state: 'completed', partner: 'accepted', ...(isHttpStatus(raw.responseStatus) && raw.protocol !== 'hl7' ? { httpStatus: raw.responseStatus } : {}) };
  }
  if (status === 'SKIPPED') {
    return { state: 'completed', partner: 'unknown', reason: `Nothing was sent${raw.skipReason ? `: ${raw.skipReason}` : ''}` };
  }
  if (raw.noAnswer) return { state: 'failed', partner: 'no_answer' };
  if (isHttpStatus(raw.responseStatus) || raw.protocol === 'hl7') {
    return { state: 'failed', partner: 'rejected', ...(isHttpStatus(raw.responseStatus) && raw.protocol !== 'hl7' ? { httpStatus: raw.responseStatus } : {}) };
  }
  return { state: 'failed', partner: 'no_answer' };
}

module.exports = { replayOutcome, classifySendError };
