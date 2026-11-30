'use strict';

/** Configured retryCount is authoritative, including an explicit zero. */
function retryCountOrDefault(integration, fallback = 3) {
  return integration?.retryCount ?? fallback;
}

module.exports = { retryCountOrDefault };
