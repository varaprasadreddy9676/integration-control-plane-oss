const { uuidv4 } = require('./runtime');

/**
 * Generate a correlation ID (trace ID) for distributed tracing
 * @returns {string} UUID v4
 */
function generateCorrelationId() {
  return uuidv4();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function generateEventKey(eventType, payload, orgId) {
  // Create a unique key for deduplication
  const payloadId = payload.id || payload.patientRID || payload.billId || JSON.stringify(payload);
  return `${eventType}-${payloadId}-${orgId}`;
}

function isTestEvent(evt) {
  const payload = evt?.payload || {};
  const nestedPayload = payload?.payload || {};
  return evt?.event_type === 'TEST_EVENT' || payload?.testMode === true || nestedPayload?.testMode === true;
}

const responseBodyReads = new WeakMap();
function safeRead(resp) {
  if (!resp || (typeof resp !== 'object' && typeof resp !== 'function')) {
    return Promise.resolve('');
  }
  if (!responseBodyReads.has(resp)) {
    responseBodyReads.set(resp, Promise.resolve().then(() => resp.text()).then(
      (text) => text.slice(0, 5000),
      (err) => `unable to read response: ${err.message}`
    ));
  }
  return responseBodyReads.get(resp);
}

module.exports = {
  generateCorrelationId,
  sleep,
  generateEventKey,
  isTestEvent,
  safeRead,
};
