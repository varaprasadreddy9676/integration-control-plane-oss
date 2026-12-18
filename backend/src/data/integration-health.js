'use strict';

/**
 * Is an integration quietly broken?
 *
 * A delivery platform's worst failure is silent: an integration that stopped
 * firing, or started failing every time, while everything looks configured. The
 * logs already answer both — this module reduces them to one row per integration
 * and classifies it. Nothing is stored; it is read on demand.
 *
 * Two signals, both defensible without extra configuration:
 *   - failing: recent attempts and most of them failed;
 *   - silent:  it used to fire at its own cadence and has now stopped for much
 *              longer than that cadence explains (a weekly event is not silent
 *              after 25 hours; a busy one is silent after two days);
 *   - auth-broken: the failures are 401/403 — a credential died, not the partner.
 * An integration that has never fired is `never`, not broken.
 */

const WINDOW_DAYS = 7;
const RECENT_HOURS = 24;
const MIN_ATTEMPTS_FOR_FAILING = 3;
const FAILING_RATE = 0.5;
const SILENCE_FLOOR_MS = 48 * 36e5;
const AUTH_STATUSES = new Set([401, 403]);

const HOUR = 36e5;
const DAY = 24 * HOUR;
// The read is bounded twice: by the database (a slow aggregate is cancelled, not
// left to load the busiest collection) and by a short per-org cache (the list
// page asks on every visit).
const QUERY_MAX_TIME_MS = 15000;
const CACHE_TTL_MS = 60000;

let healthCache = new Map(); // orgId -> { at, rows }

/**
 * The aggregate that reduces the window's logs to one row per integration.
 *
 * Every field it reads (orgId, startedAt, status, integrationConfigId) is in the
 * `org_started_analytics_covered_idx` index, and the projection keeps only those,
 * so MongoDB answers from the index without reading a single log document (the
 * documents carry full payloads). The last HTTP status, which the index does not
 * hold, is fetched afterwards and only for integrations that failed.
 */
function buildHealthPipeline(orgId, now = new Date()) {
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY);
  const recent = new Date(now.getTime() - RECENT_HOURS * HOUR);
  const failed = ['FAILED', 'ABANDONED'];
  return [
    { $match: { orgId, integrationConfigId: { $ne: null }, startedAt: { $gte: since } } },
    { $project: { _id: 0, integrationConfigId: 1, status: 1, startedAt: 1 } },
    { $sort: { startedAt: 1 } },
    {
      $group: {
        _id: '$integrationConfigId',
        attempts7d: { $sum: 1 },
        failures7d: { $sum: { $cond: [{ $in: ['$status', failed] }, 1, 0] } },
        attempts24h: { $sum: { $cond: [{ $gte: ['$startedAt', recent] }, 1, 0] } },
        failures24h: {
          $sum: { $cond: [{ $and: [{ $gte: ['$startedAt', recent] }, { $in: ['$status', failed] }] }, 1, 0] },
        },
        lastAttemptAt: { $max: '$startedAt' },
        lastSuccessAt: { $max: { $cond: [{ $eq: ['$status', 'SUCCESS'] }, '$startedAt', null] } },
        lastStatus: { $last: '$status' },
      },
    },
  ];
}

/** The HTTP status of an integration's latest delivery (one indexed lookup). */
async function lastResponseStatus(collection, orgId, integrationConfigId) {
  const doc = await collection.findOne(
    { orgId, integrationConfigId },
    { sort: { createdAt: -1 }, projection: { responseStatus: 1, 'response.statusCode': 1, partnerEvidence: 1 }, maxTimeMS: QUERY_MAX_TIME_MS }
  );
  if (!doc) return null;
  // Only a real HTTP answer counts: an HL7 acknowledgement or an adapter result is not an HTTP status (issue #19).
  if (doc.partnerEvidence && doc.partnerEvidence.kind && doc.partnerEvidence.kind !== 'http') return null;
  return doc.responseStatus !== undefined && doc.responseStatus !== null
    ? doc.responseStatus
    : (doc.response && doc.response.statusCode) || null;
}

/**
 * One integration's health, from its window row (or no row at all).
 *
 * @param {object|null} row `buildHealthPipeline`'s row, or null for no deliveries.
 * @param {{ now?: Date|number|string, windowDays?: number }} [options]
 */
function classifyHealth(row, { now = Date.now() } = {}) {
  const time = typeof now === 'number' ? now : new Date(now).getTime();
  if (!row || !row.lastAttemptAt) {
    return {
      status: 'never',
      attempts7d: 0,
      failures7d: 0,
      attempts24h: 0,
      failures24h: 0,
      lastAttemptAt: null,
      lastSuccessAt: null,
      silenceHours: null,
      reason: 'No delivery has been recorded for this integration.',
    };
  }

  const lastAttemptAt = new Date(row.lastAttemptAt).getTime();
  const silenceHours = Math.max(0, Math.round((time - lastAttemptAt) / HOUR));

  // A credential that stopped being accepted fails every time with 401/403.
  if (AUTH_STATUSES.has(Number(row.lastResponseStatus)) && Number(row.failures24h) > 0) {
    return {
      status: 'auth-broken',
      attempts7d: row.attempts7d || 0,
      failures7d: row.failures7d || 0,
      attempts24h: row.attempts24h || 0,
      failures24h: row.failures24h || 0,
      lastAttemptAt: new Date(lastAttemptAt).toISOString(),
      lastSuccessAt: row.lastSuccessAt ? new Date(row.lastSuccessAt).toISOString() : null,
      silenceHours,
      reason: `The last attempt was refused with HTTP ${row.lastResponseStatus}.`,
    };
  }

  const attempts24h = Number(row.attempts24h) || 0;
  const failures24h = Number(row.failures24h) || 0;
  if (attempts24h >= MIN_ATTEMPTS_FOR_FAILING && failures24h / attempts24h >= FAILING_RATE) {
    return {
      status: 'failing',
      attempts7d: row.attempts7d || 0,
      failures7d: row.failures7d || 0,
      attempts24h,
      failures24h,
      lastAttemptAt: new Date(lastAttemptAt).toISOString(),
      lastSuccessAt: row.lastSuccessAt ? new Date(row.lastSuccessAt).toISOString() : null,
      silenceHours,
      reason: `${failures24h} of ${attempts24h} attempts in the last 24 hours failed.`,
    };
  }

  // Silence is judged against the integration's own cadence: a step that fired
  // several times this week and then stopped for twice the expected gap (never
  // less than two days) has gone quiet.
  const attempts7d = Number(row.attempts7d) || 0;
  const expectedGapHours = attempts7d > 0 ? (WINDOW_DAYS * 24) / attempts7d : null;
  const silentAfterHours = Math.max(SILENCE_FLOOR_MS / HOUR, (expectedGapHours || 0) * 2);
  if (attempts7d >= 2 && silenceHours >= silentAfterHours) {
    return {
      status: 'silent',
      attempts7d,
      failures7d: row.failures7d || 0,
      attempts24h,
      failures24h,
      lastAttemptAt: new Date(lastAttemptAt).toISOString(),
      lastSuccessAt: row.lastSuccessAt ? new Date(row.lastSuccessAt).toISOString() : null,
      silenceHours,
      reason: `Nothing delivered for ${silenceHours} hours, against a usual gap of ${Math.round(expectedGapHours)} hours.`,
    };
  }

  return {
    status: 'ok',
    attempts7d,
    failures7d: row.failures7d || 0,
    attempts24h,
    failures24h,
    lastAttemptAt: new Date(lastAttemptAt).toISOString(),
    lastSuccessAt: row.lastSuccessAt ? new Date(row.lastSuccessAt).toISOString() : null,
    silenceHours,
    reason: null,
  };
}

/**
 * Health for every integration that has traffic in the window.
 *
 * @returns {Promise<Array<{ integrationId: string } & ReturnType<typeof classifyHealth>>>}
 */
async function integrationHealth(orgId, { now = new Date(), useCache = true } = {}) {
  const normalizedOrgId = require('./helpers').normalizeOrgId(orgId);
  if (!normalizedOrgId) return [];
  const cached = useCache ? healthCache.get(normalizedOrgId) : null;
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.rows;

  const mongodb = require('../mongodb');
  const db = await mongodb.getDbSafe();
  const collection = db.collection('execution_logs');
  const rows = await collection
    .aggregate(buildHealthPipeline(normalizedOrgId, now), { maxTimeMS: QUERY_MAX_TIME_MS })
    .toArray();

  // Only an integration that failed recently can be auth-broken, so only those
  // pay for the extra lookup.
  for (const row of rows) {
    if (Number(row.failures24h) > 0) {
      row.lastResponseStatus = await lastResponseStatus(collection, normalizedOrgId, row._id);
    }
  }

  const result = rows.map((row) => ({
    integrationId: String(row._id),
    ...classifyHealth(row, { now }),
  }));
  healthCache.set(normalizedOrgId, { at: Date.now(), rows: result });
  return result;
}

/** Tests only. */
function __resetHealthCache() {
  healthCache = new Map();
}

module.exports = {
  integrationHealth,
  classifyHealth,
  buildHealthPipeline,
  lastResponseStatus,
  WINDOW_DAYS,
  RECENT_HOURS,
  QUERY_MAX_TIME_MS,
  __resetHealthCache,
};
