'use strict';

/**
 * Secure search over records (issue #37).
 *
 *  - Permission-checked per kind of result: a caller only ever gets results of kinds they may view.
 *  - Tenant-isolated: every query is scoped to the caller's organization.
 *  - Masked: results carry a name, a status and a link made of a record id. Never a payload, recipient,
 *    credential or target URL, and addresses or numbers inside a name are masked.
 *  - Personal identifiers (addresses, phone numbers) are not searched. Trying to is logged, without the term.
 *  - The term is never echoed, never placed in a link, and never logged.
 */

const crypto = require('crypto');
const mongodb = require('../mongodb');
const { userHasPermission } = require('../rbac/permissions');
const { ValidationError, AppError } = require('../utils/errors');

const MIN_TERM = 2;
const MIN_NAME_TERM = 3;
const MAX_TERM = 64;
const PER_KIND = 5;
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60 * 1000;

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_IN_TEXT = /\+?\d[\d\s().-]{7,}\d/g;
const BEARER = /\b(?:Bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.?[\w-]*)/g;
const URL_CREDENTIALS = /\/\/[^/\s:@]+:[^/\s@]+@/g;

/** Masks anything in a returned name or label that looks like an address, number or credential. */
function mask(value) {
  if (typeof value !== 'string') return '';
  return value.replace(URL_CREDENTIALS, '//[masked]@').replace(BEARER, '[masked]').replace(EMAIL, '[masked]').replace(PHONE_IN_TEXT, '[masked]').slice(0, 120);
}

/** A term that is a personal identifier or a credential: never searched. */
function isIdentifier(term) {
  if (/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(term)) return true;
  if (/^(?:Bearer\s|eyJ[\w-]+\.)/i.test(term)) return true;
  return /^\+?[\d\s().-]+$/.test(term) && term.replace(/\D/g, '').length >= 7;
}

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function normaliseTerm(raw) {
  if (typeof raw !== 'string') throw new ValidationError('Enter something to search for');
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips control characters from search input on purpose
  const term = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (term.length < MIN_TERM) throw new ValidationError(`Enter at least ${MIN_TERM} characters`);
  if (term.length > MAX_TERM) throw new ValidationError(`Search terms can be at most ${MAX_TERM} characters`);
  return term;
}

const attempts = new Map();
function checkRate(userKey, now = Date.now()) {
  const recent = (attempts.get(userKey) || []).filter((at) => now - at < RATE_WINDOW_MS);
  if (recent.length >= RATE_LIMIT) {
    attempts.set(userKey, recent);
    throw new AppError('You are searching too fast. Wait a moment and try again.', 429, 'RATE_LIMITED');
  }
  recent.push(now);
  attempts.set(userKey, recent);
}
const resetLimiter = () => attempts.clear();

const idOf = (row) => String(row._id);
/** A record id typed by the person: stored ids are ObjectIds, so a 24-hex term matches either form. */
function idClauses(term) {
  const clauses = [{ _id: term }];
  if (/^[a-f0-9]{24}$/i.test(term)) {
    const objectId = mongodb.toObjectId(term);
    if (objectId) clauses.push({ _id: objectId });
  }
  return clauses;
}
const when = (value) => (value ? new Date(value).toISOString() : null);

async function find(db, collection, filter, projection, sort) {
  let cursor = db.collection(collection).find(filter).project(projection);
  if (sort) cursor = cursor.sort(sort);
  return cursor.limit(PER_KIND).toArray();
}

/**
 * Search for `rawTerm` as `user` in organization `orgId`.
 * `audit` records a sensitive lookup (it is given a hash of the term, never the term).
 */
async function runSearch({ orgId, user, rawTerm, audit = null, meta = {} }) {
  const term = normaliseTerm(rawTerm);
  const org = Number(orgId);
  checkRate(`${org}:${user.id}`);

  if (isIdentifier(term)) {
    if (audit) {
      await audit({
        action: 'search.sensitive_lookup', resourceType: 'search', user, orgId: org,
        metadata: { reason: 'identifier', termHash: crypto.createHash('sha256').update(term.toLowerCase()).digest('hex').slice(0, 16), length: term.length },
        ...meta,
      });
    }
    return { results: [], searched: [], limited: false, restricted: { reason: 'IDENTIFIER_NOT_SEARCHABLE', message: 'Addresses and phone numbers cannot be searched here.' } };
  }

  const db = await mongodb.getDbSafe();
  const limited = term.length < MIN_NAME_TERM;
  const name = limited ? null : { $regex: escapeRegex(term), $options: 'i' };
  const prefix = limited ? null : { $regex: `^${escapeRegex(term)}`, $options: 'i' };
  const results = [];
  const searched = [];

  if (userHasPermission(user, 'integration:view')) {
    searched.push('integrations');
    const filter = { orgId: org, direction: { $in: ['OUTBOUND', 'INBOUND', null] }, $or: [...idClauses(term), ...(name ? [{ name }, { type: prefix }] : [])] };
    for (const row of await find(db, 'integration_configs', filter, { name: 1, type: 1, direction: 1, isActive: 1 })) {
      results.push({ kind: 'integration', id: idOf(row), title: mask(row.name), subtitle: [row.direction === 'INBOUND' ? 'Inbound' : 'Outbound', row.isActive === false ? 'inactive' : null].filter(Boolean).join(' · '), link: `/integrations/${idOf(row)}` });
    }
  }

  if (userHasPermission(user, 'scheduled:view')) {
    searched.push('jobs');
    const filter = { orgId: org, direction: { $in: ['SCHEDULED', 'SCRIPT_JOB'] }, $or: [...idClauses(term), ...(name ? [{ name }] : [])] };
    for (const row of await find(db, 'integration_configs', filter, { name: 1, direction: 1, isActive: 1 })) {
      results.push({ kind: 'job', id: idOf(row), title: mask(row.name), subtitle: [row.direction === 'SCRIPT_JOB' ? 'Script job' : 'Scheduled job', row.isActive === false ? 'inactive' : null].filter(Boolean).join(' · '), link: `/scheduled-jobs/${idOf(row)}` });
    }
  }

  if (userHasPermission(user, 'logs:view')) {
    searched.push('deliveries');
    // Exact matches on identifiers only: a delivery id, the event it came from, or its trace.
    const filter = { orgId: org, $or: [...idClauses(term), { eventId: term }, { correlationId: term }] };
    for (const row of await find(db, 'execution_logs', filter, { eventId: 1, integrationName: 1, status: 1, createdAt: 1 }, { createdAt: -1 })) {
      results.push({ kind: 'delivery', id: idOf(row), title: `Delivery ${idOf(row).slice(-8)}`, subtitle: [mask(row.integrationName), row.status, when(row.createdAt)].filter(Boolean).join(' · '), link: `/logs/${idOf(row)}` });
    }
  }

  if (userHasPermission(user, 'event_catalogue:view')) {
    searched.push('events');
    const filter = { orgId: org, $or: [{ eventId: term }, ...(prefix ? [{ eventType: prefix }] : [])] };
    for (const row of await find(db, 'event_audit', filter, { eventId: 1, eventType: 1, status: 1, receivedAt: 1 }, { receivedAt: -1 })) {
      results.push({ kind: 'event', id: String(row.eventId || idOf(row)), title: mask(row.eventType), subtitle: [row.status, when(row.receivedAt)].filter(Boolean).join(' · '), link: `/events?eventId=${encodeURIComponent(row.eventId || idOf(row))}` });
    }
  }

  return { results, searched, limited };
}

module.exports = { runSearch, mask, isIdentifier, resetLimiter, PER_KIND, RATE_LIMIT };
