'use strict';
const { log, logError } = require('../logger');
const mongodb = require('../mongodb');
const { parsePositiveInt } = require('../utils/org-context');
const { useMongo, normalizeOrgId, addOrgScope, fallbackDisabledError } = require('./helpers');
const { applyCursorHint } = require('../utils/index-hints');
const { withoutIdentityFields } = require('../utils/identity-fields');

/**
 * Map MongoDB lookup document to API format
 */
function mapLookupFromMongo(doc) {
  const orgUnitRid = doc.orgUnitRid ?? doc.entityRid ?? null;
  return {
    id: doc._id.toString(),
    orgId: doc.orgId || doc.entityParentRid || null,
    orgUnitRid,
    type: doc.type,
    source: doc.source,
    target: doc.target,
    description: doc.description,
    category: doc.category,
    usageCount: doc.usageCount || 0,
    lastUsedAt: doc.lastUsedAt?.toISOString() || null,
    importedFrom: doc.importedFrom || null,
    importedAt: doc.importedAt?.toISOString() || null,
    isActive: doc.isActive !== false,
    createdAt: doc.createdAt?.toISOString() || new Date().toISOString(),
    updatedAt: doc.updatedAt?.toISOString() || new Date().toISOString(),
  };
}

function normalizeLookupSource(source = {}) {
  const rawId = source.id !== undefined && source.id !== null ? String(source.id).trim() : null;
  const rawKey = source.key !== undefined && source.key !== null ? String(source.key).trim() : null;
  const canonicalKey = rawKey || rawId;

  return {
    ...source,
    id: canonicalKey,
    key: canonicalKey,
    rawId: rawKey && rawId && rawId !== rawKey ? rawId : source.rawId || null,
  };
}

function normalizeLookupTarget(target = {}) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    return { id: target };
  }
  return { ...target };
}

function buildScopedLookupMatch(type, matchValue, normalizedOrgId, normalizedOrgUnitRid, fieldPath) {
  const scopedFieldMatchers = [{ [fieldPath]: matchValue }];
  if (fieldPath === 'source.id') {
    scopedFieldMatchers.push({ 'source.key': matchValue });
  }

  const scopeQuery = normalizedOrgUnitRid
    ? { $or: [{ orgUnitRid: normalizedOrgUnitRid }, { entityRid: normalizedOrgUnitRid }] }
    : {
        $or: [
          { orgUnitRid: null },
          { orgUnitRid: { $exists: false }, entityRid: null },
          { orgUnitRid: { $exists: false }, entityRid: { $exists: false } },
          { entityRid: null },
          { entityRid: { $exists: false } },
        ],
      };

  return addOrgScope(
    {
      ...scopeQuery,
      type,
      isActive: true,
      $and: [{ $or: scopedFieldMatchers }],
    },
    normalizedOrgId
  );
}

function extractTargetValue(target = {}, targetField = 'id') {
  if (!targetField) return target;
  const parts = String(targetField).split('.');
  let current = target;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return null;
    }
    current = current[part];
  }
  return current ?? null;
}

function buildLookupListQuery(normalizedOrgId, filters) {
  const query = {};

  if (filters.type) {
    query.type = filters.type;
  }
  const filteredOrgUnitRid =
    filters.orgUnitRid !== undefined
      ? filters.orgUnitRid
      : filters.entityRid !== undefined
        ? filters.entityRid
        : undefined;
  if (filteredOrgUnitRid !== undefined) {
    query.$or = [{ orgUnitRid: filteredOrgUnitRid }, { entityRid: filteredOrgUnitRid }];
  }
  if (filters.category) {
    query.category = filters.category;
  }
  if (filters.isActive !== undefined) {
    query.isActive = filters.isActive;
  }
  if (filters.search) {
    query.$text = { $search: filters.search };
  }

  addOrgScope(query, normalizedOrgId);
  return query;
}

const LOOKUP_LIST_MAX = 10000;

/**
 * List lookups with filters: one page (`page` from 1, `limit` rows)
 */
async function listLookups(orgId, filters = {}) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return [];

  if (!useMongo()) {
    return fallbackDisabledError('listLookups:fallback');
  }

  try {
    const db = await mongodb.getDbSafe();
    const query = buildLookupListQuery(normalizedOrgId, filters);
    const limit = filters.limit || LOOKUP_LIST_MAX;
    let cursor = applyCursorHint(db.collection('lookups').find(query), 'idx_list')
      // Rows of one import share updatedAt: _id keeps the pages from overlapping.
      .sort({ updatedAt: -1, _id: -1 });
    if (filters.page > 1) cursor = cursor.skip((filters.page - 1) * limit);
    const lookups = await cursor.limit(limit).toArray();

    return lookups.map(mapLookupFromMongo);
  } catch (err) {
    logError(err, { scope: 'listLookups', filters });
    throw err;
  }
}

/** How many lookups the same filters match, on all pages together. */
async function countLookups(orgId, filters = {}) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return 0;
  if (!useMongo()) return fallbackDisabledError('countLookups:fallback');
  const db = await mongodb.getDbSafe();
  return db.collection('lookups').countDocuments(buildLookupListQuery(normalizedOrgId, filters), { hint: 'idx_list' });
}

/**
 * Walk every lookup matching the supplied export filters without materializing
 * the result set. Export callers own presentation and can stop on disconnect.
 */
const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The lookups screen's search, as a query: a case-insensitive substring of the source or target id
 * or label, or of the type. The export uses this so it writes what the screen shows (issue #20).
 */
function addLookupSearch(query, search) {
  const text = String(search || '').trim();
  if (!text) return;
  const pattern = new RegExp(escapeRegex(text), 'i');
  const clause = { $or: ['source.id', 'target.id', 'type', 'source.label', 'target.label'].map((field) => ({ [field]: pattern })) };
  query.$and = [...(query.$and || []), clause];
}

/** `parent`: mappings that apply to the whole organisation; `entity`: mappings for one unit. */
function addLookupHierarchy(query, hierarchy) {
  const unset = { $in: [null] }; // matches null and a missing field
  if (hierarchy === 'parent') query.$and = [...(query.$and || []), { orgUnitRid: unset }, { entityRid: unset }];
  else if (hierarchy === 'entity') query.$and = [...(query.$and || []), { $or: [{ orgUnitRid: { $nin: [null] } }, { entityRid: { $nin: [null] } }] }];
}

async function streamLookupsForExport(orgId, filters = {}, onLookup, options = {}) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return 0;
  if (!useMongo()) return fallbackDisabledError('streamLookupsForExport:fallback');

  const query = {};
  if (filters.type) query.type = filters.type;
  const orgUnitRid = filters.orgUnitRid ?? filters.entityRid;
  if (orgUnitRid !== undefined) query.$or = [{ orgUnitRid }, { entityRid: orgUnitRid }];
  if (filters.category) query.category = filters.category;
  if (filters.isActive !== undefined) query.isActive = filters.isActive;
  if (filters.search) addLookupSearch(query, filters.search);
  addLookupHierarchy(query, filters.hierarchy);
  addOrgScope(query, normalizedOrgId);

  const db = await mongodb.getDbSafe();
  const cursor = applyCursorHint(db.collection('lookups').find(query, { noCursorTimeout: true }), 'idx_list')
    .sort({ updatedAt: -1, _id: -1 })
    .batchSize(250);
  let processed = 0;
  try {
    for await (const doc of cursor) {
      if (options.shouldStop?.()) break;
      await onLookup(mapLookupFromMongo(doc));
      processed += 1;
    }
    return processed;
  } finally {
    await cursor.close?.();
  }
}

/**
 * Get single lookup by ID
 */
async function getLookup(id) {
  if (!useMongo()) {
    return fallbackDisabledError('getLookup:fallback');
  }

  try {
    const db = await mongodb.getDbSafe();
    const lookup = await db.collection('lookups').findOne({ _id: mongodb.toObjectId(id) });

    return lookup ? mapLookupFromMongo(lookup) : null;
  } catch (err) {
    logError(err, { scope: 'getLookup', id });
    throw err;
  }
}

/**
 * Create new lookup
 */
async function addLookup(orgId, payload) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) {
    throw new Error('orgId is required');
  }

  if (!useMongo()) {
    return fallbackDisabledError('addLookup:fallback');
  }

  try {
    const db = await mongodb.getDbSafe();
    const now = new Date();

    const normalizedOrgUnitRid =
      payload.orgUnitRid !== undefined
        ? parsePositiveInt(payload.orgUnitRid)
        : payload.entityRid !== undefined
          ? parsePositiveInt(payload.entityRid)
          : null;

    const lookup = {
      orgId: normalizeOrgId(payload.orgId || normalizedOrgId),
      orgUnitRid: normalizedOrgUnitRid,
      type: payload.type,
      source: normalizeLookupSource(payload.source),
      target: normalizeLookupTarget(payload.target),
      description: payload.description || null,
      category: payload.category || null,
      usageCount: 0,
      lastUsedAt: null,
      importedFrom: payload.importedFrom || null,
      importedAt: payload.importedAt ? new Date(payload.importedAt) : null,
      isActive: payload.isActive !== false,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('lookups').insertOne(lookup);
    lookup._id = result.insertedId;

    log('info', 'Lookup created', {
      id: result.insertedId.toString(),
      type: payload.type,
      sourceId: payload.source.key || payload.source.id,
    });

    return mapLookupFromMongo(lookup);
  } catch (err) {
    // Handle duplicate key error
    if (err.code === 11000) {
      throw new Error('Duplicate lookup: A mapping with the same key already exists');
    }
    logError(err, { scope: 'addLookup', orgId: normalizedOrgId });
    throw err;
  }
}

/**
 * Update existing lookup
 */
async function updateLookup(orgId, id, patch) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return null;

  if (!useMongo()) {
    return fallbackDisabledError('updateLookup:fallback');
  }

  try {
    const db = await mongodb.getDbSafe();
    const now = new Date();

    const updateDoc = {
      ...withoutIdentityFields(patch),
      orgId: normalizedOrgId, // a mapping never moves to another organization
      updatedAt: now,
    };
    if (Object.prototype.hasOwnProperty.call(updateDoc, 'source')) {
      updateDoc.source = normalizeLookupSource(updateDoc.source);
    }
    if (Object.prototype.hasOwnProperty.call(updateDoc, 'target')) {
      updateDoc.target = normalizeLookupTarget(updateDoc.target);
    }
    if (
      Object.prototype.hasOwnProperty.call(updateDoc, 'orgUnitRid') ||
      Object.prototype.hasOwnProperty.call(updateDoc, 'entityRid')
    ) {
      const normalizedOrgUnitRid =
        updateDoc.orgUnitRid !== undefined
          ? parsePositiveInt(updateDoc.orgUnitRid)
          : updateDoc.entityRid !== undefined
            ? parsePositiveInt(updateDoc.entityRid)
            : null;
      updateDoc.orgUnitRid = normalizedOrgUnitRid;
      delete updateDoc.entityRid;
    }

    await db
      .collection('lookups')
      .updateOne(addOrgScope({ _id: mongodb.toObjectId(id) }, normalizedOrgId), { $set: updateDoc });

    const updated = await getLookup(id);
    return updated && updated.orgId === normalizedOrgId ? updated : null;
  } catch (err) {
    // Handle duplicate key error
    if (err.code === 11000) {
      throw new Error('Duplicate lookup: A mapping with the same key already exists');
    }
    logError(err, { scope: 'updateLookup', id });
    throw err;
  }
}

/**
 * Delete lookup
 */
async function deleteLookup(orgId, id) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return false;

  if (!useMongo()) {
    return fallbackDisabledError('deleteLookup:fallback');
  }

  try {
    const db = await mongodb.getDbSafe();
    const result = await db.collection('lookups').deleteOne({
      ...addOrgScope({ _id: mongodb.toObjectId(id) }, normalizedOrgId),
    });

    return result.deletedCount > 0;
  } catch (err) {
    logError(err, { scope: 'deleteLookup', id });
    throw err;
  }
}

/**
 * Bulk create or update lookups (for import)
 * Uses versioned replace: deactivate old + insert new
 */
async function bulkCreateLookups(orgId, lookups, options = {}) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) {
    throw new Error('orgId is required');
  }

  if (!useMongo()) {
    return fallbackDisabledError('bulkCreateLookups:fallback');
  }

  try {
    const db = await mongodb.getDbSafe();
    const now = new Date();
    const { mode, type } = options;
    const orgUnitRid =
      options.orgUnitRid !== undefined
        ? options.orgUnitRid
        : options.entityRid !== undefined
          ? options.entityRid
          : undefined;

    // If mode=replace, deactivate ALL existing active mappings for this type+scope
    if (mode === 'replace' && type) {
      const query = addOrgScope({ type, isActive: true }, normalizedOrgId);
      if (orgUnitRid !== undefined) {
        query.$or = [{ orgUnitRid }, { entityRid: orgUnitRid }];
      }
      await db.collection('lookups').updateMany(query, { $set: { isActive: false, updatedAt: now } });
      log('info', 'Deactivated existing lookups for replace mode', { orgId: normalizedOrgId, type, orgUnitRid });
    }

    let insertedCount = 0;
    let updatedCount = 0;
    const errors = [];

    for (const lookupData of lookups) {
      try {
        const normalizedOrgUnitRid =
          lookupData.orgUnitRid !== undefined
            ? parsePositiveInt(lookupData.orgUnitRid)
            : lookupData.entityRid !== undefined
              ? parsePositiveInt(lookupData.entityRid)
              : null;
        // Check for existing active mapping
        const existingQuery = {
          $or: [{ orgUnitRid: normalizedOrgUnitRid }, { entityRid: normalizedOrgUnitRid }],
          type: lookupData.type,
          $and: [
            {
              $or: [
                { 'source.id': normalizeLookupSource(lookupData.source).id },
                { 'source.key': normalizeLookupSource(lookupData.source).key },
              ],
            },
          ],
          isActive: true,
        };
        // The caller's organization always wins: an orgId inside a row must not reach another organization.
        addOrgScope(existingQuery, normalizedOrgId);

        const existing = await db.collection('lookups').findOne(existingQuery);

        if (existing) {
          // Deactivate old version
          await db
            .collection('lookups')
            .updateOne({ _id: existing._id }, { $set: { isActive: false, updatedAt: now } });
          updatedCount++;
        }

        // Insert new version
        const lookup = {
          orgId: normalizedOrgId,
          orgUnitRid: normalizedOrgUnitRid,
          type: lookupData.type,
          source: normalizeLookupSource(lookupData.source),
          target: normalizeLookupTarget(lookupData.target),
          description: lookupData.description || null,
          category: lookupData.category || null,
          usageCount: 0,
          lastUsedAt: null,
          importedFrom: lookupData.importedFrom || null,
          importedAt: lookupData.importedAt ? new Date(lookupData.importedAt) : now,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        };

        await db.collection('lookups').insertOne(lookup);
        insertedCount++;
      } catch (err) {
        errors.push({
          sourceId: lookupData.source?.key || lookupData.source?.id,
          error: err.message,
        });
        log('warn', 'Failed to insert lookup', {
          sourceId: lookupData.source?.key || lookupData.source?.id,
          error: err.message,
        });
      }
    }

    log('info', 'Bulk lookup import completed', {
      orgId,
      normalizedOrgId,
      requested: lookups.length,
      inserted: insertedCount,
      updated: updatedCount,
      errors: errors.length,
    });

    return {
      insertedCount,
      updatedCount,
      errors,
    };
  } catch (err) {
    logError(err, { scope: 'bulkCreateLookups' });
    throw err;
  }
}

/**
 * Bulk delete lookups
 */
async function bulkDeleteLookups(orgId, ids) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return { deletedCount: 0, failedIds: ids };

  if (!useMongo()) {
    return fallbackDisabledError('bulkDeleteLookups:fallback');
  }

  try {
    const db = await mongodb.getDbSafe();
    const objectIds = [];
    const failedIds = [];

    for (const id of ids) {
      try {
        objectIds.push(mongodb.toObjectId(id));
      } catch (err) {
        failedIds.push(id);
        log('warn', 'Invalid lookup ID in bulk delete', { id, error: err.message });
      }
    }

    if (objectIds.length === 0) {
      return { deletedCount: 0, failedIds };
    }

    const result = await db.collection('lookups').deleteMany({
      _id: { $in: objectIds },
      ...addOrgScope({}, normalizedOrgId),
    });

    log('info', 'Bulk lookup delete completed', {
      scope: 'bulkDeleteLookups',
      requested: ids.length,
      deleted: result.deletedCount,
      failed: failedIds.length,
    });

    return {
      deletedCount: result.deletedCount,
      failedIds,
    };
  } catch (err) {
    logError(err, { scope: 'bulkDeleteLookups' });
    return { deletedCount: 0, failedIds: ids };
  }
}

/**
 * Resolve lookup with hierarchy support
 * Step 1: Try entity-specific mapping
 * Step 2: Fallback to parent-level mapping
 */
async function resolveLookup(sourceId, type, orgId, orgUnitRid, targetField = 'id') {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return null;
  const normalizedOrgUnitRid = orgUnitRid !== undefined ? parsePositiveInt(orgUnitRid) : null;
  const matchValue = sourceId !== undefined && sourceId !== null ? String(sourceId).trim() : '';
  if (!matchValue) return null;

  if (!useMongo()) {
    return null;
  }

  try {
    const db = await mongodb.getDbSafe();

    const LOOKUP_QUERY_TIMEOUT = { maxTimeMS: 5000 };

    // Step 1: Try entity-specific mapping (highest priority)
    if (normalizedOrgUnitRid) {
      const entitySpecific = await db
        .collection('lookups')
        .findOne(
          buildScopedLookupMatch(type, matchValue, normalizedOrgId, normalizedOrgUnitRid, 'source.id'),
          LOOKUP_QUERY_TIMEOUT
        );

      if (entitySpecific) {
        // Update usage tracking (non-blocking)
        db.collection('lookups')
          .updateOne(
            { _id: entitySpecific._id },
            {
              $inc: { usageCount: 1 },
              $set: { lastUsedAt: new Date() },
            }
          )
          .catch((err) => log('warn', 'Failed to update lookup usage', { error: err.message }));

        return extractTargetValue(entitySpecific.target, targetField);
      }
    }

    // Step 2: Fallback to parent-level mapping
    const parentLevel = await db
      .collection('lookups')
      .findOne(buildScopedLookupMatch(type, matchValue, normalizedOrgId, null, 'source.id'), LOOKUP_QUERY_TIMEOUT);

    if (parentLevel) {
      // Update usage tracking (non-blocking)
      db.collection('lookups')
        .updateOne(
          { _id: parentLevel._id },
          {
            $inc: { usageCount: 1 },
            $set: { lastUsedAt: new Date() },
          }
        )
        .catch((err) => log('warn', 'Failed to update lookup usage', { error: err.message }));

      return extractTargetValue(parentLevel.target, targetField);
    }

    // Step 3: No mapping found
    return null;
  } catch (err) {
    logError(err, { scope: 'resolveLookup', sourceId, type });
    return null;
  }
}

async function resolveLookupObject(sourceId, type, orgId, orgUnitRid) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return null;
  const normalizedOrgUnitRid = orgUnitRid !== undefined ? parsePositiveInt(orgUnitRid) : null;
  const matchValue = sourceId !== undefined && sourceId !== null ? String(sourceId).trim() : '';
  if (!matchValue) return null;

  if (!useMongo()) {
    return null;
  }

  try {
    const db = await mongodb.getDbSafe();

    if (normalizedOrgUnitRid) {
      const entitySpecific = await db
        .collection('lookups')
        .findOne(buildScopedLookupMatch(type, matchValue, normalizedOrgId, normalizedOrgUnitRid, 'source.id'));

      if (entitySpecific) {
        db.collection('lookups')
          .updateOne(
            { _id: entitySpecific._id },
            {
              $inc: { usageCount: 1 },
              $set: { lastUsedAt: new Date() },
            }
          )
          .catch((err) => log('warn', 'Failed to update lookup usage', { error: err.message }));

        return entitySpecific.target || null;
      }
    }

    const parentLevel = await db
      .collection('lookups')
      .findOne(buildScopedLookupMatch(type, matchValue, normalizedOrgId, null, 'source.id'));

    if (parentLevel) {
      db.collection('lookups')
        .updateOne(
          { _id: parentLevel._id },
          {
            $inc: { usageCount: 1 },
            $set: { lastUsedAt: new Date() },
          }
        )
        .catch((err) => log('warn', 'Failed to update lookup usage', { error: err.message }));

      return parentLevel.target || null;
    }

    return null;
  } catch (err) {
    logError(err, { scope: 'resolveLookupObject', sourceId, type });
    return null;
  }
}

/**
 * Reverse lookup with hierarchy support
 */
async function reverseLookup(targetId, type, orgId, orgUnitRid) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return null;
  const normalizedOrgUnitRid = orgUnitRid !== undefined ? parsePositiveInt(orgUnitRid) : null;

  if (!useMongo()) {
    return null;
  }

  try {
    const db = await mongodb.getDbSafe();

    // Step 1: Try entity-specific mapping
    if (normalizedOrgUnitRid) {
      const entitySpecific = await db.collection('lookups').findOne(
        addOrgScope(
          {
            $or: [{ orgUnitRid: normalizedOrgUnitRid }, { entityRid: normalizedOrgUnitRid }],
            type,
            'target.id': targetId,
            isActive: true,
          },
          normalizedOrgId
        )
      );

      if (entitySpecific) {
        return {
          sourceId: entitySpecific.source.id,
          scope: 'entity',
        };
      }
    }

    // Step 2: Fallback to parent-level mapping
    const parentLevel = await db.collection('lookups').findOne(
      addOrgScope(
        {
          $or: [
            { orgUnitRid: null },
            { orgUnitRid: { $exists: false }, entityRid: null },
            { orgUnitRid: { $exists: false }, entityRid: { $exists: false } },
            { entityRid: null },
            { entityRid: { $exists: false } },
          ],
          type,
          'target.id': targetId,
          isActive: true,
        },
        normalizedOrgId
      )
    );

    if (parentLevel) {
      return {
        sourceId: parentLevel.source.id,
        scope: 'parent',
      };
    }

    return null;
  } catch (err) {
    logError(err, { scope: 'reverseLookup', targetId, type });
    return null;
  }
}

/**
 * Get lookup statistics
 */
async function getLookupStats(orgId, filters = {}) {
  if (!useMongo()) {
    return fallbackDisabledError('getLookupStats:fallback');
  }

  try {
    const db = await mongodb.getDbSafe();
    const matchQuery = {};

    if (filters.type) {
      matchQuery.type = filters.type;
    }
    addOrgScope(matchQuery, normalizeOrgId(orgId));

    const collection = db.collection('lookups');
    const [types, recent] = await Promise.all([
      collection
        .aggregate(
          [
            { $match: matchQuery },
            {
              $group: {
                _id: '$type',
                count: { $sum: 1 },
                activeParent: { $sum: { $cond: [{ $and: [{ $eq: ['$isActive', true] }, { $not: [{ $ifNull: ['$orgUnitRid', '$entityRid'] }] }] }, 1, 0] } },
                activeEntity: { $sum: { $cond: [{ $and: [{ $eq: ['$isActive', true] }, { $ifNull: ['$orgUnitRid', '$entityRid'] }] }, 1, 0] } },
                lastUsedAt: { $max: '$lastUsedAt' },
              },
            },
            { $sort: { count: -1, _id: 1 } },
          ],
          { allowDiskUse: true, hint: 'idx_list' }
        )
        .toArray(),
      collection
        .find({ ...matchQuery, lastUsedAt: { $type: 'date' } })
        .sort({ lastUsedAt: -1 })
        .limit(50)
        .project({ type: 1, 'source.id': 1, 'target.id': 1, usageCount: 1, lastUsedAt: 1 })
        .toArray(),
    ]);
    const sum = (key) => types.reduce((total, row) => total + row[key], 0);

    // The shape the Lookup statistics page reads.
    return {
      totalMappings: sum('count'),
      activeParent: sum('activeParent'),
      activeEntity: sum('activeEntity'),
      typesCount: types.length,
      mostUsedTypes: types.map((row) => ({ type: row._id, count: row.count, lastUsedAt: row.lastUsedAt?.toISOString() || null })),
      recentlyUsed: recent.map((row) => ({
        type: row.type,
        sourceId: String(row.source?.id ?? ''),
        targetId: String(row.target?.id ?? ''),
        usageCount: row.usageCount || 0,
        lastUsedAt: row.lastUsedAt.toISOString(),
      })),
    };
  } catch (err) {
    logError(err, { scope: 'getLookupStats' });
    throw err;
  }
}

/**
 * Get available lookup types for an entity
 */
async function getLookupTypes(orgId) {
  if (!useMongo()) {
    return fallbackDisabledError('getLookupTypes:fallback');
  }

  try {
    const db = await mongodb.getDbSafe();
    const types = await db.collection('lookups').distinct('type', addOrgScope({}, normalizeOrgId(orgId)));

    return types.sort();
  } catch (err) {
    logError(err, { scope: 'getLookupTypes' });
    throw err;
  }
}

module.exports = {
  mapLookupFromMongo,
  listLookups,
  countLookups,
  streamLookupsForExport,
  getLookup,
  addLookup,
  updateLookup,
  deleteLookup,
  bulkCreateLookups,
  bulkDeleteLookups,
  resolveLookup,
  resolveLookupObject,
  reverseLookup,
  getLookupStats,
  getLookupTypes,
};
