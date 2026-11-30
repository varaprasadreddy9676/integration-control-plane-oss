'use strict';

const BAD_TEXT = /(?<![\w-'\"])(?:undefined|NaN|Invalid Date)(?![\w-'\"])|(?:^|[:=])\s*null(?=$|[,;}\s])|\[object Object\]|(?:(?:Type|Reference|Syntax|Range)?Error:[^\n]*\n\s*at |\n\s*at [\w.$<>]+ \()/;
const STATUS_LABELS = {
  SUCCESS: 'Delivered', DELIVERED: 'Delivered', COMPLETED: 'Completed',
  FAILED: 'Failed', ABANDONED: 'Failed', TIMEOUT: 'Failed', DEAD_LETTER: 'Dead Letter', DLQ: 'Dead Letter',
  RETRYING: 'Retrying', PENDING: 'Pending', PROCESSING: 'Processing', QUEUED: 'Queued',
  SKIPPED: 'Skipped', SKIPPED_LOCKED: 'Skipped', SCHEDULED: 'Scheduled', CANCELLED: 'Cancelled', CANCELED: 'Cancelled',
  REJECTED: 'Rejected', EXPIRED: 'Expired', UNKNOWN: 'Unknown', SENT: 'Success', OVERDUE: 'Pending',
  MIGRATING: 'Processing', RESOLVED: 'Resolved', ERROR: 'Failed',
};

function cleanText(value) {
  const text = String(value ?? '');
  return text.trim() !== 'null' && !BAD_TEXT.test(text);
}

function collectSpecSecrets(value, key = '', result = new Set()) {
  if (value && typeof value === 'object') {
    for (const [childKey, child] of Object.entries(value)) collectSpecSecrets(child, childKey, result);
  } else if (typeof value === 'string' && /secret|password|api.?key|token|credential/i.test(key) && value.length >= 4) {
    result.add(value);
  }
  return [...result];
}

function containsSecret(value, secrets) {
  const flattened = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return secrets.some((secret) => secret && flattened.includes(secret));
}

function defaultUi(spec) {
  return {
    kind: spec.logId || spec.integrationId ? 'delivery' : 'unavailable',
    route: spec.logId ? `/logs/${encodeURIComponent(spec.logId)}` : '/logs',
    listRoute: '/logs',
    expectedStatus: spec.uiStatus || spec.actual || spec.expected || 'OBSERVE',
    source: 'default',
  };
}

function mergeUiResults(results, uiResults) {
  const uiById = new Map(uiResults.map((result) => [result.id, result]));
  return results.map((result) => {
    const ui = uiById.get(result.id) || { classification: 'FAIL', reason: 'UI result missing for scenario id' };
    return { ...result, ui };
  });
}

function uiClassify(checks) {
  if (checks.some((check) => check.pass === false && check.severity === 'BUG-SUSPECT')) return 'BUG-SUSPECT';
  if (checks.some((check) => check.pass === false)) return 'FAIL';
  return 'PASS';
}

module.exports = { BAD_TEXT, STATUS_LABELS, cleanText, collectSpecSecrets, containsSecret, defaultUi, mergeUiResults, uiClassify };
