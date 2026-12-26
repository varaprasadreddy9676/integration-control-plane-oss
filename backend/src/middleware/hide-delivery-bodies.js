'use strict';

const { ForbiddenError } = require('../utils/errors');

/**
 * What a delivery carried (often patient data) is for the people who operate it. Read-only viewers and portal
 * sessions get the facts about a delivery - when, where to, how it ended - without what was sent or answered.
 * The console hides these too, but hiding on the screen alone still sends them to the browser.
 */

// Left out wherever they appear in a delivery, event, dead letter, step run or job run.
const BODY_KEYS = new Set([
  'payload', 'originalPayload', 'requestPayload', 'transformedPayload', 'payloadSummary', 'dataFetched',
  'body', 'requestBody', 'responseBody', 'lastResponse', 'rawResponse', 'providerResponse',
  'searchableText', 'subject', 'curl', 'curlCommand',
  'input', 'output', 'kept', 'vars', 'context', 'errorStack', 'stack',
]);
const LOG_KEYS = new Set(['logs', 'scriptLogs', 'consoleLogs']);
const URL_KEYS = new Set(['url', 'finalUrl', 'targetUrl']);
const ERROR_KEYS = new Set(['error', 'errorMessage', 'lastError']);

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));

/** The public demo's shared visitor: that organization holds only made-up data. */
function isDemoVisitor(user) {
  const email = String(process.env.DEMO_VIEWER_EMAIL || '').trim().toLowerCase();
  return Boolean(email) && user.role === 'VIEWER' && !user.isPortalSession && String(user.email || '').toLowerCase() === email;
}

function mayNotSeeBodies(user) {
  return Boolean(user) && (user.role === 'VIEWER' || user.isPortalSession === true) && !isDemoVisitor(user);
}

/** A script's printed line, which may quote the data. Some answers also call their list of deliveries `logs`. */
const isScriptLine = (entry) => typeof entry === 'string' || (isPlainObject(entry) && 'message' in entry && !('status' in entry));

/** The gateway's own words, up to where the partner's answer or the data starts. */
function shortError(text) {
  const status = /^.*?\bHTTP \d{3}\b/s.exec(text);
  return (status ? status[0] : text.split(/[{[<"'`\n]/, 1)[0]).replace(/[\s:,(-]+$/, '').slice(0, 160);
}

function withoutBodies(value) {
  if (Array.isArray(value)) return value.map(withoutBodies);
  if (!isPlainObject(value)) return value;
  const kept = {};
  for (const [key, entry] of Object.entries(value)) {
    if (BODY_KEYS.has(key)) continue;
    if ((key === 'request' || key === 'response') && !isPlainObject(entry)) continue;
    if (LOG_KEYS.has(key) && Array.isArray(entry)) kept[key] = withoutBodies(entry.filter((line) => !isScriptLine(line)));
    else if (key === 'result' && isPlainObject(entry)) {
      const { data: _data, ...facts } = entry;
      kept[key] = withoutBodies(facts);
    } else if (URL_KEYS.has(key) && typeof entry === 'string') kept[key] = entry.split('?', 1)[0];
    else if (ERROR_KEYS.has(key) && typeof entry === 'string') kept[key] = shortError(entry);
    else if (ERROR_KEYS.has(key) && isPlainObject(entry) && typeof entry.message === 'string') {
      kept[key] = { ...withoutBodies(entry), message: shortError(entry.message) };
    } else kept[key] = withoutBodies(entry);
  }
  return kept;
}

/** Mounted after sign-in, before every router whose answers describe deliveries. */
function hideDeliveryBodies(req, res, next) {
  if (!mayNotSeeBodies(req.user)) return next();
  const json = res.json.bind(res);
  res.json = (body) => json(res.statusCode >= 400 ? body : withoutBodies(body));
  return next();
}

/** Delivery exports are files of bodies, so there is nothing left to give someone who may not see them. */
function refuseBodyExport(req, _res, next) {
  return mayNotSeeBodies(req.user) ? next(new ForbiddenError('Your role cannot export deliveries')) : next();
}

module.exports = { hideDeliveryBodies, refuseBodyExport, mayNotSeeBodies, withoutBodies, shortError };
