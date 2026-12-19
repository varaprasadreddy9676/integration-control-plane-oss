'use strict';

/**
 * Saved views (issue #38): a person's named filters, sort and columns for one list, kept per
 * organization. A view is private to its owner unless the owner shares it with the organization,
 * which needs the views:share permission. Nothing here is ever returned across organizations, and a
 * private view is invisible (not found) to everyone but its owner.
 *
 * Free-text search, client addresses and anything else that can hold personal data are never saved.
 */

const crypto = require('crypto');
const mongodb = require('../mongodb');
const { ValidationError, NotFoundError, ForbiddenError } = require('../utils/errors');
const { normaliseRange, resolveRange } = require('../utils/saved-view-range');

const COLLECTION = 'saved_views';
const MAX_VIEWS_PER_USER_LIST = 50;

// What each list may save. Anything else is dropped, so a view cannot smuggle in a search term.
const FILTER_KEYS = {
  logs: ['status', 'integrationId', 'provider', 'eventType', 'flow', 'direction', 'triggerType', 'errorCategory', 'hour', 'dayOfWeek', 'grouping'],
};
const SORT_FIELDS = { logs: ['createdAt', 'status', 'integrationName', 'attemptCount'] };

const isScalar = (value) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

function sanitizeFilters(list, raw) {
  const allowed = FILTER_KEYS[list];
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of allowed) {
    const value = raw[key];
    if (!isScalar(value)) continue;
    const text = typeof value === 'string' ? value.trim().slice(0, 128) : value;
    if (text === '') continue;
    out[key] = text;
  }
  return out;
}

function sanitizeColumns(raw) {
  const visibility = {};
  if (raw && raw.visibility && typeof raw.visibility === 'object') {
    for (const [key, value] of Object.entries(raw.visibility).slice(0, 100)) {
      if (/^[a-zA-Z0-9_.-]{1,64}$/.test(key) && typeof value === 'boolean') visibility[key] = value;
    }
  }
  const order = Array.isArray(raw && raw.order) ? raw.order.filter((k) => typeof k === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(k)).slice(0, 100) : [];
  return { visibility, order };
}

function normaliseInput(input, existing = null) {
  const list = existing ? existing.list : String(input.list || '').trim();
  if (!FILTER_KEYS[list]) throw new ValidationError('That list does not support saved views');
  const name = String(input.name ?? existing?.name ?? '').trim();
  if (!name) throw new ValidationError('Give the view a name');
  if (name.length > 80) throw new ValidationError('A view name can be at most 80 characters');
  let dateRange;
  try {
    dateRange = normaliseRange(input.dateRange === undefined ? existing?.dateRange : input.dateRange);
  } catch (error) {
    throw new ValidationError(error.message);
  }
  let sort = input.sort === undefined ? existing?.sort || null : input.sort;
  if (sort) {
    if (!SORT_FIELDS[list].includes(sort.field) || !['asc', 'desc'].includes(sort.order)) throw new ValidationError('That sort is not supported');
    sort = { field: sort.field, order: sort.order };
  }
  return {
    list,
    name,
    filters: sanitizeFilters(list, input.filters === undefined ? existing?.filters : input.filters),
    dateRange,
    sort: sort || null,
    columns: sanitizeColumns(input.columns === undefined ? existing?.columns : input.columns),
  };
}

const collection = async () => (await mongodb.getDbSafe()).collection(COLLECTION);
const orgScope = (orgId) => Number(orgId);

const present = (view, userId) => ({
  id: view._id, list: view.list, name: view.name, filters: view.filters, dateRange: view.dateRange, sort: view.sort, columns: view.columns,
  shared: view.shared === true, mine: view.ownerId === String(userId), updatedAt: view.updatedAt,
});

/** The views a person can use for a list: their own, and ones shared with their organization. */
async function list({ orgId, userId, list: listName }) {
  const rows = await (await collection()).find({
    orgId: orgScope(orgId), list: listName, $or: [{ ownerId: String(userId) }, { shared: true }],
  }).sort({ name: 1 }).toArray();
  return rows.map((row) => present(row, userId));
}

async function load(orgId, userId, id) {
  const row = await (await collection()).findOne({ _id: String(id), orgId: orgScope(orgId) });
  if (!row || (row.ownerId !== String(userId) && row.shared !== true)) throw new NotFoundError('View not found');
  return row;
}

const get = async ({ orgId, userId, id }) => present(await load(orgId, userId, id), userId);

async function assertNameFree(col, { orgId, userId, list: listName, name, exceptId }) {
  const clash = await col.findOne({ orgId: orgScope(orgId), ownerId: String(userId), list: listName, name });
  if (clash && clash._id !== exceptId) throw new ValidationError('You already have a view with that name');
}

async function create({ orgId, userId, input, canShare = false, clock = () => new Date() }) {
  const view = normaliseInput(input || {});
  const wantsShare = input.shared === true;
  if (wantsShare && !canShare) throw new ForbiddenError('You do not have permission to share views with the organization');
  const col = await collection();
  if ((await col.countDocuments({ orgId: orgScope(orgId), ownerId: String(userId), list: view.list })) >= MAX_VIEWS_PER_USER_LIST) {
    throw new ValidationError(`You can keep up to ${MAX_VIEWS_PER_USER_LIST} saved views per list`);
  }
  await assertNameFree(col, { orgId, userId, list: view.list, name: view.name });
  const at = clock();
  const row = { _id: crypto.randomUUID(), orgId: orgScope(orgId), ownerId: String(userId), ...view, shared: wantsShare, createdAt: at, updatedAt: at };
  await col.insertOne(row);
  return present(row, userId);
}

async function update({ orgId, userId, id, input, canShare = false, clock = () => new Date() }) {
  const row = await load(orgId, userId, id);
  if (row.ownerId !== String(userId)) throw new ForbiddenError('Only the owner can change a shared view');
  const view = normaliseInput(input || {}, row);
  let shared = row.shared === true;
  if (input.shared !== undefined && (input.shared === true) !== shared) {
    if (!canShare) throw new ForbiddenError('You do not have permission to share views with the organization');
    shared = input.shared === true;
  }
  const col = await collection();
  await assertNameFree(col, { orgId, userId, list: view.list, name: view.name, exceptId: row._id });
  const at = clock();
  await col.updateOne({ _id: row._id, orgId: orgScope(orgId), ownerId: String(userId) }, { $set: { ...view, shared, updatedAt: at } });
  return present({ ...row, ...view, shared, updatedAt: at }, userId);
}

async function remove({ orgId, userId, id }) {
  const row = await load(orgId, userId, id);
  if (row.ownerId !== String(userId)) throw new ForbiddenError('Only the owner can delete a shared view');
  await (await collection()).deleteOne({ _id: row._id, orgId: orgScope(orgId), ownerId: String(userId) });
  return { deleted: true };
}

const QUERY_KEYS = ['status', 'integrationId', 'provider', 'eventType', 'direction', 'triggerType', 'errorCategory'];

/**
 * The exact list query a view stands for, in the parameters the delivery logs list already takes.
 * The same filters typed by hand produce the same query, so a view shows the same rows and count.
 * `range` is the resolved date range, which the screen shows next to the view's name.
 */
function toLogQuery(view, { now = new Date(), timezoneOffset = 0 } = {}) {
  const range = resolveRange(view.dateRange, { now, timezoneOffset });
  const query = {};
  for (const key of QUERY_KEYS) if (view.filters[key] !== undefined) query[key] = view.filters[key];
  if (view.filters.grouping) query.groupBy = view.filters.grouping;
  if (range.start && range.end) {
    query.startDate = range.start;
    query.endDate = range.end;
    query.timezoneOffset = timezoneOffset;
  }
  return { query, range };
}

async function ensureIndexes(db, safeCreateIndexes = (col, specs) => col.createIndexes(specs)) {
  await safeCreateIndexes(db.collection(COLLECTION), [
    { key: { orgId: 1, list: 1, ownerId: 1, name: 1 }, name: 'org_list_owner_name_idx' },
    { key: { orgId: 1, list: 1, shared: 1 }, name: 'org_list_shared_idx' },
  ]);
}

module.exports = { COLLECTION, MAX_VIEWS_PER_USER_LIST, list, get, create, update, remove, toLogQuery, ensureIndexes };
