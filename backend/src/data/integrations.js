'use strict';
const { normalizeRetryDelay } = require('../utils/retry-config');
const { log, logError } = require('../logger');
const mongodb = require('../mongodb');
const { generateSigningSecret } = require('../services/integration-signing');
const { normalizeRequestPolicy, normalizeRateLimit } = require('../services/request-policy');
const { normalizePreDeliveryChecks } = require('../services/pre-delivery-checks');
const { normalizeDeliveryFollowUp } = require('../services/delivery-follow-up-config');
const { defaultFollowUpFor } = require('../services/delivery-follow-up-presets');
// Loaded when used: the stages modules reach back into data/ (runners -> transformer).
const stageConfig = () => require('../stages/integration-config');
const { validateLifecycleConfig, buildLifecycleProfile, findLifecycleRule } = require('../services/lifecycle-config');
const {
  validateConditionConfig,
  buildConditionProfile,
  normalizeConditionConfig,
  normalizeDeliveryMode,
} = require('../services/condition-config');
const { normalizeOrgId, integrationOrgQuery, getCollection, mapIntegrationFromMongo } = require('./helpers');
const { v2FieldsFor, assertParity } = require('../services/integration-contract');
const { captureRevision, recordRevision } = require('./integration-revisions');
const { withoutIdentityFields, withoutJobTargets, isIdentityPath } = require('../utils/identity-fields');

const allowedParentsCache = {
  values: null,
  fetchedAt: 0,
};

/** A number when one was given; null and '' are "not given" (Number(null) is 0). */
const { normalizeActionDelay } = require('../utils/action-delay');
const { assignIdsOnCreate, reconcileActionIds, reconcilePrimaryActionId, isActionId, sendsOnce } = require('../utils/action-ids');
const numberOr = (value, fallback) =>
  value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? fallback : Number(value);

/**
 * A create that was retried with the same `Idempotency-Key` returns the
 * integration the first attempt created instead of making a second one.
 */
async function findIntegrationByIdempotencyKey(orgId, key) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId || !key) return undefined;
  try {
    const db = await mongodb.getDbSafe();
    const doc = await db.collection('integration_configs').findOne({
      orgId: normalizedOrgId,
      idempotencyKey: String(key).slice(0, 200),
    });
    return doc ? { ...mapIntegrationFromMongo(doc), idempotencyFingerprint: doc.idempotencyFingerprint || null } : undefined;
  } catch (_error) {
    return undefined;
  }
}

async function getAllowedParentRids() {
  const config = require('../config');
  if (!config.worker?.allowedParentsFromIntegrations) {
    return null;
  }

  const now = Date.now();
  if (allowedParentsCache.values && now - allowedParentsCache.fetchedAt < 30000) {
    return allowedParentsCache.values;
  }

  const dbClient = await mongodb.getDbSafe();
  const orgParents = await dbClient.collection('integration_configs').distinct('orgId', { isActive: true });
  allowedParentsCache.values = [...new Set(orgParents.filter(Boolean))];
  allowedParentsCache.fetchedAt = now;
  return allowedParentsCache.values;
}

async function listIntegrations(orgId) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return [];

  const db = await mongodb.getDbSafe();
  const integrations = await db
    .collection('integration_configs')
    .find(integrationOrgQuery(normalizedOrgId))
    .sort({ updatedAt: -1 })
    .toArray();
  return integrations.map(mapIntegrationFromMongo);
}

/**
 * Lightweight integration list for dropdowns, filter UIs, and health checks.
 * Fetches only the fields needed for display — avoids shipping transformation
 * scripts, auth configs, signing secrets, and metadata on every list load.
 *
 * @param {number} orgId
 * @returns {Promise<Array<{id,name,eventType,direction,isActive,scope,provider,updatedAt}>>}
 */
async function listIntegrationsSummary(orgId) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return [];

  const db = await mongodb.getDbSafe();
  const docs = await db
    .collection('integration_configs')
    .find(integrationOrgQuery(normalizedOrgId), {
      projection: {
        _id: 1,
        name: 1,
        type: 1,
        eventType: 1,
        direction: 1,
        isActive: 1,
        holdPaused: 1,
        scope: 1,
        targetUrl: 1,
        httpMethod: 1,
        provider: 1,
        isInherited: 1,
        sourceEntityName: 1,
        excludedOrgUnits: 1,
        updatedAt: 1,
      },
    })
    .sort({ updatedAt: -1 })
    .toArray();

  return docs.map((doc) => ({
    id: doc._id.toString(),
    name: doc.name,
    eventType: doc.type || doc.eventType,
    direction: doc.direction || 'OUTBOUND',
    isActive: !!doc.isActive,
    holdPaused: doc.holdPaused === true,
    scope: doc.scope,
    targetUrl: doc.targetUrl || null,
    httpMethod: doc.httpMethod || 'POST',
    provider: doc.provider || null,
    isInherited: !!doc.isInherited,
    sourceEntityName: doc.sourceEntityName || null,
    excludedOrgUnits: doc.excludedOrgUnits || [],
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : new Date().toISOString(),
  }));
}

function filterInheritedIntegrationsForEntity(integrations, normalizedOrgId) {
  return integrations.filter((integration) => {
    if (integration.scope === 'ENTITY_ONLY') {
      return false;
    }

    if (integration.excludedOrgUnits && integration.excludedOrgUnits.length > 0) {
      if (integration.excludedOrgUnits.includes(normalizedOrgId)) {
        log('debug', 'Integration excluded for this entity', {
          scope: 'listIntegrationsForDelivery:EXCLUDED',
          integrationId: integration.id,
          integrationName: integration.name,
          orgId: normalizedOrgId,
          excludedOrgUnits: integration.excludedOrgUnits,
        });
        return false;
      }
    }

    return true;
  });
}

async function listScopedIntegrations(orgId) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return [];

  log('debug', 'Starting integration matching', {
    scope: 'listIntegrationsForDelivery:START',
    orgId: normalizedOrgId,
  });

  const parentRid = await getParentRidForEntity(normalizedOrgId);
  log('debug', 'Got parent RID', {
    scope: 'listIntegrationsForDelivery:PARENT',
    orgId: normalizedOrgId,
    parentRid,
  });

  const direct = await listIntegrations(normalizedOrgId);
  log('debug', 'Fetched direct integrations', {
    scope: 'listIntegrationsForDelivery:DIRECT',
    orgId: normalizedOrgId,
    directCount: direct.length,
    directIntegrations: direct.map((w) => ({
      id: w.id,
      name: w.name,
      type: w.type,
      direction: w.direction,
      isActive: w.isActive,
    })),
  });

  if (parentRid && parentRid !== normalizedOrgId) {
    const parentHooks = await listIntegrations(parentRid);
    const inheritableParentHooks = filterInheritedIntegrationsForEntity(parentHooks, normalizedOrgId);
    const allHooks = [...inheritableParentHooks, ...direct];

    log('debug', 'Combined parent and direct hooks', {
      scope: 'listIntegrationsForDelivery:PARENT_HOOKS',
      parentHooksCount: parentHooks.length,
      allHooksCount: allHooks.length,
    });

    return allHooks;
  }

  return direct;
}

async function listIntegrationsForDelivery(orgId, eventType = null) {
  const direct = await listScopedIntegrations(orgId);

  if (eventType) {
    const filtered = direct.filter(
      (wh) =>
        wh.isActive &&
        (wh.direction === 'OUTBOUND' || !wh.direction) && // Include configs without direction for backward compatibility
        (wh.type === eventType || wh.type === '*')
    );
    log('debug', 'Filtered direct integrations by event type', {
      scope: 'listIntegrationsForDelivery:DIRECT_FILTERED',
      eventType,
      beforeFilter: direct.length,
      afterFilter: filtered.length,
      filtered: filtered.map((w) => ({
        id: w.id,
        name: w.name,
        type: w.type,
        direction: w.direction,
        isActive: w.isActive,
      })),
    });
    return filtered;
  }

  const active = direct.filter((wh) => wh.isActive && (wh.direction === 'OUTBOUND' || !wh.direction));
  log('debug', 'Filtered by active status and direction=OUTBOUND', {
    scope: 'listIntegrationsForDelivery:ACTIVE',
    beforeFilter: direct.length,
    afterFilter: active.length,
  });
  return active;
}

async function listIntegrationsForProcessing(orgId, eventType = null) {
  const scoped = await listScopedIntegrations(orgId);
  const active = scoped.filter(
    (integration) => integration.isActive && (integration.direction === 'OUTBOUND' || !integration.direction)
  );

  if (!eventType) {
    return active;
  }

  const directMatches = active.filter((integration) => integration.type === eventType || integration.type === '*');
  const directMatchIds = new Set(directMatches.map((integration) => integration.id));
  const rescheduleMatches = active.filter((integration) => {
    if (directMatchIds.has(integration.id)) {
      return false;
    }

    if (
      normalizeDeliveryMode(integration.deliveryMode) !== 'DELAYED' &&
      normalizeDeliveryMode(integration.deliveryMode) !== 'RECURRING'
    ) {
      return false;
    }

    const lifecycleRule = findLifecycleRule(integration.lifecycleRules, eventType);
    return lifecycleRule?.action === 'RESCHEDULE_PENDING';
  });

  const matches = [...directMatches, ...rescheduleMatches];

  log('debug', 'Resolved integrations for event processing', {
    scope: 'listIntegrationsForProcessing',
    orgId: normalizeOrgId(orgId),
    eventType,
    directMatchCount: directMatches.length,
    rescheduleMatchCount: rescheduleMatches.length,
    totalCount: matches.length,
  });

  return matches;
}

async function hasWaitingDeliveries(integrationId) {
  const db = await mongodb.getDbSafe();
  const waiting = await db.collection('scheduled_integrations').findOne(
    {
      integrationConfigId: mongodb.toObjectId(integrationId) || integrationId,
      status: { $in: ['PENDING', 'OVERDUE', 'PROCESSING'] },
    },
    { projection: { _id: 1 } },
  );
  return Boolean(waiting);
}

async function listInvalidationProfiles(orgId, eventType) {
  const scoped = await listScopedIntegrations(orgId);
  if (!eventType) return [];

  const candidates = scoped
    .filter((integration) => integration.direction === 'OUTBOUND' || !integration.direction)
    .map((integration) => ({ integration, profile: buildLifecycleProfile(integration, eventType) }))
    .filter(({ profile }) => profile);
  // A switched-off integration still takes cancellations for what it already has waiting: otherwise
  // switching it on again would send a message for something that was cancelled in the meantime.
  const profiles = [];
  for (const { integration, profile } of candidates) {
    // eslint-disable-next-line no-await-in-loop
    if (integration.isActive || (await hasWaitingDeliveries(integration.id))) profiles.push(profile);
  }

  log('debug', 'Resolved invalidation profiles', {
    scope: 'listInvalidationProfiles',
    orgId: normalizeOrgId(orgId),
    eventType,
    profileCount: profiles.length,
  });

  return profiles;
}

async function listConditionProfiles(orgId, eventType) {
  const scoped = await listScopedIntegrations(orgId);
  if (!eventType) return [];

  const profiles = scoped
    .filter((integration) => integration.isActive && (integration.direction === 'OUTBOUND' || !integration.direction))
    .map((integration) => buildConditionProfile(integration, eventType))
    .filter(Boolean);

  log('debug', 'Resolved condition profiles', {
    scope: 'listConditionProfiles',
    orgId: normalizeOrgId(orgId),
    eventType,
    profileCount: profiles.length,
  });

  return profiles;
}

async function getParentRidForEntity(orgId) {
  try {
    const dbClient = await mongodb.getDbSafe();
    const org = await dbClient.collection('organizations').findOne({ orgId }, { projection: { orgId: 1 } });
    if (org?.orgId) return org.orgId;

    const unit = await dbClient.collection('org_units').findOne({ rid: orgId }, { projection: { orgId: 1 } });
    if (unit?.orgId) return unit.orgId;
  } catch (err) {
    logError(err, { scope: 'getParentRidForEntity', orgId });
  }
  return orgId;
}

async function getIntegration(id) {
  const db = await mongodb.getDbSafe();
  const objectId = mongodb.toObjectId(id);

  log('debug', 'getIntegration called', {
    originalId: id,
    originalIdType: typeof id,
    isObjectId: id instanceof mongodb.ObjectId,
    convertedObjectId: objectId ? objectId.toString() : null,
  });

  if (!objectId) {
    log('error', 'CRITICAL: Failed to convert integration ID to ObjectId', {
      id,
      idType: typeof id,
      idValue: String(id),
    });
    return undefined;
  }

  const integration = await db.collection('integration_configs').findOne({ _id: objectId });

  if (!integration) {
    log('warn', 'Integration not found in database', {
      searchedId: objectId.toString(),
      originalId: id,
    });
  }

  return integration ? mapIntegrationFromMongo(integration) : undefined;
}

async function addIntegration(orgId, payload) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return undefined;

  const now = new Date();
  const db = await mongodb.getDbSafe();

  // Handle versioning fields
  const {
    version = '1.0.0',
    versionNotes = 'Initial version',
    compatibilityMode = 'BACKWARD_COMPATIBLE',
    isDefault = false,
    autoIncrement = false,
    versionStrategy = 'SEMANTIC',
  } = payload.metadata || {};

  // Generate signing secret for integration security
  const signingSecret = generateSigningSecret();
  const lifecycleValidation = validateLifecycleConfig({
    resourceType: payload.resourceType,
    subjectExtraction: payload.subjectExtraction,
    subjectMapping: payload.subjectMapping,
    lifecycleRules: payload.lifecycleRules,
  });
  const conditionValidation = validateConditionConfig({
    deliveryMode: payload.deliveryMode,
    resourceType: payload.resourceType,
    subjectExtraction: payload.subjectExtraction,
    subjectMapping: payload.subjectMapping,
    conditionConfig: payload.conditionConfig,
  });

  if (!lifecycleValidation.valid) {
    const error = new Error(lifecycleValidation.error);
    error.code = 'VALIDATION_ERROR';
    throw error;
  }
  if (!conditionValidation.valid) {
    const error = new Error(conditionValidation.error);
    error.code = 'VALIDATION_ERROR';
    throw error;
  }

  // Pipeline stages: validated here so every create path (API, duplicate, import,
  // templates) gets the same rules; a known provider starts with its templates.
  const stageFields = await stageConfig().stageFieldsForCreate(normalizedOrgId, payload);

  const integration = {
    name: payload.name,
    type: payload.type || payload.eventType,
    eventType: payload.type || payload.eventType,
    direction: payload.direction || 'OUTBOUND',
    orgId: normalizedOrgId,
    orgUnitRid: payload.orgUnitRid || normalizedOrgId,
    entityName: payload.entityName || 'Tenant',
    scope: payload.scope || 'INCLUDE_CHILDREN',
    excludedOrgUnits: payload.excludedOrgUnits || [],
    targetUrl: payload.targetUrl,
    httpMethod: payload.httpMethod,
    outgoingAuthType: payload.outgoingAuthType || 'NONE',
    outgoingAuthConfig: payload.outgoingAuthConfig || null,
    authType: payload.outgoingAuthType || 'NONE',
    authConfig: payload.outgoingAuthConfig || null,
    inboundAuthType: payload.inboundAuthType || null,
    inboundAuthConfig: payload.inboundAuthConfig || null,
    responseTransformation: payload.responseTransformation || null,
    streamResponse: !!payload.streamResponse,
    maxInboundFileSizeMb: Number.isFinite(Number(payload.maxInboundFileSizeMb))
      ? Math.max(1, Math.min(100, Math.floor(Number(payload.maxInboundFileSizeMb))))
      : 50,
    requestPolicy: normalizeRequestPolicy(payload.requestPolicy, payload.rateLimits) || null,
    rateLimits: normalizeRateLimit(payload.rateLimits) || null,
    preDeliveryChecks: normalizePreDeliveryChecks(payload.preDeliveryChecks) || null,
    // A provider the gateway knows (Qikchat) follows up by default; saving enabled:false opts out.
    // The template stage, when there is one, does what the old follow-up did: never both.
    deliveryFollowUp: normalizeDeliveryFollowUp(
      stageConfig().replacesFollowUp(stageFields.stages) ? payload.deliveryFollowUp : defaultFollowUpFor(payload)
    ),
    ...stageFields,
    isActive: payload.isActive !== false,
    // Defaults live here, not only in the route: every create path (API, import,
    // duplicate, template) gets the same timing even when it omits them.
    timeoutMs: numberOr(payload.timeoutMs, 30000),
    retryCount: numberOr(payload.retryCount, 3),
    retryDelaySeconds: normalizeRetryDelay(payload.retryDelaySeconds),
    // Pause between actions of a multi-action integration; null = use the org/default value.
    actionDelayMs: normalizeActionDelay(payload.actionDelayMs),
    useStepsForActions: payload.useStepsForActions === true,
    circuitState: 'CLOSED',
    consecutiveFailures: 0,
    circuitBreakerThreshold: numberOr(payload.circuitBreakerThreshold, 10),
    circuitRecoveryTimeMs: numberOr(payload.circuitRecoveryTimeMs, 300000),
    // Set by a retried create (Idempotency-Key); a duplicate create finds it.
    idempotencyKey: payload.idempotencyKey || null,
    idempotencyFingerprint: payload.idempotencyFingerprint || null,
    transformationMode: payload.transformationMode || 'NONE',
    transformation: payload.transformation || null,
    transformMode: payload.transformationMode || 'NONE',
    transformConfig: payload.transformation || null,
    // Stage fields may have normalized each action's stages.
    actions: stageFields.actions || payload.actions || null,
    // Optional: how to judge the destination's answer (services/response-rules).
    responseRules: Array.isArray(payload.responseRules) ? payload.responseRules : null,
    resourceType: payload.resourceType || null,
    subjectExtraction:
      lifecycleValidation.normalizedSubjectExtraction || conditionValidation.normalizedSubjectExtraction,
    lifecycleRules: lifecycleValidation.normalizedLifecycleRules,
    conditionConfig: conditionValidation.normalizedConditionConfig,
    cancelOnEvents:
      lifecycleValidation.normalizedLifecycleRules.length > 0
        ? lifecycleValidation.derivedCancelOnEvents
        : payload.cancelOnEvents || [],
    isInherited: payload.isInherited || false,
    sourceEntityName: payload.sourceEntityName || null,
    version,
    versionNotes,
    compatibilityMode,
    isDefault,
    autoIncrement,
    versionStrategy,
    signingSecret,
    signingSecrets: [signingSecret],
    enableSigning: false,
    signatureVersion: 'v1',
    deliveryMode: normalizeDeliveryMode(payload.deliveryMode || 'IMMEDIATE'),
    schedulingConfig: payload.schedulingConfig || null,
    provider: payload.provider || null,
    galleryExampleId: payload.galleryExampleId || null,
    galleryExampleConfig: payload.galleryExampleConfig || null,
    versionMode: ['pinned', 'latest'].includes(payload.versionMode) ? payload.versionMode : 'pinned',
    metadata: {
      ...payload.metadata,
      versioning: {
        version,
        versionNotes,
        compatibilityMode,
        isDefault,
        autoIncrement,
        versionStrategy,
      },
    },
    createdAt: now,
    updatedAt: now,
  };

  log('info', 'Generated signing secret for new integration', {
    integrationName: payload.name,
    secretPrefix: signingSecret.substring(0, 10) + '...',
    enableSigning: true,
  });

  // Every destination is new here (create, duplicate, template install), so every id is fresh.
  {
    const withIds = assignIdsOnCreate(integration);
    if (withIds.actions !== undefined) integration.actions = withIds.actions;
    if (withIds.primaryActionId) integration.primaryActionId = withIds.primaryActionId;
    else delete integration.primaryActionId;
  }

  // v2 is derived and stored beside the legacy fields the engine still reads.
  // Rollback is dropping `schemaVersion` and `deliveries`: nothing else depends
  // on them yet (slice 6 of the platform overhaul).
  // Deriving v2 must never block a save: a document it cannot read is logged and
  // saved without it (the engine reads the legacy fields).
  try {
    Object.assign(integration, v2FieldsFor(integration));
  } catch (error) {
    log('warn', 'Could not derive the v2 shape for a new integration', { orgId, error: error.message });
  }

  const result = await db.collection('integration_configs').insertOne(integration);
  integration._id = result.insertedId;
  const createdRevision = await captureRevision({ integrationId: result.insertedId, source: 'CREATED' });
  if (createdRevision && createdRevision.revision) {
    integration.liveRevision = createdRevision.revision;
  }

  return mapIntegrationFromMongo(integration);
}

async function updateIntegration(orgId, id, patch, options = {}) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return undefined;

  const now = new Date();
  const db = await mongodb.getDbSafe();

  // A save never moves an integration to another organization or changes its kind. The database
  // settings of a scheduled job are only taken from a caller that has checked them.
  const allowed = withoutIdentityFields(patch);
  const updateDoc = { ...(options.jobTargetsChecked ? allowed : withoutJobTargets(allowed)), updatedAt: now };

  if (updateDoc.eventType && !updateDoc.type) {
    updateDoc.type = updateDoc.eventType;
  } else if (updateDoc.type && !updateDoc.eventType) {
    updateDoc.eventType = updateDoc.type;
  }
  if (Object.prototype.hasOwnProperty.call(updateDoc, 'rateLimits')) {
    updateDoc.rateLimits = normalizeRateLimit(updateDoc.rateLimits);
  }
  if (Object.prototype.hasOwnProperty.call(updateDoc, 'retryDelaySeconds')) {
    updateDoc.retryDelaySeconds = normalizeRetryDelay(updateDoc.retryDelaySeconds);
  }
  if (
    Object.prototype.hasOwnProperty.call(updateDoc, 'requestPolicy') ||
    Object.prototype.hasOwnProperty.call(updateDoc, 'rateLimits')
  ) {
    updateDoc.requestPolicy = normalizeRequestPolicy(updateDoc.requestPolicy, updateDoc.rateLimits);
  }
  if (Object.prototype.hasOwnProperty.call(updateDoc, 'preDeliveryChecks')) {
    updateDoc.preDeliveryChecks = normalizePreDeliveryChecks(updateDoc.preDeliveryChecks);
  }
  if (Object.prototype.hasOwnProperty.call(updateDoc, 'deliveryFollowUp')) {
    updateDoc.deliveryFollowUp = normalizeDeliveryFollowUp(updateDoc.deliveryFollowUp);
  }
  if (Object.prototype.hasOwnProperty.call(updateDoc, 'actionDelayMs')) {
    updateDoc.actionDelayMs = normalizeActionDelay(updateDoc.actionDelayMs);
  }

  const existing = await getIntegration(id);
  const stageFields = await stageConfig().stageFieldsForUpdate(normalizedOrgId, existing, updateDoc);
  if (stageFields) Object.assign(updateDoc, stageFields);
  // Destinations keep their ids; only a destination added by this save gets a new one.
  if (Array.isArray(updateDoc.actions)) {
    updateDoc.actions = reconcileActionIds(updateDoc.actions, existing && existing.actions);
  }
  if (existing && sendsOnce({ ...existing, ...updateDoc }) && !isActionId(existing.primaryActionId)) {
    updateDoc.primaryActionId = reconcilePrimaryActionId(existing);
  }
  const mergedLifecycleConfig = {
    resourceType: Object.prototype.hasOwnProperty.call(updateDoc, 'resourceType')
      ? updateDoc.resourceType
      : existing?.resourceType,
    subjectExtraction: Object.prototype.hasOwnProperty.call(updateDoc, 'subjectExtraction')
      ? updateDoc.subjectExtraction
      : existing?.subjectExtraction,
    subjectMapping: Object.prototype.hasOwnProperty.call(updateDoc, 'subjectMapping') ? updateDoc.subjectMapping : null,
    lifecycleRules: Object.prototype.hasOwnProperty.call(updateDoc, 'lifecycleRules')
      ? updateDoc.lifecycleRules
      : existing?.lifecycleRules,
  };
  const mergedConditionConfig = {
    deliveryMode: Object.prototype.hasOwnProperty.call(updateDoc, 'deliveryMode')
      ? updateDoc.deliveryMode
      : existing?.deliveryMode,
    resourceType: Object.prototype.hasOwnProperty.call(updateDoc, 'resourceType')
      ? updateDoc.resourceType
      : existing?.resourceType,
    subjectExtraction: Object.prototype.hasOwnProperty.call(updateDoc, 'subjectExtraction')
      ? updateDoc.subjectExtraction
      : existing?.subjectExtraction,
    subjectMapping: Object.prototype.hasOwnProperty.call(updateDoc, 'subjectMapping') ? updateDoc.subjectMapping : null,
    conditionConfig: Object.prototype.hasOwnProperty.call(updateDoc, 'conditionConfig')
      ? updateDoc.conditionConfig
      : existing?.conditionConfig,
  };

  const lifecycleValidation = validateLifecycleConfig(mergedLifecycleConfig);
  const conditionValidation = validateConditionConfig(mergedConditionConfig);
  if (!lifecycleValidation.valid) {
    const error = new Error(lifecycleValidation.error);
    error.code = 'VALIDATION_ERROR';
    throw error;
  }
  if (!conditionValidation.valid) {
    const error = new Error(conditionValidation.error);
    error.code = 'VALIDATION_ERROR';
    throw error;
  }

  if (
    Object.prototype.hasOwnProperty.call(updateDoc, 'deliveryMode') ||
    Object.prototype.hasOwnProperty.call(updateDoc, 'resourceType') ||
    Object.prototype.hasOwnProperty.call(updateDoc, 'subjectExtraction') ||
    Object.prototype.hasOwnProperty.call(updateDoc, 'subjectMapping') ||
    Object.prototype.hasOwnProperty.call(updateDoc, 'lifecycleRules') ||
    Object.prototype.hasOwnProperty.call(updateDoc, 'conditionConfig')
  ) {
    updateDoc.resourceType = mergedLifecycleConfig.resourceType || null;
    updateDoc.subjectExtraction =
      lifecycleValidation.normalizedSubjectExtraction || conditionValidation.normalizedSubjectExtraction;
    updateDoc.subjectMapping = undefined;
    updateDoc.lifecycleRules = lifecycleValidation.normalizedLifecycleRules;
    updateDoc.conditionConfig = conditionValidation.normalizedConditionConfig;
    updateDoc.deliveryMode = normalizeDeliveryMode(mergedConditionConfig.deliveryMode || updateDoc.deliveryMode);
    updateDoc.cancelOnEvents =
      lifecycleValidation.normalizedLifecycleRules.length > 0
        ? lifecycleValidation.derivedCancelOnEvents
        : updateDoc.cancelOnEvents || existing?.cancelOnEvents || [];
  }

  const unsetDoc = {};
  if (Object.prototype.hasOwnProperty.call(updateDoc, 'subjectMapping')) {
    delete updateDoc.subjectMapping;
    unsetDoc.subjectMapping = '';
  }
  if (Array.isArray(options.unsetPaths)) {
    for (const path of options.unsetPaths) {
      if (!path || typeof path !== 'string' || isIdentityPath(path)) continue;
      const topKey = path.split('.')[0];
      if (!Object.prototype.hasOwnProperty.call(updateDoc, topKey)) {
        unsetDoc[path] = '';
      }
    }
  }

  log('debug', 'Updating integration', {
    operation: 'updateIntegration',
    id,
    excludedOrgUnits: updateDoc.excludedOrgUnits,
    scope: updateDoc.scope,
    type: updateDoc.type,
    eventType: updateDoc.eventType,
  });

  // Keep the derived v2 shape in step with the change (see addIntegration).
  if (existing) {
    try {
      const after = { ...existing, ...updateDoc };
      Object.assign(updateDoc, v2FieldsFor(after));
      const parity = assertParity({ ...after, ...updateDoc });
      if (!parity.ok) log('warn', 'Integration v2 parity drift', { id, differences: parity.differences });
    } catch (error) {
      log('warn', 'Could not derive the v2 shape for an integration update', { id, error: error.message });
    }
  }

  const updateOperation = { $set: updateDoc };
  if (Object.keys(unsetDoc).length > 0) {
    updateOperation.$unset = unsetDoc;
  }

  const selector = { _id: mongodb.toObjectId(id), ...integrationOrgQuery(normalizedOrgId) };
  const previous = await db.collection('integration_configs').findOne(selector);
  if (options.atomicCas && !previous) {
    return { conflict: false, integration: undefined };
  }

  if (previous) {
    if (options.expectedUpdatedAt) {
      selector.updatedAt =
        options.expectedUpdatedAt instanceof Date ? options.expectedUpdatedAt : new Date(options.expectedUpdatedAt);
    }
    if (
      options.expectedLiveRevision !== undefined &&
      options.expectedLiveRevision !== null &&
      previous.liveRevision !== undefined &&
      previous.liveRevision !== null
    ) {
      selector.liveRevision = Number(options.expectedLiveRevision);
    }
  }

  const writeResult = await db.collection('integration_configs').updateOne(selector, updateOperation);
  if (options.atomicCas && writeResult.matchedCount === 0) {
    return { conflict: true, current: await getIntegration(id) };
  }

  let savedRevision = null;
  if (previous && writeResult.matchedCount !== 0) {
    if (options.strictRevision) {
      try {
        savedRevision = await recordRevision({
          integrationId: previous._id,
          source: options.revisionSource || 'UPDATED',
          previous,
        });
      } catch (revErr) {
        // Roll back the live config so a failed publish leaves the previous live revision untouched.
        await db
          .collection('integration_configs')
          .replaceOne({ _id: previous._id }, previous)
          .catch((rollbackErr) => {
            logError(rollbackErr, { scope: 'updateIntegration.rollback', integrationId: String(previous._id) });
          });
        throw revErr;
      }
    } else {
      savedRevision = await captureRevision({
        integrationId: previous._id,
        source: options.revisionSource || 'UPDATED',
        previous,
      });
    }
  }

  const updated = await getIntegration(id);
  if (previous && writeResult.matchedCount !== 0) {
    // Pause, resume or cancel scheduled stage work to match the change.
    await stageConfig().applyStageLifecycle({ orgId: normalizedOrgId, integrationId: previous._id, before: previous, after: updated });
  }

  log('debug', 'Integration updated, retrieved:', {
    scope: 'updateIntegration:retrieved',
    id: updated?.id,
    excludedOrgUnits: updated?.excludedOrgUnits,
    type: updated?.type,
  });

  const mapped = updated && updated.orgId === normalizedOrgId ? updated : undefined;
  if (options.atomicCas) {
    return { conflict: false, integration: mapped, revision: savedRevision };
  }
  return mapped;
}

/**
 * Get integration config by type and direction
 * Used for INBOUND integrations to find the correct config
 */
async function getIntegrationByTypeAndDirection(orgId, type, direction) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return null;

  const db = await mongodb.getDbSafe();
  const doc = await db.collection('integration_configs').findOne({
    ...integrationOrgQuery(normalizedOrgId),
    type,
    direction,
    isActive: true,
  });

  return doc ? mapIntegrationFromMongo(doc) : null;
}

async function deleteIntegration(orgId, id) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return false;

  const db = await mongodb.getDbSafe();
  const result = await db.collection('integration_configs').deleteOne({
    _id: mongodb.toObjectId(id),
    ...integrationOrgQuery(normalizedOrgId),
  });
  if (result.deletedCount > 0) {
    // Its pending stage work is cancelled; run history stays.
    await stageConfig().applyStageLifecycle({ orgId: normalizedOrgId, integrationId: id, before: null, after: null });
  }
  return result.deletedCount > 0;
}

// Bulk update integrations (for enable/disable operations)
async function bulkUpdateIntegrations(orgId, ids, patch) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return { updatedCount: 0, failedIds: ids };

  patch = withoutJobTargets(withoutIdentityFields(patch));
  const db = await mongodb.getDbSafe();
  const now = new Date();

  const objectIds = [];
  const failedIds = [];

  for (const id of ids) {
    try {
      objectIds.push(mongodb.toObjectId(id));
    } catch (err) {
      failedIds.push(id);
      log('warn', 'Invalid integration ID in bulk update', { id, error: err.message });
    }
  }

  if (objectIds.length === 0) {
    return { updatedCount: 0, failedIds };
  }

  const selector = { _id: { $in: objectIds }, ...integrationOrgQuery(normalizedOrgId) };
  const previousDocs = await db.collection('integration_configs').find(selector).toArray();
  let result;
  if (Array.isArray(patch.actions)) {
    // Each integration keeps its own destination ids, so the patch is applied one by one.
    let modifiedCount = 0;
    for (const previous of previousDocs) {
      const actions = reconcileActionIds(patch.actions, previous.actions);
      const one = await db.collection('integration_configs').updateOne({ _id: previous._id }, { $set: { ...patch, actions, updatedAt: now } });
      modifiedCount += one.modifiedCount || 0;
    }
    result = { modifiedCount };
  } else {
    result = await db.collection('integration_configs').updateMany(selector, { $set: { ...patch, updatedAt: now } });
  }
  for (const previous of previousDocs) {
    await captureRevision({ integrationId: previous._id, source: 'UPDATED', previous });
  }

  log('info', 'Bulk update completed', {
    scope: 'bulkUpdateIntegrations',
    requested: ids.length,
    updated: result.modifiedCount,
    failed: failedIds.length,
  });

  return { updatedCount: result.modifiedCount, failedIds };
}

// Bulk delete integrations
async function bulkDeleteIntegrations(orgId, ids) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return { deletedCount: 0, failedIds: ids };

  const db = await mongodb.getDbSafe();

  const objectIds = [];
  const failedIds = [];

  for (const id of ids) {
    try {
      objectIds.push(mongodb.toObjectId(id));
    } catch (err) {
      failedIds.push(id);
      log('warn', 'Invalid integration ID in bulk delete', { id, error: err.message });
    }
  }

  if (objectIds.length === 0) {
    return { deletedCount: 0, failedIds };
  }

  const result = await db.collection('integration_configs').deleteMany({
    _id: { $in: objectIds },
    ...integrationOrgQuery(normalizedOrgId),
  });

  log('info', 'Bulk delete completed', {
    scope: 'bulkDeleteIntegrations',
    requested: ids.length,
    deleted: result.deletedCount,
    failed: failedIds.length,
  });

  return { deletedCount: result.deletedCount, failedIds };
}

async function listEventTypes(orgId) {
  const collection = await getCollection('event_types');
  const query = orgId ? { $or: [{ orgId }, { orgId: null }] } : { orgId: null };
  const docs = await collection
    .find(query, { projection: { type: 1, eventType: 1, orgId: 1, _id: 0 } })
    .sort({ type: 1, eventType: 1 })
    .toArray();

  // Deduplicate: org-specific wins over global template on same key
  const seen = new Set();
  return docs
    .sort((a, b) => {
      const aIsOrg = a.orgId !== null && a.orgId !== undefined;
      const bIsOrg = b.orgId !== null && b.orgId !== undefined;
      if (aIsOrg && !bIsOrg) return -1;
      if (!aIsOrg && bIsOrg) return 1;
      return 0;
    })
    .filter((d) => {
      const k = d.type || d.eventType;
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .map((d) => d.type || d.eventType)
    .filter(Boolean);
}

/** The integration if it belongs to `orgId` (mapped), else null. */
async function getOrgIntegration(orgId, integrationId) {
  const objectId = mongodb.toObjectId(integrationId);
  if (!objectId) return null;
  const db = await mongodb.getDbSafe();
  const integration = await db.collection('integration_configs').findOne({ _id: objectId, orgId });
  return integration ? mapIntegrationFromMongo(integration) : null;
}

async function getIntegrationById(integrationId) {
  const db = await mongodb.getDbSafe();
  const integration = await db.collection('integration_configs').findOne({ _id: mongodb.toObjectId(integrationId) });
  return integration ? mapIntegrationFromMongo(integration) : null;
}

module.exports = {
  allowedParentsCache,
  getAllowedParentRids,
  listIntegrations,
  listIntegrationsSummary,
  listIntegrationsForDelivery,
  listIntegrationsForProcessing,
  listInvalidationProfiles,
  listConditionProfiles,
  getParentRidForEntity,
  getIntegration,
  addIntegration,
  updateIntegration,
  getIntegrationByTypeAndDirection,
  deleteIntegration,
  bulkUpdateIntegrations,
  bulkDeleteIntegrations,
  listEventTypes,
  getIntegrationById,
  getOrgIntegration,
  findIntegrationByIdempotencyKey,
};
