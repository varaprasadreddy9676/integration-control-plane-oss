'use strict';

/** Configured retryCount is authoritative, including an explicit zero. */
function retryCountOrDefault(integration, fallback = 3) {
  return integration?.retryCount ?? fallback;
}

const MAX_RETRY_DELAY_SECONDS = 3600;

/** An integration's own wait between tries, in whole seconds, or null for the automatic waits. */
function normalizeRetryDelay(value) {
  const seconds = Number(value);
  return Number.isInteger(seconds) && seconds >= 1 ? Math.min(seconds, MAX_RETRY_DELAY_SECONDS) : null;
}

/** Seconds to wait before the next try: the integration's fixed wait, else 10, 20, 40 ... up to 240. */
function retryDelaySeconds(attemptCount, integration) {
  return normalizeRetryDelay(integration?.retryDelaySeconds)
    ?? Math.min(10 * 2 ** Math.max(0, (Number(attemptCount) || 0) - 1), 240);
}

module.exports = { normalizeRetryDelay, retryDelaySeconds, retryCountOrDefault };
