'use strict';

const mongodb = require('../mongodb');
const { parsePositiveInt } = require('../utils/org-context');
const { ValidationError } = require('../utils/errors');

const COLLECTION = 'workspace_preferences';
const MAX_RECENT_ITEMS = 20;
const MAX_FILTER_KEYS = 40;
const MAX_COLUMN_KEYS = 100;
const VIEW_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const SECTION_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

const SENSITIVE_KEY_PATTERN =
  /(?:password|passphrase|secret|token|apikey|api_key|credential|auth|cookie|payload|body|header|recipient|email|phone|mobile|patient|mrn|ssn|dob|clientip|search|^q$|^query$|^to$|^cc$|^bcc$|^ip$)/i;
const ORG_ID_FILTER_KEY_PATTERN = /(?:Id|Ids)$|^(?:selected|selectedIds|preview|previewId|detail|detailId|inspector|page)$/i;
const EMAIL_VALUE_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const BEARER_OR_JWT_PATTERN = /^(?:Bearer\s+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/i;
const PHONE_VALUE_PATTERN = /(?:\+?\d[\d\s()-]{7,}\d)/;

function defaultPreferences() {
  return {
    filters: {},
    columns: {
      visibility: {},
      order: [],
      widths: {},
    },
    inspector: {},
    recentlyViewed: [],
  };
}

function normalizeUserId(userId) {
  const normalized = String(userId ?? '').trim();
  if (!normalized) {
    throw new ValidationError('userId is required');
  }
  return normalized;
}

function normalizeOrgId(orgId) {
  const parsed = parsePositiveInt(orgId);
  if (!parsed) {
    throw new ValidationError('orgId must be a positive integer');
  }
  return parsed;
}

function normalizeView(view) {
  const normalized = String(view ?? '').trim().toLowerCase();
  if (!VIEW_SLUG_PATTERN.test(normalized)) {
    throw new ValidationError('view must be a valid view identifier');
  }
  return normalized;
}

function isSensitiveValue(value) {
  if (typeof value !== 'string') return false;
  return EMAIL_VALUE_PATTERN.test(value) || BEARER_OR_JWT_PATTERN.test(value);
}

function redactSensitiveText(value, maxLength = 140) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().slice(0, maxLength);
  if (!trimmed) return '';
  return trimmed
    .replace(new RegExp(EMAIL_VALUE_PATTERN.source, 'gi'), '[redacted]')
    .replace(new RegExp(PHONE_VALUE_PATTERN.source, 'g'), '[redacted]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
}

function sanitizeScalar(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim().slice(0, 128);
    if (!trimmed || isSensitiveValue(trimmed)) return undefined;
    return trimmed;
  }
  return undefined;
}

/**
 * Keep only non-sensitive preference filters.
 * When `compatibleOnly` is true (e.g. across org switches), also strip org-bound IDs and selection state.
 */
function sanitizeFilters(rawFilters, { compatibleOnly = false } = {}) {
  if (!rawFilters || typeof rawFilters !== 'object' || Array.isArray(rawFilters)) {
    return {};
  }

  const sanitized = {};
  let count = 0;

  for (const [rawKey, rawValue] of Object.entries(rawFilters)) {
    if (count >= MAX_FILTER_KEYS) break;
    const key = String(rawKey).trim();
    if (!key || key.length > 64) continue;
    if (SENSITIVE_KEY_PATTERN.test(key)) continue;
    if (compatibleOnly && ORG_ID_FILTER_KEY_PATTERN.test(key)) continue;

    if (Array.isArray(rawValue)) {
      const items = rawValue
        .slice(0, 25)
        .map(sanitizeScalar)
        .filter((item) => {
          if (item === undefined) return false;
          if (compatibleOnly && typeof item === 'string' && OBJECT_ID_PATTERN.test(item)) return false;
          return true;
        });
      if (items.length > 0) {
        sanitized[key] = items;
        count += 1;
      }
      continue;
    }

    if (rawValue && typeof rawValue === 'object') {
      continue;
    }

    const scalar = sanitizeScalar(rawValue);
    if (scalar === undefined) continue;
    if (compatibleOnly && typeof scalar === 'string' && OBJECT_ID_PATTERN.test(scalar)) continue;
    sanitized[key] = scalar;
    count += 1;
  }

  return sanitized;
}

function sanitizeColumns(rawColumns, existingColumns = null) {
  const base = existingColumns
    ? {
        visibility: { ...(existingColumns.visibility || {}) },
        order: [...(existingColumns.order || [])],
        widths: { ...(existingColumns.widths || {}) },
      }
    : defaultPreferences().columns;

  if (!rawColumns || typeof rawColumns !== 'object' || Array.isArray(rawColumns)) {
    return base;
  }

  if (rawColumns.visibility && typeof rawColumns.visibility === 'object' && !Array.isArray(rawColumns.visibility)) {
    const visibility = {};
    let count = 0;
    for (const [rawKey, val] of Object.entries(rawColumns.visibility)) {
      if (count >= MAX_COLUMN_KEYS) break;
      const key = String(rawKey).trim();
      if (!key || key.length > 64 || typeof val !== 'boolean') continue;
      visibility[key] = val;
      count += 1;
    }
    base.visibility = visibility;
  }

  if (Array.isArray(rawColumns.order)) {
    const seen = new Set();
    const order = [];
    for (const rawKey of rawColumns.order) {
      if (order.length >= MAX_COLUMN_KEYS) break;
      if (typeof rawKey !== 'string') continue;
      const key = rawKey.trim();
      if (!key || key.length > 64 || seen.has(key)) continue;
      seen.add(key);
      order.push(key);
    }
    base.order = order;
  }

  if (rawColumns.widths && typeof rawColumns.widths === 'object' && !Array.isArray(rawColumns.widths)) {
    const widths = {};
    let count = 0;
    for (const [rawKey, val] of Object.entries(rawColumns.widths)) {
      if (count >= MAX_COLUMN_KEYS) break;
      const key = String(rawKey).trim();
      const num = Number(val);
      if (!key || key.length > 64 || !Number.isFinite(num)) continue;
      widths[key] = Math.round(Math.min(1200, Math.max(48, num)));
      count += 1;
    }
    base.widths = widths;
  }

  return base;
}

function sanitizeInspector(rawInspector, existingInspector = null) {
  const base = existingInspector ? { ...existingInspector } : {};
  if (!rawInspector || typeof rawInspector !== 'object' || Array.isArray(rawInspector)) {
    return base;
  }

  const next = { ...base };
  if (rawInspector.size !== undefined) {
    if (rawInspector.size === null) {
      delete next.size;
    } else {
      const sizeNum = Number(rawInspector.size);
      if (Number.isFinite(sizeNum)) {
        next.size = Math.round(Math.min(1200, Math.max(20, sizeNum)));
      }
    }
  }

  if (rawInspector.section !== undefined) {
    if (rawInspector.section === null || rawInspector.section === '') {
      delete next.section;
    } else if (typeof rawInspector.section === 'string') {
      const section = rawInspector.section.trim();
      if (SECTION_SLUG_PATTERN.test(section)) {
        next.section = section;
      }
    }
  }

  return next;
}

function sanitizeSafePath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '';
  const [pathname] = trimmed.split(/[?#]/, 1);
  if (!pathname || pathname.length > 200) return '';
  return pathname;
}

function sanitizeRecentlyViewedItem(rawItem) {
  if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) return null;

  const id = typeof rawItem.id === 'string' || typeof rawItem.id === 'number'
    ? String(rawItem.id).trim().slice(0, 128)
    : '';
  const type = typeof rawItem.type === 'string' ? rawItem.type.trim().toLowerCase().slice(0, 48) : '';
  const path = sanitizeSafePath(rawItem.path);
  const title = redactSensitiveText(typeof rawItem.title === 'string' ? rawItem.title : '', 140);

  if (!id || !type || !path || !title) return null;

  const subtitle = typeof rawItem.subtitle === 'string' ? redactSensitiveText(rawItem.subtitle, 140) : '';
  const parsedDate = rawItem.viewedAt ? new Date(rawItem.viewedAt) : new Date();
  const viewedAt = Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString();

  return {
    id,
    type,
    title,
    ...(subtitle ? { subtitle } : {}),
    path,
    viewedAt,
  };
}

function sanitizeRecentlyViewed(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const items = [];

  for (const rawItem of rawList) {
    const item = sanitizeRecentlyViewedItem(rawItem);
    if (!item) continue;
    const dedupeKey = `${item.type}:${item.id}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    items.push(item);
    if (items.length >= MAX_RECENT_ITEMS) break;
  }

  return items;
}

function formatDoc(doc) {
  if (!doc) return defaultPreferences();
  return {
    filters: sanitizeFilters(doc.filters),
    columns: sanitizeColumns(doc.columns),
    inspector: sanitizeInspector(doc.inspector),
    recentlyViewed: sanitizeRecentlyViewed(doc.recentlyViewed),
  };
}

async function getPreferences(userId, orgId, view) {
  const normalizedUserId = normalizeUserId(userId);
  const normalizedOrgId = normalizeOrgId(orgId);
  const normalizedView = normalizeView(view);

  const dbClient = await mongodb.getDbSafe();
  const doc = await dbClient.collection(COLLECTION).findOne({
    userId: normalizedUserId,
    orgId: normalizedOrgId,
    view: normalizedView,
  });

  return formatDoc(doc);
}

async function listPreferencesForOrg(userId, orgId) {
  const normalizedUserId = normalizeUserId(userId);
  const normalizedOrgId = normalizeOrgId(orgId);

  const dbClient = await mongodb.getDbSafe();
  const docs = await dbClient
    .collection(COLLECTION)
    .find({ userId: normalizedUserId, orgId: normalizedOrgId })
    .sort({ view: 1 })
    .toArray();

  return docs.map((doc) => ({
    view: doc.view,
    orgId: doc.orgId,
    preferences: formatDoc(doc),
    updatedAt: doc.updatedAt || null,
  }));
}

async function upsertPreferences(userId, orgId, view, patch = {}, { mergeSections = false } = {}) {
  const normalizedUserId = normalizeUserId(userId);
  const normalizedOrgId = normalizeOrgId(orgId);
  const normalizedView = normalizeView(view);

  const dbClient = await mongodb.getDbSafe();
  const collection = dbClient.collection(COLLECTION);
  const existing = await collection.findOne({
    userId: normalizedUserId,
    orgId: normalizedOrgId,
    view: normalizedView,
  });

  const current = formatDoc(existing);
  const next = {
    filters:
      patch.filters !== undefined
        ? sanitizeFilters(patch.filters)
        : current.filters,
    columns:
      patch.columns !== undefined
        ? sanitizeColumns(patch.columns, mergeSections ? current.columns : null)
        : current.columns,
    inspector:
      patch.inspector !== undefined
        ? sanitizeInspector(patch.inspector, mergeSections ? current.inspector : null)
        : current.inspector,
    recentlyViewed:
      patch.recentlyViewed !== undefined
        ? sanitizeRecentlyViewed(patch.recentlyViewed)
        : current.recentlyViewed,
  };

  const now = new Date();
  const result = await collection.findOneAndUpdate(
    { userId: normalizedUserId, orgId: normalizedOrgId, view: normalizedView },
    {
      $set: {
        ...next,
        updatedAt: now,
      },
      $setOnInsert: {
        userId: normalizedUserId,
        orgId: normalizedOrgId,
        view: normalizedView,
        createdAt: now,
      },
    },
    { upsert: true, returnDocument: 'after' }
  );

  return formatDoc(result?.value || next);
}

async function recordRecentlyViewed(userId, orgId, view, rawItem) {
  const normalizedUserId = normalizeUserId(userId);
  const normalizedOrgId = normalizeOrgId(orgId);
  const normalizedView = normalizeView(view);

  const sanitizedItem = sanitizeRecentlyViewedItem(rawItem);
  if (!sanitizedItem) {
    throw new ValidationError('Invalid recently viewed item');
  }

  const dbClient = await mongodb.getDbSafe();
  const collection = dbClient.collection(COLLECTION);
  const existing = await collection.findOne({
    userId: normalizedUserId,
    orgId: normalizedOrgId,
    view: normalizedView,
  });

  const current = formatDoc(existing);
  const dedupeKey = `${sanitizedItem.type}:${sanitizedItem.id}`;
  const merged = [
    sanitizedItem,
    ...current.recentlyViewed.filter((item) => `${item.type}:${item.id}` !== dedupeKey),
  ].slice(0, MAX_RECENT_ITEMS);

  const now = new Date();
  const result = await collection.findOneAndUpdate(
    { userId: normalizedUserId, orgId: normalizedOrgId, view: normalizedView },
    {
      $set: {
        filters: current.filters,
        columns: current.columns,
        inspector: current.inspector,
        recentlyViewed: merged,
        updatedAt: now,
      },
      $setOnInsert: {
        userId: normalizedUserId,
        orgId: normalizedOrgId,
        view: normalizedView,
        createdAt: now,
      },
    },
    { upsert: true, returnDocument: 'after' }
  );

  return formatDoc(result?.value || { ...current, recentlyViewed: merged });
}

async function deletePreferences(userId, orgId, view) {
  const normalizedUserId = normalizeUserId(userId);
  const normalizedOrgId = normalizeOrgId(orgId);
  const normalizedView = normalizeView(view);

  const dbClient = await mongodb.getDbSafe();
  const result = await dbClient.collection(COLLECTION).deleteOne({
    userId: normalizedUserId,
    orgId: normalizedOrgId,
    view: normalizedView,
  });
  return (result?.deletedCount || 0) > 0;
}

async function deleteOrganizationPreferences(orgId) {
  const normalizedOrgId = normalizeOrgId(orgId);
  const dbClient = await mongodb.getDbSafe();
  const result = await dbClient.collection(COLLECTION).deleteMany({ orgId: normalizedOrgId });
  return result?.deletedCount || 0;
}

module.exports = {
  COLLECTION,
  defaultPreferences,
  normalizeView,
  sanitizeFilters,
  sanitizeColumns,
  sanitizeInspector,
  sanitizeRecentlyViewedItem,
  sanitizeRecentlyViewed,
  getPreferences,
  listPreferencesForOrg,
  upsertPreferences,
  recordRecentlyViewed,
  deletePreferences,
  deleteOrganizationPreferences,
};
