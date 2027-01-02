'use strict';

const { hasStrippedBase64 } = require('./payload-sanitizer');

function hasUnsafeReplayValue(value, seen = new WeakSet()) {
  if (hasStrippedBase64(value)) return true;
  if (typeof value === 'string') return /\[REDACTED(?:\]|:fingerprint:)|\.\.\.\[truncated|\[truncated\]/i.test(value);
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (value.truncated === true && Number.isFinite(value.originalBytes)) return true;
  return Object.values(value).some((child) => hasUnsafeReplayValue(child, seen));
}

function assertReplayPayloadSafe(payload) {
  if (hasUnsafeReplayValue(payload)) {
    const error = new Error('The stored payload is redacted or truncated and cannot be sent again. Restore the original event from its source.');
    error.code = 'NON_REPLAYABLE_PAYLOAD';
    throw error;
  }
}

module.exports = { hasUnsafeReplayValue, assertReplayPayloadSafe };
