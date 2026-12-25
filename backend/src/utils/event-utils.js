const { uuidv4 } = require('./runtime');
const { createHash } = require('crypto');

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
  // The whole payload identifies an event. A patient, bill or record id alone does not: two results for one
  // patient within the dedupe window are two events. Redelivery of the same event is also caught by its eventId.
  const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return `${eventType}-${digest}-${orgId}`;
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
