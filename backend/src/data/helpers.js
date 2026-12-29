'use strict';
const { log, logError } = require('../logger');
const mongodb = require('../mongodb');
const { toIso } = require('../utils/time');
const { parsePositiveInt } = require('../utils/org-context');
const {
  normalizeLifecycleRules,
  normalizeSubjectExtraction,
  deriveCancelOnEvents,
} = require('../services/lifecycle-config');
const { normalizeConditionConfig, normalizeDeliveryMode } = require('../services/condition-config');

const useMongo = () => mongodb.isConnected();

function normalizeOrgId(value) {
  return parsePositiveInt(value);
}

function integrationOrgQuery(orgId) {
  return buildOrgScopeQuery(orgId);
}

function buildOrgScopeQuery(orgId) {
  return { orgId };
}

function addOrgScope(query, orgId) {
  const scope = buildOrgScopeQuery(orgId);
  if (!scope || Object.keys(scope).length === 0) return query;
  if (scope.$or) {
    // $or-style scoping: wrap in $and if query already has field conditions
    if (query.$and) {
      query.$and.push(scope);
    } else if (Object.keys(query).length === 0) {
      Object.assign(query, scope);
    } else {
      query.$and = [scope];
    }
  } else {
    // Simple field scoping (e.g., { orgId: 1 }) — merge directly
    Object.assign(query, scope);
  }
  return query;
}

function scheduledOrgQuery(orgId) {
  return buildOrgScopeQuery(orgId);
}

// Helper function to throw error when fallback is attempted
function fallbackDisabledError(operation) {
  const error = new Error(`Required data source unavailable for ${operation} - fallback storage is disabled`);
  error.code = 'FALLBACK_DISABLED';
  throw error;
}

// Helper to get MongoDB collection with automatic reconnection
async function getCollection(name) {
  const mongoDb = await mongodb.getDbSafe();
  return mongoDb.collection(name);
}

function toValidIsoDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// Map MongoDB document to API format
function mapIntegrationFromMongo(doc) {
  const orgId = doc.orgId;
  const orgUnitRid = doc.orgUnitRid || orgId;
  const lifecycleRules = normalizeLifecycleRules(doc.lifecycleRules);
  const subjectExtraction = normalizeSubjectExtraction(doc.subjectExtraction, doc.subjectMapping);
  const derivedCancelOnEvents = lifecycleRules.length > 0 ? deriveCancelOnEvents(lifecycleRules) : [];
  const normalizedDeliveryMode = normalizeDeliveryMode(doc.deliveryMode || 'IMMEDIATE');
  const conditionConfig = normalizeConditionConfig(doc.conditionConfig);
  return {
    id: doc._id.toString(),
    name: doc.name,
    type: doc.type || doc.eventType, // New field, fallback to eventType for backward compatibility
    eventType: doc.type || doc.eventType, // Keep eventType for backward compatibility
    direction: doc.direction || 'OUTBOUND', // Default to OUTBOUND for backward compatibility
    orgId,
    orgUnitRid,
    entityName: doc.entityName || orgId,
    scope: doc.scope,
    excludedOrgUnits: doc.excludedOrgUnits || doc.excludedEntityRids || [],
    targetUrl: doc.targetUrl,
    httpMethod: doc.httpMethod,
    outgoingAuthType: doc.outgoingAuthType,
    outgoingAuthConfig: doc.outgoingAuthConfig, // Already an object in MongoDB
    inboundAuthType: doc.inboundAuthType || null, // INBOUND authentication type
    inboundAuthConfig: doc.inboundAuthConfig || null, // INBOUND authentication config
    responseTransformation: doc.responseTransformation || null, // INBOUND response transformation
    streamResponse: !!doc.streamResponse, // INBOUND response streaming
    maxInboundFileSizeMb: doc.maxInboundFileSizeMb ?? 50,
    requestPolicy: doc.requestPolicy || null,
    rateLimits: doc.rateLimits || null, // Per-integration rate limiting
    preDeliveryChecks: doc.preDeliveryChecks || null, // URLs checked before each delivery
    deliveryFollowUp: doc.deliveryFollowUp || null, // script that asks the provider what became of an accepted send
    responseRules: Array.isArray(doc.responseRules) ? doc.responseRules : null, // when the status alone is not the truth
    stages: Array.isArray(doc.stages) ? doc.stages : [], // pipeline stages (src/stages)
    send: doc.send || null, // the Send step's bindings from before_send stage outputs
    stagesPaused: doc.stagesPaused === true, // kill switch for this integration's stages
    actionDelayMs: Number.isFinite(doc.actionDelayMs) ? doc.actionDelayMs : null, // this integration's wait between destinations
    stageBudgetMs: doc.stageBudgetMs || null, // latency budget shared by inline stages per attempt
    stageMigration: doc.stageMigration || null, // legacy configuration moving to stages (src/stages/migration)
    isActive: !!doc.isActive,
    timeoutMs: doc.timeoutMs,
    retryCount: doc.retryCount,
    retryDelaySeconds: doc.retryDelaySeconds ?? null,
    transformationMode: doc.transformationMode || 'NONE',
    transformation: doc.transformation, // Already an object in MongoDB
    authType: doc.outgoingAuthType,
    authConfig: doc.outgoingAuthConfig,
    transformMode: doc.transformationMode || 'NONE',
    transformConfig: doc.transformation || null,
    actions: doc.actions, // Multi-action integrations support
    primaryActionId: doc.primaryActionId || null,
    resourceType: doc.resourceType || null,
    subjectExtraction,
    lifecycleRules,
    conditionConfig,
    cancelOnEvents: doc.cancelOnEvents || derivedCancelOnEvents,
    isInherited: !!doc.isInherited,
    sourceEntityName: doc.sourceEntityName,
    version: doc.version,
    versionNotes: doc.versionNotes,
    compatibilityMode: doc.compatibilityMode || 'BACKWARD_COMPATIBLE',
    isDefault: !!doc.isDefault,
    autoIncrement: !!doc.autoIncrement,
    versionStrategy: doc.versionStrategy || 'SEMANTIC',
    metadata: doc.metadata || {},
    // Integration signing configuration (Standard Integrations)
    signingSecret: doc.signingSecret, // Current active secret
    signingSecrets: doc.signingSecrets || [], // All active secrets (for rotation)
    enableSigning: doc.enableSigning !== false, // Default to true
    signatureVersion: doc.signatureVersion || 'v1',
    // Lookup code mappings (e.g. internal service codes → external LIS codes)
    lookups: doc.lookups || [],
    // Scheduling configuration (MVP for delayed/recurring integrations)
    deliveryMode: normalizedDeliveryMode, // IMMEDIATE | DELAYED | RECURRING | WAIT_FOR_CONDITION
    schedulingConfig: doc.schedulingConfig || null, // { script, timezone, description }
    // Custom headers forwarded to the upstream target (supports {{placeholder}} substitution)
    customHeaders: doc.customHeaders || null,
    // Provider tag — human-readable label e.g. "QikChat WhatsApp", "ClevrTap", "Custom"
    provider: doc.provider || null,
    galleryExampleId: doc.galleryExampleId || null,
    galleryExampleConfig: doc.galleryExampleConfig || null,
    versionMode: ['pinned', 'latest'].includes(doc.versionMode) ? doc.versionMode : null,
    holdPaused: doc.holdPaused === true,
    liveRevision: doc.liveRevision ?? null,
    // Legacy documents can contain malformed timestamps. A bad historical
    // value must not make a list or export request fail for every record.
    createdAt: toValidIsoDate(doc.createdAt),
    updatedAt: toValidIsoDate(doc.updatedAt),
  };
}

function mapScheduledIntegrationFromMongo(doc) {
  const orgId = doc.orgId;
  const orgUnitRid = doc.orgUnitRid || orgId;
  return {
    id: doc._id.toString(),
    integrationConfigId: (doc.integrationConfigId || doc.integrationConfigId)?.toString() || null,
    webhookConfigId:
      doc.webhookConfigId?.toString?.() || (doc.integrationConfigId || doc.integrationConfigId)?.toString() || null,
    integrationName: doc.integrationName || doc.integrationName || null,
    webhookName: doc.webhookName || doc.integrationName || doc.integrationName || null,
    orgId,
    orgUnitRid,
    originalEventId: doc.originalEventId,
    eventType: doc.eventType,
    scheduledFor: doc.scheduledFor?.toISOString() || doc.scheduledFor,
    status: doc.status,
    payload: doc.payload,
    originalPayload: doc.originalPayload,
    targetUrl: doc.targetUrl,
    httpMethod: doc.httpMethod,
    timezone: doc.timezone || null,
    cancellationInfo: doc.cancellationInfo || null,
    cancelReason: doc.cancelReason || null,
    sendGeneration: Number.isInteger(doc.sendGeneration) && doc.sendGeneration > 0 ? doc.sendGeneration : 1,
    attemptCount: doc.attemptCount || 0,
    subject: doc.subject || null,
    subjectExtraction: normalizeSubjectExtraction(doc.subjectExtraction, doc.subjectMapping),
    lifecycleRules: normalizeLifecycleRules(doc.lifecycleRules),
    conditionConfig: normalizeConditionConfig(doc.conditionConfig),
    cancelOnEvents: doc.cancelOnEvents || [],
    recurringConfig: doc.recurringConfig || null,
    reminderRevision: doc.reminderRevision,
    reminderAppointmentAt: doc.reminderAppointmentAt,
    reminderDueAt: doc.reminderDueAt ? new Date(doc.reminderDueAt).toISOString() : doc.reminderDueAt,
    reminderLifecycle: doc.reminderLifecycle || null,
    processingStartedAt: doc.processingStartedAt,
    processingLeaseToken: doc.processingLeaseToken,
    createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : new Date().toISOString(),
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : new Date().toISOString(),
  };
}

function collectScriptLogsFromExecutionDoc(doc) {
  const metadata = doc.metadata || {};
  if (Array.isArray(metadata.scriptLogs) && metadata.scriptLogs.length > 0) {
    return metadata;
  }

  const scriptLogs = [];
  const steps = Array.isArray(doc.steps) ? doc.steps : [];
  for (const step of steps) {
    const stepLogs = step?.metadata?.scriptLogs;
    if (Array.isArray(stepLogs)) {
      scriptLogs.push(...stepLogs);
    }
  }

  if (scriptLogs.length === 0) {
    return metadata;
  }

  return {
    ...metadata,
    scriptLogs,
  };
}

function mapLogFromMongo(doc) {
  const responseStatus = doc.responseStatus ?? doc.response?.statusCode;
  const responseBody = doc.responseBody ?? doc.response?.body;
  const requestHeaders = doc.requestHeaders ?? doc.request?.headers;
  const requestPayload = doc.requestPayload ?? doc.request?.body;
  const requestQuery = doc.request?.query;
  const targetUrl = doc.targetUrl ?? doc.request?.url;
  const httpMethod = doc.httpMethod ?? doc.request?.method;
  const createdAt = doc.createdAt || doc.startedAt;
  const deliveredAt = doc.deliveredAt || null;
  const finishedAt = doc.finishedAt || null;

  return {
    id: doc._id.toString(),
    integrationConfigId: (doc.integrationConfigId || doc.integrationConfigId)?.toString() || null,
    integrationName: doc.integrationName || doc.integrationName || null,
    eventType: doc.eventType,
    eventId: doc.eventId || doc.messageId || null,
    orgId: doc.orgId,
    orgUnitRid: doc.orgUnitRid || null,
    integrationType: doc.integrationType || doc.eventType,
    direction: doc.direction || 'OUTBOUND',
    triggerType: doc.triggerType || 'EVENT',
    actionName: doc.actionName || null,
    actionIndex: Number.isFinite(doc.actionIndex) ? doc.actionIndex : null,
    actionId: doc.actionId || null,
    // Set when the delivery's destination can no longer be identified: { required, reason, at }
    destinationReview: doc.destinationReview || null,
    // Set when a replay sent the request and lost the answer: { at, reason }. Automatic retries stop until it is checked.
    outcomeUnknown: doc.outcomeUnknown || null,
    status: doc.status,
    errorCategory: doc.errorCategory || doc.error?.category || null,
    // Set when field-level redaction changed what was stored (replay must not resend it).
    redaction: doc.redaction || null,
    // The status is a real HTTP answer only; what the gateway did and what the partner said are separate (issue #19).
    responseStatus,
    gatewayOutcome: doc.gatewayOutcome || null,
    partnerOutcome: doc.partnerOutcome || null,
    partnerEvidence: doc.partnerEvidence || null,
    recipientOutcome: doc.recipientOutcome || null,
    responseTimeMs: doc.responseTimeMs,
    attemptCount: doc.attemptCount,
    lastAttemptAt: doc.lastAttemptAt?.toISOString?.() || doc.lastAttemptAt || null,
    updatedAt: doc.updatedAt?.toISOString?.() || doc.updatedAt || null,
    createdAt: createdAt?.toISOString?.(),
    deliveredAt: deliveredAt?.toISOString?.(),
    finishedAt: finishedAt?.toISOString?.(),
    errorMessage: doc.errorMessage,
    originalPayload: doc.originalPayload, // Original payload from notification_queue
    requestPayload, // Already an object in MongoDB
    requestQuery,
    responseBody: responseBody || undefined,
    targetUrl,
    httpMethod,
    metadata: collectScriptLogsFromExecutionDoc(doc),
    // Distributed tracing
    correlationId: doc.correlationId,
    traceId: doc.traceId,
    // Request details
    requestHeaders,
    inboundRequestHeaders: doc.inboundRequestHeaders || null,
    clientIp: doc.clientIp || null,
    executionTrace: doc.executionTrace || null,
    // What became of an accepted send, once its follow-up script has checked (see delivery-follow-up.js).
    followUp: doc.followUp || null,
    stageSummary: doc.stageSummary || null, // latest status per pipeline stage (no bodies)
    shouldRetry: doc.shouldRetry,
    // Integration signing details (for audit trail)
    messageId: doc.messageId, // Unique message identifier
    timestamp: doc.timestamp, // Unix timestamp when integration was sent
    signature: doc.signature, // The signature that was sent
    signatureHeaders: doc.signatureHeaders, // All signature headers sent
  };
}

function mapAlertCenterLog(doc) {
  return {
    id: doc._id.toString(),
    orgId: doc.orgId,
    type: doc.type,
    channel: doc.channel,
    status: doc.status,
    subject: doc.subject,
    recipients: doc.recipients || [],
    totalFailures: doc.totalFailures ?? null,
    windowStart: doc.windowStart?.toISOString?.() || doc.windowStart,
    windowEnd: doc.windowEnd?.toISOString?.() || doc.windowEnd,
    errorMessage: doc.errorMessage || null,
    errorStack: doc.errorStack || null,
    payload: doc.payload || null,
    providerUrl: doc.providerUrl || null,
    providerResponse: doc.providerResponse || null,
    createdAt: doc.createdAt?.toISOString?.() || new Date().toISOString(),
  };
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const mergeConfigs = (base, override) => {
  if (override === undefined) return base;
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return override;
  }

  const merged = { ...base };
  Object.keys(override).forEach((key) => {
    merged[key] = mergeConfigs(base[key], override[key]);
  });
  return merged;
};

const stripUiConfig = (configDoc) => {
  if (!configDoc) return null;
  const { _id, orgId, createdAt, updatedAt, updatedBy, version, ...rest } = configDoc;
  return rest;
};

module.exports = {
  useMongo,
  normalizeOrgId,
  integrationOrgQuery,
  buildOrgScopeQuery,
  addOrgScope,
  scheduledOrgQuery,
  fallbackDisabledError,
  getCollection,
  mapIntegrationFromMongo,
  toValidIsoDate,
  mapScheduledIntegrationFromMongo,
  mapLogFromMongo,
  mapAlertCenterLog,
  isPlainObject,
  mergeConfigs,
  stripUiConfig,
};
