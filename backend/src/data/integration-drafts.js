'use strict';

/**
 * Server-owned integration drafts (issue #32).
 *
 * One draft per integration in `integration_drafts` (enforced by unique index on
 * `integrationId`). Drafts store only changed fields relative to `baseRevision`,
 * never round-trip masked secrets, bind check results to a deterministic
 * behavioural + dependency fingerprint, and never alter the live integration.
 */

const crypto = require('crypto');
const mongodb = require('../mongodb');
const revisions = require('./integration-revisions');
const { diffConfigs } = require('../utils/config-diff');
const {
  SECRET_MASK,
  isSecretField,
  isPlainObject,
  maskIntegrationSecrets,
  containsSecretMask,
  maskUrlSecrets,
} = require('../utils/integration-secrets');
const { currentActor } = require('../utils/request-context');
const { stableStringify } = require('../stages/store/definitions');
const { normalizeDependencies } = require('../services/node-script-runner');
const { setSecret, deleteSecret } = require('../services/gateway-secrets');

const COLLECTION = 'integration_drafts';
const ENV_VAR_KEY_RE = /^[A-Z_][A-Z0-9_]*$/;

const draftEnvVarSecretKey = (integrationId, key) => `script-job-draft:${integrationId}:${key}`;

function computeEnvVarStates(baseDoc, draftEnvVars = []) {
  const byKey = new Map();
  const baseRows = Array.isArray(baseDoc?.environmentVariables) ? baseDoc.environmentVariables : [];
  for (const row of baseRows) {
    const key = String(row?.key || '').trim().toUpperCase();
    if (!key) continue;
    byKey.set(key, { key, state: row.hasValue === false ? 'unset' : 'stored' });
  }
  for (const entry of Array.isArray(draftEnvVars) ? draftEnvVars : []) {
    const key = String(entry?.key || '').trim().toUpperCase();
    if (!key) continue;
    const state = entry.state;
    if (state === 'replaced' || state === 'removed' || state === 'unset' || state === 'stored') {
      byKey.set(key, { key, state });
    }
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

async function cleanupDraftEnvVarSecrets(orgId, integrationId, draftEnvVars = []) {
  for (const entry of Array.isArray(draftEnvVars) ? draftEnvVars : []) {
    const key = String(entry?.key || '').trim().toUpperCase();
    if (!key) continue;
    await deleteSecret(draftEnvVarSecretKey(integrationId, key), orgId).catch(() => null);
  }
}

const LABEL_ONLY_TOP_LEVEL = new Set(['name', 'description', 'notes', 'versionNotes']);
const LABEL_ONLY_METADATA = new Set(['description', 'notes', 'label', 'tags']);
const LABEL_ONLY_ITEM_FIELDS = new Set(['name', 'description']);
const toSnapshot = (doc) => (typeof revisions.toSnapshot === 'function' ? revisions.toSnapshot(doc) : doc || {});

function cloneValue(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function getByPath(obj, dotPath) {
  const parts = String(dotPath || '').split('.').filter(Boolean);
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number.isInteger(Number(part)) ? Number(part) : cur.findIndex((item) => item && item.id === part);
      cur = idx >= 0 ? cur[idx] : undefined;
    } else if (typeof cur === 'object') {
      cur = cur[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

function deleteByPath(obj, dotPath) {
  const parts = String(dotPath || '').split('.').filter(Boolean);
  if (parts.length === 0 || !obj || typeof obj !== 'object') return;
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i];
    if (Array.isArray(cur)) {
      const idx = Number.isInteger(Number(part)) ? Number(part) : cur.findIndex((item) => item && item.id === part);
      cur = idx >= 0 ? cur[idx] : undefined;
    } else if (cur && typeof cur === 'object') {
      cur = cur[part];
    } else {
      return;
    }
    if (!cur || typeof cur !== 'object') return;
  }
  const last = parts[parts.length - 1];
  if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
    delete cur[last];
  }
}

function mergePlainObjects(baseObj, patchObj) {
  const out = isPlainObject(baseObj) ? { ...baseObj } : {};
  for (const [key, value] of Object.entries(patchObj || {})) {
    if (value === undefined) continue;
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = mergePlainObjects(out[key], value);
    } else {
      out[key] = cloneValue(value);
    }
  }
  return out;
}

function mergeActions(baseActions, patchActions) {
  if (!Array.isArray(patchActions)) return cloneValue(baseActions);
  const byId = new Map(
    (Array.isArray(baseActions) ? baseActions : [])
      .filter((action) => action && action.id)
      .map((action) => [action.id, action])
  );
  return patchActions.map((patchAction) => {
    if (!isPlainObject(patchAction)) return patchAction;
    const baseAction = patchAction.id ? byId.get(patchAction.id) : null;
    if (!baseAction) return cloneValue(patchAction);
    const merged = { ...cloneValue(baseAction) };
    for (const [key, value] of Object.entries(patchAction)) {
      if (value === undefined) continue;
      if (isPlainObject(value) && isPlainObject(merged[key])) {
        merged[key] = mergePlainObjects(merged[key], value);
      } else {
        merged[key] = cloneValue(value);
      }
    }
    return merged;
  });
}

/**
 * Overlay a draft onto a live/base integration without mutating `baseDoc`.
 */
function applyDraft(baseDoc, draft) {
  const out = cloneValue(baseDoc) || {};
  if (!draft) return out;
  const patch = draft.patch && isPlainObject(draft.patch) ? draft.patch : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (key === 'actions' && Array.isArray(value)) {
      out.actions = mergeActions(out.actions, value);
    } else if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = mergePlainObjects(out[key], value);
    } else {
      out[key] = cloneValue(value);
    }
  }
  for (const path of Array.isArray(draft.clearedPaths) ? draft.clearedPaths : []) {
    deleteByPath(out, path);
  }
  for (const path of Array.isArray(draft.clearedSecrets) ? draft.clearedSecrets : []) {
    deleteByPath(out, path);
  }
  return out;
}

function listSecretPathsInPatch(value, path = '', parentKey = '', grandparentKey = '', out = []) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      const segment = isPlainObject(item) && item.id ? item.id : String(index);
      listSecretPathsInPatch(item, path ? `${path}.${segment}` : segment, parentKey, grandparentKey, out);
    });
    return out;
  }
  if (!isPlainObject(value)) return out;
  for (const [key, child] of Object.entries(value)) {
    if (child === undefined) continue;
    const childPath = path ? `${path}.${key}` : key;
    if (isSecretField(key, parentKey, grandparentKey)) {
      if (child !== null && child !== '') out.push(childPath);
    } else if (typeof child === 'string' && ['targeturl', 'url', 'connectionstring', 'requesturl'].includes(key.toLowerCase()) && maskUrlSecrets(child) !== child) {
      out.push(childPath);
    } else if (isPlainObject(child) || Array.isArray(child)) {
      listSecretPathsInPatch(child, childPath, key, parentKey, out);
    }
  }
  return out;
}

function stripSensitiveFromValue(value, parentKey = '', grandparentKey = '') {
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitiveFromValue(item, parentKey, grandparentKey));
  }
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (isSecretField(key, parentKey, grandparentKey)) continue;
    if (typeof child === 'string' && ['targeturl', 'url', 'connectionstring', 'requesturl'].includes(key.toLowerCase())) {
      if (maskUrlSecrets(child) !== child) continue;
    }
    const cleaned = stripSensitiveFromValue(child, key, parentKey);
    if (!isPlainObject(cleaned) || Object.keys(cleaned).length > 0) {
      out[key] = cleaned;
    }
  }
  return out;
}

function stripSensitivePatchFields(patch) {
  const droppedSensitivePaths = listSecretPathsInPatch(patch);
  const cleanedPatch = stripSensitiveFromValue(patch || {});
  return {
    patch: isPlainObject(cleanedPatch) ? cleanedPatch : {},
    droppedSensitivePaths,
  };
}

/**
 * Compute minimal patch between `baseSnapshot` and `candidateSnapshot` so only
 * changed fields are persisted in the draft.
 */
function computeMinimalPatch(baseSnapshot, candidateSnapshot) {
  const patch = {};
  const clearedPaths = [];
  const allKeys = new Set([...Object.keys(baseSnapshot || {}), ...Object.keys(candidateSnapshot || {})]);

  for (const key of allKeys) {
    const a = baseSnapshot ? baseSnapshot[key] : undefined;
    const b = candidateSnapshot ? candidateSnapshot[key] : undefined;
    if (stableStringify(a) === stableStringify(b)) continue;

    if (b === undefined) {
      clearedPaths.push(key);
      continue;
    }

    if (key === 'actions' && Array.isArray(b)) {
      const baseById = new Map((Array.isArray(a) ? a : []).filter((x) => x && x.id).map((x) => [x.id, x]));
      patch.actions = b.map((action) => {
        if (!isPlainObject(action) || !action.id || !baseById.has(action.id)) return cloneValue(action);
        const baseAction = baseById.get(action.id);
        const minimalAction = { id: action.id };
        const actionKeys = new Set([...Object.keys(baseAction), ...Object.keys(action)]);
        for (const ak of actionKeys) {
          if (ak === 'id') continue;
          if (action[ak] === undefined) {
            if (baseAction[ak] !== undefined) clearedPaths.push(`actions.${action.id}.${ak}`);
            continue;
          }
          if (stableStringify(baseAction[ak]) === stableStringify(action[ak])) continue;
          if (isPlainObject(baseAction[ak]) && isPlainObject(action[ak])) {
            const sub = computeMinimalPatch(baseAction[ak], action[ak]);
            if (Object.keys(sub.patch).length > 0) minimalAction[ak] = sub.patch;
            for (const p of sub.clearedPaths) clearedPaths.push(`actions.${action.id}.${p}`);
          } else {
            minimalAction[ak] = cloneValue(action[ak]);
          }
        }
        return minimalAction;
      });
      continue;
    }

    if (isPlainObject(a) && isPlainObject(b)) {
      const nested = computeMinimalPatch(a, b);
      if (Object.keys(nested.patch).length > 0) patch[key] = nested.patch;
      for (const p of nested.clearedPaths) clearedPaths.push(`${key}.${p}`);
    } else {
      patch[key] = cloneValue(b);
    }
  }

  return { patch, clearedPaths };
}

function isArrayLabelOnly(beforeArr, afterArr) {
  if (!Array.isArray(beforeArr) || !Array.isArray(afterArr) || beforeArr.length !== afterArr.length) return false;
  for (let i = 0; i < beforeArr.length; i += 1) {
    const a = beforeArr[i];
    const b = afterArr[i];
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    if ((a.id || null) !== (b.id || null)) return false;
    const itemDiffs = diffConfigs(a, b);
    if (itemDiffs.some((d) => !LABEL_ONLY_ITEM_FIELDS.has(d.path))) return false;
  }
  return true;
}

function isLabelOnlyChange(change) {
  if (LABEL_ONLY_TOP_LEVEL.has(change.path)) return true;
  if (change.path.startsWith('metadata.') && LABEL_ONLY_METADATA.has(change.path.slice('metadata.'.length))) return true;
  if ((change.path === 'actions' || change.path === 'stages') && change.kind === 'changed') {
    return isArrayLabelOnly(change.before, change.after);
  }
  return false;
}

/**
 * Classify changes between base and candidate as `none`, `label_only`, or `behaviour`.
 */
function classifyChanges(baseDoc, candidateDoc) {
  const baseSnapshot = toSnapshot(baseDoc || {});
  const candidateSnapshot = toSnapshot(candidateDoc || {});
  const rawChanges = diffConfigs(baseSnapshot, candidateSnapshot);
  const maskedChanges = diffConfigs(baseSnapshot, candidateSnapshot, { maskSecrets: true });
  if (rawChanges.length === 0) {
    return { changeKind: 'none', requiresSimulation: false, changedFields: [], changes: [] };
  }
  const allLabelOnly = rawChanges.every(isLabelOnlyChange);
  return {
    changeKind: allLabelOnly ? 'label_only' : 'behaviour',
    requiresSimulation: !allLabelOnly,
    changedFields: maskedChanges.map((c) => c.path),
    changes: maskedChanges,
  };
}

function stripLabelOnlyForFingerprint(snapshot) {
  const out = cloneValue(snapshot) || {};
  for (const field of LABEL_ONLY_TOP_LEVEL) delete out[field];
  if (isPlainObject(out.metadata)) {
    for (const field of LABEL_ONLY_METADATA) delete out.metadata[field];
    if (Object.keys(out.metadata).length === 0) delete out.metadata;
  }
  const stripItemLabels = (list) =>
    Array.isArray(list)
      ? list.map((item) => {
          if (!isPlainObject(item)) return item;
          const copy = { ...item };
          for (const field of LABEL_ONLY_ITEM_FIELDS) delete copy[field];
          if (Array.isArray(copy.stages)) copy.stages = stripItemLabels(copy.stages);
          return copy;
        })
      : list;
  if (Array.isArray(out.actions)) out.actions = stripItemLabels(out.actions);
  if (Array.isArray(out.stages)) out.stages = stripItemLabels(out.stages);
  return out;
}

async function resolveDependencyVersions(orgId, candidateDoc) {
  const db = await mongodb.getDbSafe();
  const stageList = [
    ...(Array.isArray(candidateDoc?.stages) ? candidateDoc.stages : []),
    ...(Array.isArray(candidateDoc?.actions)
      ? candidateDoc.actions.flatMap((a) => (Array.isArray(a?.stages) ? a.stages : []))
      : []),
  ];

  const credRefs = [...new Set(stageList.map((s) => s?.auth?.credentialRef).filter(Boolean))].sort();
  let credentialRefs = [];
  if (credRefs.length > 0 && typeof db.collection === 'function') {
    const placeholders = await db
      .collection('credential_placeholders')
      .find({ orgId, placeholderId: { $in: credRefs } })
      .toArray()
      .catch(() => []);
    const byRef = new Map(
      placeholders.map((p) => [p.placeholderId || p.ref, p.updatedAt ? new Date(p.updatedAt).toISOString() : null])
    );
    credentialRefs = credRefs.map((ref) => ({ ref, updatedAt: byRef.get(ref) || null }));
  }

  const lookupIds = [
    ...new Set(
      (Array.isArray(candidateDoc?.lookups) ? candidateDoc.lookups : [])
        .map((l) => l?.lookupId || l?.id || l?.tableId || l?.name)
        .filter(Boolean)
    ),
  ].sort();
  let lookupVersions = [];
  if (lookupIds.length > 0 && typeof db.collection === 'function') {
    const docs = await db
      .collection('lookups')
      .find({ orgId, $or: [{ _id: { $in: lookupIds } }, { name: { $in: lookupIds } }] })
      .toArray()
      .catch(() => []);
    lookupVersions = docs
      .map((d) => ({
        key: String(d.name || d._id),
        updatedAt: d.updatedAt ? new Date(d.updatedAt).toISOString() : null,
      }))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  const stageTemplates = stageList
    .filter((s) => s?.template?.id)
    .map((s) => ({ stageId: s.id || null, id: s.template.id, version: s.template.version || null }));

  const providerRefs = (Array.isArray(candidateDoc?.actions) ? candidateDoc.actions : [])
    .filter((a) => a?.providerRef?.providerKey)
    .map((a) => ({
      actionId: a.id || null,
      providerKey: a.providerRef.providerKey,
      operationKey: a.providerRef.operationKey || null,
    }));

  const scriptDeps =
    candidateDoc?.direction === 'SCRIPT_JOB'
      ? {
          dependencies: normalizeDependencies(candidateDoc.dependencies),
          nodeVersion: process.version,
        }
      : null;

  return {
    credentialRefs,
    lookupVersions,
    stageTemplates,
    providerRefs,
    ...(scriptDeps ? { scriptDeps } : {}),
  };
}

/**
 * Deterministic behavioural + dependency fingerprint for a candidate config.
 */
async function computeDraftFingerprint(orgId, candidateDoc, depsOverride = null) {
  const deps = depsOverride || (await resolveDependencyVersions(orgId, candidateDoc));
  const behavioural = stripLabelOnlyForFingerprint(toSnapshot(candidateDoc || {}));
  const payload = stableStringify({ orgId, config: behavioural, dependencies: deps });
  return `sha256:${crypto.createHash('sha256').update(payload).digest('hex')}`;
}

function evaluateCheckStatus(draft, currentFingerprint, classification) {
  if (!classification.requiresSimulation) {
    if (draft?.lastCheck && draft.lastCheck.fingerprint === currentFingerprint && draft.lastCheck.status === 'failed') {
      return 'failed';
    }
    return 'not_required';
  }
  const check = draft?.lastCheck;
  if (!check) return 'untested';
  if (check.fingerprint !== currentFingerprint) return 'stale';
  return check.status === 'passed' ? 'passed' : 'failed';
}

function describeDestinationChanges(baseDoc, candidateDoc) {
  const baseActions = Array.isArray(baseDoc?.actions) ? baseDoc.actions : [];
  const nextActions = Array.isArray(candidateDoc?.actions) ? candidateDoc.actions : [];
  const multi = baseActions.length > 0 || nextActions.length > 0;

  if (!multi) {
    const id = baseDoc?.primaryActionId || candidateDoc?.primaryActionId || null;
    const { changes } = classifyChanges(baseDoc, candidateDoc);
    const affected = changes.length > 0
      ? [{ id, name: candidateDoc?.name || baseDoc?.name || 'Primary destination', targetUrl: candidateDoc?.targetUrl || null }]
      : [];
    const destinationChanges = changes.length > 0
      ? [{ id, name: candidateDoc?.name || baseDoc?.name || 'Primary destination', kind: 'modified', changedFields: changes.map((c) => c.path) }]
      : [];
    return { affectedDestinations: affected, destinationChanges };
  }

  const baseMap = new Map(baseActions.map((a, idx) => [a.id || `idx:${idx}`, { action: a, index: idx }]));
  const nextMap = new Map(nextActions.map((a, idx) => [a.id || `idx:${idx}`, { action: a, index: idx }]));
  const destinationChanges = [];
  const affectedDestinations = [];

  const sharedTopChanged = diffConfigs(
    { ...toSnapshot(baseDoc), actions: undefined },
    { ...toSnapshot(candidateDoc), actions: undefined }
  ).some((c) => !isLabelOnlyChange(c));

  for (const [key, { action, index }] of nextMap.entries()) {
    const prev = baseMap.get(key);
    if (!prev) {
      destinationChanges.push({ id: action.id || null, name: action.name || `Destination ${index + 1}`, kind: 'added', targetUrl: action.targetUrl || null });
      affectedDestinations.push({ id: action.id || null, name: action.name || `Destination ${index + 1}`, targetUrl: action.targetUrl || null });
      continue;
    }
    const diffs = diffConfigs(prev.action, action, { maskSecrets: true });
    const reordered = prev.index !== index;
    if (diffs.length > 0 || reordered) {
      const onlyName = diffs.length > 0 && diffs.every((d) => LABEL_ONLY_ITEM_FIELDS.has(d.path)) && !reordered;
      destinationChanges.push({
        id: action.id || null,
        name: action.name || prev.action.name || `Destination ${index + 1}`,
        kind: onlyName ? 'renamed' : reordered && diffs.length === 0 ? 'reordered' : 'modified',
        reordered,
        changedFields: diffs.map((d) => d.path),
      });
      if (!onlyName) {
        affectedDestinations.push({ id: action.id || null, name: action.name || `Destination ${index + 1}`, targetUrl: action.targetUrl || null });
      }
    } else if (sharedTopChanged) {
      affectedDestinations.push({ id: action.id || null, name: action.name || `Destination ${index + 1}`, targetUrl: action.targetUrl || null });
    }
  }

  for (const [key, { action, index }] of baseMap.entries()) {
    if (!nextMap.has(key)) {
      destinationChanges.push({
        id: action.id || null,
        name: action.name || `Destination ${index + 1}`,
        kind: 'removed',
        targetUrl: action.targetUrl || null,
      });
    }
  }

  return { affectedDestinations, destinationChanges };
}

function buildThreeWayDiff(baseSnapshot, liveSnapshot, candidateSnapshot) {
  const toLive = diffConfigs(baseSnapshot, liveSnapshot, { maskSecrets: true });
  const toDraft = diffConfigs(baseSnapshot, candidateSnapshot, { maskSecrets: true });
  const byPath = new Map();

  for (const c of toLive) {
    byPath.set(c.path, {
      path: c.path,
      base: c.before,
      live: c.after,
      draft: c.before,
      secret: Boolean(c.secret),
      liveChanged: true,
      draftChanged: false,
    });
  }
  for (const c of toDraft) {
    const existing = byPath.get(c.path);
    if (existing) {
      existing.draft = c.after;
      existing.draftChanged = true;
      existing.secret = existing.secret || Boolean(c.secret);
    } else {
      byPath.set(c.path, {
        path: c.path,
        base: c.before,
        live: c.before,
        draft: c.after,
        secret: Boolean(c.secret),
        liveChanged: false,
        draftChanged: true,
      });
    }
  }

  const fields = [...byPath.values()]
    .map((entry) => ({
      ...entry,
      conflict: entry.liveChanged && entry.draftChanged && stableStringify(entry.live) !== stableStringify(entry.draft),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  return {
    fields,
    hasConflicts: fields.some((f) => f.conflict),
  };
}

function maskDraftForResponse(draft, baseDoc, { liveRevision, fingerprint, classification } = {}) {
  if (!draft) return null;
  const checkStatus = evaluateCheckStatus(draft, fingerprint, classification);
  const replacedSecrets = listSecretPathsInPatch(draft.patch || {});
  const isScriptJob = String(baseDoc?.direction || '').toUpperCase() === 'SCRIPT_JOB' || (Array.isArray(draft.draftEnvVars) && draft.draftEnvVars.length > 0);
  const envVarStates = isScriptJob ? computeEnvVarStates(baseDoc, draft.draftEnvVars) : undefined;
  return {
    id: String(draft._id || ''),
    integrationId: String(draft.integrationId),
    baseRevision: draft.baseRevision,
    baseUpdatedAt: draft.baseUpdatedAt ? new Date(draft.baseUpdatedAt).toISOString() : null,
    staleBase: liveRevision !== undefined ? draft.baseRevision !== liveRevision : false,
    version: draft.version,
    author: draft.author || null,
    lastSavedBy: draft.lastSavedBy || null,
    lastSavedAt: draft.lastSavedAt ? new Date(draft.lastSavedAt).toISOString() : null,
    patch: maskIntegrationSecrets(draft.patch || {}),
    clearedPaths: Array.isArray(draft.clearedPaths) ? draft.clearedPaths : [],
    clearedSecrets: Array.isArray(draft.clearedSecrets) ? draft.clearedSecrets : [],
    replacedSecrets,
    ...(envVarStates ? { envVarStates } : {}),
    changedFields: classification ? classification.changedFields : draft.changedFields || [],
    changeKind: classification ? classification.changeKind : 'none',
    requiresSimulation: classification ? classification.requiresSimulation : false,
    fingerprint: fingerprint || null,
    checkStatus,
    lastCheck: draft.lastCheck || null,
  };
}

async function resolveBaseForIntegration(db, orgId, integrationId) {
  const id = mongodb.toObjectId(integrationId);
  if (!id) return { live: null, latestRev: null, liveRevision: 0 };
  const live = await db.collection('integration_configs').findOne({ _id: id, orgId });
  if (!live) return { live: null, latestRev: null, liveRevision: 0 };
  const latestRev = await revisions.latestRevision(db, id);
  const liveRevision = latestRev ? latestRev.revision : live.liveRevision || 1;
  return { live, latestRev, liveRevision };
}

async function getDraft(orgId, integrationId) {
  const db = await mongodb.getDbSafe();
  const id = mongodb.toObjectId(integrationId);
  if (!id) return null;
  const doc = await db.collection(COLLECTION).findOne({ integrationId: id, orgId });
  return doc || null;
}

async function saveDraft(orgId, integrationId, options = {}) {
  const {
    changes = {},
    clearedSecrets = [],
    clearedPaths = [],
    revertedSecrets = [],
    keepReplacedSecrets = [],
    envVarChanges = [],
    replacePatch = false,
    expectedDraftVersion,
    expectedBaseRevision,
    expectedBaseUpdatedAt,
    actor = currentActor(),
  } = options;

  if (containsSecretMask(changes)) {
    throw Object.assign(
      new Error('Masked secret values cannot be saved in a draft. Replace or clear the secret explicitly.'),
      { statusCode: 400, code: 'MASKED_VALUE_NOT_ALLOWED' }
    );
  }
  if (Array.isArray(envVarChanges) && envVarChanges.some((row) => containsSecretMask(row?.value))) {
    throw Object.assign(
      new Error('Masked environment variable values cannot be saved in a draft. Replace or remove the variable explicitly.'),
      { statusCode: 400, code: 'MASKED_VALUE_NOT_ALLOWED' }
    );
  }

  const db = await mongodb.getDbSafe();
  const id = mongodb.toObjectId(integrationId);
  if (!id) throw Object.assign(new Error('Invalid integration id'), { statusCode: 400, code: 'VALIDATION_ERROR' });

  const { live, latestRev, liveRevision: initialLiveRev } = await resolveBaseForIntegration(db, orgId, integrationId);
  if (!live) throw Object.assign(new Error('Integration not found'), { statusCode: 404, code: 'NOT_FOUND' });

  // Ensure a concrete baseline revision exists on the server for existing legacy docs.
  const baseline = latestRev || (await revisions.ensureBaselineRevision(orgId, id));
  const liveRevision = baseline ? baseline.revision : initialLiveRev;

  const existingDraft = await db.collection(COLLECTION).findOne({ integrationId: id, orgId });
  const currentVersion = existingDraft ? existingDraft.version : 0;

  if (expectedDraftVersion !== undefined && expectedDraftVersion !== null && Number(expectedDraftVersion) !== currentVersion) {
    const baseDoc = baseline ? { ...live, ...baseline.snapshot } : live;
    const existingCandidate = existingDraft ? applyDraft(baseDoc, existingDraft) : baseDoc;
    const existingClass = classifyChanges(baseDoc, existingCandidate);
    const existingFp = existingDraft ? await computeDraftFingerprint(orgId, existingCandidate) : null;
    return {
      conflict: true,
      code: 'DRAFT_CONFLICT',
      error: 'Another editor saved a newer version of this draft. Reload the draft to review their changes.',
      currentDraft: maskDraftForResponse(existingDraft, baseDoc, {
        liveRevision,
        fingerprint: existingFp,
        classification: existingClass,
      }),
    };
  }

  const baseRevision = existingDraft ? existingDraft.baseRevision : liveRevision;
  const baseRevDoc = existingDraft && existingDraft.baseRevision !== liveRevision
    ? await revisions.getRevision(orgId, id, existingDraft.baseRevision)
    : baseline;
  const baseDoc = baseRevDoc ? { ...live, ...baseRevDoc.snapshot } : live;
  const baseSnapshot = toSnapshot(baseDoc);

  if (expectedBaseRevision !== undefined && expectedBaseRevision !== null && Number(expectedBaseRevision) !== baseRevision) {
    return {
      conflict: true,
      code: 'BASE_REVISION_CHANGED',
      error: `The live integration changed to revision ${liveRevision}.`,
      liveRevision,
      liveUpdatedAt: live.updatedAt ? new Date(live.updatedAt).toISOString() : null,
    };
  }

  if (expectedBaseUpdatedAt !== undefined && expectedBaseUpdatedAt !== null) {
    const currentIso = live.updatedAt ? new Date(live.updatedAt).toISOString() : null;
    if (!existingDraft && currentIso && new Date(expectedBaseUpdatedAt).toISOString() !== currentIso) {
      return {
        conflict: true,
        code: 'BASE_REVISION_CHANGED',
        error: `The live integration changed to revision ${liveRevision}.`,
        liveRevision,
        liveUpdatedAt: currentIso,
      };
    }
  }

  // Build next candidate from base + existing draft (unless replacePatch) + incoming changes.
  const revertedSet = new Set(Array.isArray(revertedSecrets) ? revertedSecrets.map(String) : []);
  const keepSet = new Set(Array.isArray(keepReplacedSecrets) ? keepReplacedSecrets.map(String) : []);
  const nextClearedSecrets = new Set(
    replacePatch
      ? (Array.isArray(clearedSecrets) ? clearedSecrets : []).map(String)
      : [
          ...(Array.isArray(existingDraft?.clearedSecrets) ? existingDraft.clearedSecrets : []),
          ...(Array.isArray(clearedSecrets) ? clearedSecrets : []),
        ].filter((p) => !revertedSet.has(p))
  );
  const nextClearedPaths = new Set(
    replacePatch
      ? (Array.isArray(clearedPaths) ? clearedPaths : []).map(String)
      : [
          ...(Array.isArray(existingDraft?.clearedPaths) ? existingDraft.clearedPaths : []),
          ...(Array.isArray(clearedPaths) ? clearedPaths : []),
        ]
  );

  // If a secret path is explicitly passed with a new value in `changes`, it is no longer cleared.
  for (const replacedPath of listSecretPathsInPatch(changes)) {
    nextClearedSecrets.delete(replacedPath);
  }

  let workingPatch;
  if (replacePatch) {
    workingPatch = cloneValue(changes) || {};
    // Re-attach preserved draft secrets that the user did not overwrite or revert.
    if (existingDraft && keepSet.size > 0) {
      for (const path of keepSet) {
        if (revertedSet.has(path) || nextClearedSecrets.has(path)) continue;
        const val = getByPath(existingDraft.patch, path);
        if (val !== undefined && getByPath(workingPatch, path) === undefined) {
          const parts = path.split('.');
          let cur = workingPatch;
          for (let i = 0; i < parts.length - 1; i += 1) {
            if (!isPlainObject(cur[parts[i]])) cur[parts[i]] = {};
            cur = cur[parts[i]];
          }
          cur[parts[parts.length - 1]] = cloneValue(val);
        }
      }
    }
  } else {
    const baseDraft = existingDraft ? cloneValue(existingDraft) : { patch: {} };
    for (const path of revertedSet) {
      deleteByPath(baseDraft.patch, path);
    }
    workingPatch = mergePlainObjects(baseDraft.patch || {}, changes || {});
    if (Array.isArray(changes.actions)) {
      workingPatch.actions = mergeActions(baseDraft.patch?.actions || baseDoc.actions || [], changes.actions);
    }
  }

  const draftCandidate = applyDraft(baseDoc, {
    patch: workingPatch,
    clearedPaths: [...nextClearedPaths],
    clearedSecrets: [...nextClearedSecrets],
  });
  // Never store raw Script Job env var values inside the draft patch.
  delete draftCandidate.environmentVariables;

  // Handle Script Job envVarChanges separately in gateway_secrets under a draft key.
  const draftEnvVarMap = new Map(
    (Array.isArray(existingDraft?.draftEnvVars) ? existingDraft.draftEnvVars : []).map((e) => [e.key, e])
  );
  if (String(live.direction || '').toUpperCase() === 'SCRIPT_JOB' && Array.isArray(envVarChanges) && envVarChanges.length > 0) {
    for (const item of envVarChanges) {
      const key = String(item?.key || '').trim().toUpperCase();
      if (!key) continue;
      if (!ENV_VAR_KEY_RE.test(key)) {
        throw Object.assign(new Error(`Invalid environment variable key: ${key}`), { statusCode: 400, code: 'VALIDATION_ERROR' });
      }
      const action = String(item?.action || '').toLowerCase();
      if (action === 'replace') {
        const val = item?.value;
        if (val === undefined || val === null || val === '') {
          draftEnvVarMap.set(key, { key, state: 'unset', updatedAt: new Date().toISOString() });
        } else {
          await setSecret(draftEnvVarSecretKey(String(id), key), String(val), orgId);
          draftEnvVarMap.set(key, { key, state: 'replaced', updatedAt: new Date().toISOString() });
        }
      } else if (action === 'remove') {
        await deleteSecret(draftEnvVarSecretKey(String(id), key), orgId).catch(() => null);
        draftEnvVarMap.set(key, { key, state: 'removed', updatedAt: new Date().toISOString() });
      } else if (action === 'keep') {
        await deleteSecret(draftEnvVarSecretKey(String(id), key), orgId).catch(() => null);
        draftEnvVarMap.delete(key);
      }
    }
  }
  const nextDraftEnvVars = [...draftEnvVarMap.values()].sort((a, b) => a.key.localeCompare(b.key));

  const candidateSnapshot = toSnapshot(draftCandidate);
  const minimal = computeMinimalPatch(baseSnapshot, candidateSnapshot);
  // Keep explicit clearedSecrets separately so publish unsets/clears them deterministically.
  const finalPatch = minimal.patch;
  if (String(live.direction || '').toUpperCase() === 'SCRIPT_JOB') {
    delete finalPatch.environmentVariables;
  }
  for (const secretPath of nextClearedSecrets) {
    deleteByPath(finalPatch, secretPath);
  }

  const baseClassification = classifyChanges(baseDoc, {
    ...draftCandidate,
    ...(String(live.direction || '').toUpperCase() === 'SCRIPT_JOB'
      ? { environmentVariables: baseDoc.environmentVariables }
      : {}),
  });
  const envVarChangedFields = nextDraftEnvVars.map((e) => `environmentVariables.${e.key}`);
  const classification =
    nextDraftEnvVars.length > 0
      ? {
          ...baseClassification,
          changeKind: 'behaviour',
          requiresSimulation: true,
          changedFields: [...new Set([...baseClassification.changedFields, ...envVarChangedFields])],
        }
      : baseClassification;
  const fingerprint = await computeDraftFingerprint(orgId, {
    ...draftCandidate,
    ...(nextDraftEnvVars.length > 0 ? { _draftEnvVars: nextDraftEnvVars } : {}),
  });
  const now = new Date();

  const nextDoc = {
    orgId,
    integrationId: id,
    baseRevision,
    baseUpdatedAt: existingDraft?.baseUpdatedAt || live.updatedAt || now,
    version: currentVersion + 1,
    author: existingDraft?.author || actor || null,
    lastSavedBy: actor || null,
    lastSavedAt: now,
    patch: finalPatch,
    clearedPaths: minimal.clearedPaths.filter((p) => !nextClearedSecrets.has(p) && p !== 'environmentVariables'),
    clearedSecrets: [...nextClearedSecrets],
    draftEnvVars: nextDraftEnvVars,
    changedFields: classification.changedFields,
    lastCheck: existingDraft?.lastCheck || null,
  };

  let saved;
  if (existingDraft) {
    const res = await db
      .collection(COLLECTION)
      .findOneAndUpdate(
        { _id: existingDraft._id, version: existingDraft.version },
        { $set: nextDoc },
        { returnDocument: 'after' }
      );
    saved = res?.value || null;
    if (!saved) {
      return {
        conflict: true,
        code: 'DRAFT_CONFLICT',
        error: 'Another editor saved a newer version of this draft. Reload the draft to review their changes.',
      };
    }
  } else {
    try {
      const insertRes = await db.collection(COLLECTION).insertOne(nextDoc);
      saved = { _id: insertRes.insertedId, ...nextDoc };
    } catch (err) {
      if (err.code === 11000) {
        return {
          conflict: true,
          code: 'DRAFT_CONFLICT',
          error: 'Another editor already created a draft for this integration. Reload to view it.',
        };
      }
      throw err;
    }
  }

  return {
    conflict: false,
    draft: maskDraftForResponse(saved, baseDoc, { liveRevision, fingerprint, classification }),
  };
}

async function recordDraftCheck(orgId, integrationId, check) {
  const db = await mongodb.getDbSafe();
  const id = mongodb.toObjectId(integrationId);
  if (!id) return null;
  const existing = await db.collection(COLLECTION).findOne({ integrationId: id, orgId });
  if (!existing) return null;
  const res = await db
    .collection(COLLECTION)
    .findOneAndUpdate(
      { _id: existing._id, version: existing.version },
      { $set: { lastCheck: check } },
      { returnDocument: 'after' }
    );
  return res?.value || null;
}

async function discardDraft(orgId, integrationId, { expectedDraftVersion } = {}) {
  const db = await mongodb.getDbSafe();
  const id = mongodb.toObjectId(integrationId);
  if (!id) throw Object.assign(new Error('Invalid integration id'), { statusCode: 400, code: 'VALIDATION_ERROR' });
  const filter = { integrationId: id, orgId };
  const existing = await db.collection(COLLECTION).findOne(filter);
  if (!existing) return { discarded: false, conflict: false };
  if (expectedDraftVersion !== undefined && expectedDraftVersion !== null) {
    if (existing.version !== Number(expectedDraftVersion)) {
      return {
        discarded: false,
        conflict: true,
        code: 'DRAFT_CONFLICT',
        error: 'Another editor updated this draft before it was discarded.',
      };
    }
    filter.version = existing.version;
  }
  const del = await db.collection(COLLECTION).deleteOne(filter);
  if (del.deletedCount > 0 && Array.isArray(existing.draftEnvVars) && existing.draftEnvVars.length > 0) {
    await cleanupDraftEnvVarSecrets(orgId, String(id), existing.draftEnvVars);
  }
  return { discarded: del.deletedCount > 0, conflict: false };
}

module.exports = {
  COLLECTION,
  ENV_VAR_KEY_RE,
  draftEnvVarSecretKey,
  computeEnvVarStates,
  cleanupDraftEnvVarSecrets,
  applyDraft,
  classifyChanges,
  computeDraftFingerprint,
  resolveDependencyVersions,
  describeDestinationChanges,
  buildThreeWayDiff,
  evaluateCheckStatus,
  maskDraftForResponse,
  stripSensitivePatchFields,
  resolveBaseForIntegration,
  getDraft,
  saveDraft,
  recordDraftCheck,
  discardDraft,
  SECRET_MASK,
};
