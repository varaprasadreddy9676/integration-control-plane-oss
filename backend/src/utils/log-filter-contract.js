'use strict';

/**
 * One filter contract for the delivery logs list, its counts and its exports (issue #20).
 * Every one of them reads filters through this module and says, in its response, which
 * filters it applied and what it counted, so two screens can never answer different questions
 * with the same words.
 *
 * Units, from the finest to the coarsest:
 *   attempt      one send of one destination (a retry is a second attempt)
 *   destination  one delivery to one destination, however many attempts it took
 *   message      one source event, however many destinations it fans out to
 */

const STATUSES = ['PENDING', 'QUEUED', 'SUCCESS', 'FAILED', 'RETRYING', 'SKIPPED', 'ABANDONED', 'HELD'];
// The names the console uses for groups of statuses.
const STATUS_ALIASES = { PENDING_OR_RETRYING: ['PENDING', 'RETRYING'] };

const GROUPINGS = ['message', 'destination', 'attempt'];
// 'log' is what the console sent before there were three names for it: one row per delivery.
const GROUPING_ALIASES = { log: 'destination', delivery: 'destination', '': 'destination' };
const UNIT_BY_GROUPING = { message: 'messages', destination: 'destination_deliveries', attempt: 'attempts' };

/** The set of statuses a request asks for: a comma list, an array or an alias. Empty means all. */
function parseStatusSet(value) {
  if (value === undefined || value === null || value === '') return [];
  const parts = (Array.isArray(value) ? value : String(value).split(','))
    .map((part) => String(part).trim().toUpperCase())
    .filter(Boolean);
  const set = new Set();
  for (const part of parts) {
    for (const status of STATUS_ALIASES[part] || [part]) set.add(status);
  }
  return [...set];
}

/** `message | destination | attempt`; anything else falls back to one row per destination delivery. */
function normaliseGrouping(value) {
  const key = String(value || '').toLowerCase();
  if (GROUPINGS.includes(key)) return key;
  return GROUPING_ALIASES[key] || 'destination';
}

/** The filters as they were applied, in the form a client can send back. */
function appliedFilters(filters = {}, grouping) {
  const out = {};
  const statuses = parseStatusSet(filters.status);
  if (statuses.length) out.statuses = statuses;
  for (const key of ['integrationConfigId', 'provider', 'eventType', 'direction', 'triggerType', 'errorCategory', 'search']) {
    if (filters[key]) out[key] = filters[key];
  }
  if (filters.startDate || filters.endDate) {
    out.time = { start: filters.startDate || null, end: filters.endDate || null, timezoneOffset: filters.timezoneOffset ?? null };
  }
  out.grouping = normaliseGrouping(grouping ?? filters.groupBy);
  return out;
}

/** The envelope every list or count response carries. `total: null` means it was not counted. */
function describeResponse({ filters, grouping, total, asOf = new Date() }) {
  const normalised = normaliseGrouping(grouping ?? (filters && filters.groupBy));
  const known = Number.isFinite(total);
  return {
    appliedFilters: appliedFilters(filters, normalised),
    unit: UNIT_BY_GROUPING[normalised],
    asOf: (asOf instanceof Date ? asOf : new Date(asOf)).toISOString(),
    ...(known ? { total } : { totalUnknown: true }),
  };
}

const attemptsOf = (row) => Math.max(1, Number(row && row.attemptCount) || 1);

/**
 * messages, destination deliveries and attempts for a set of delivery log rows.
 * One log row is one destination delivery; its attemptCount is how many sends it took.
 */
function countUnits(rows) {
  const messages = new Set();
  let destinationDeliveries = 0;
  let attempts = 0;
  for (const row of rows || []) {
    messages.add(String(row.messageId || row.eventId || row._id || row.id));
    destinationDeliveries += 1;
    attempts += attemptsOf(row);
  }
  return { messages: messages.size, destinationDeliveries, attempts };
}

/**
 * The same three counts as a MongoDB pipeline tail, for any collection of delivery log rows
 * already narrowed by $match. Used by the logs stats and the analytics overview so they agree.
 */
function unitCountStages() {
  return [
    {
      $group: {
        _id: { $ifNull: ['$messageId', { $ifNull: ['$eventId', { $toString: '$_id' }] }] },
        destinationDeliveries: { $sum: 1 },
        attempts: { $sum: { $max: [1, { $ifNull: ['$attemptCount', 1] }] } },
      },
    },
    {
      $group: {
        _id: null,
        messages: { $sum: 1 },
        destinationDeliveries: { $sum: '$destinationDeliveries' },
        attempts: { $sum: '$attempts' },
      },
    },
  ];
}

/** The `counts` object a response carries, from the pipeline's single row (or none). */
function unitCountsFromRow(row) {
  return {
    messages: (row && row.messages) || 0,
    destinationDeliveries: (row && row.destinationDeliveries) || 0,
    attempts: (row && row.attempts) || 0,
  };
}

module.exports = {
  STATUSES,
  GROUPINGS,
  UNIT_BY_GROUPING,
  parseStatusSet,
  normaliseGrouping,
  appliedFilters,
  describeResponse,
  countUnits,
  unitCountStages,
  unitCountsFromRow,
};
