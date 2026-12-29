/**
 * Integrations Route Handler
 *
 * Handles INBOUND integrations - real-time API calls from the client app to external systems
 * POST /api/v1/integrations/:type?orgId=<rid>
 */

const express = require('express');
const { evaluateResponseRules, validateResponseRules } = require('../services/response-rules');
const {
  assertMayEditStages,
  stageFieldsForCreate,
  stageFieldsForUpdate,
  applyStageLifecycle,
} = require('../stages/integration-config');

const router = express.Router();
const { sendingPausedResponse } = require('../services/sending-guard');
const { parsePositiveInt } = require('../utils/org-context');
require('./route-authorization').authorizeRouter(router, {
  GET: 'integration:view', POST: 'integration:create', PUT: 'integration:edit', PATCH: 'integration:edit', DELETE: 'integration:delete',
}, {
  permissionForPath(method, path, fallback) {
    if (method === 'POST' && path.indexOf('/refresh-token') !== -1) return 'integration:configure_auth';
    if (method === 'POST' && path.endsWith('/draft/simulate')) return 'integration:test';
    if (method === 'POST' && (path.endsWith('/draft/publish') || path.endsWith('/draft/rebase'))) return 'integration:edit';
    if (method === 'DELETE' && path.endsWith('/draft')) return 'integration:edit';
    if (method === 'POST' && path.endsWith('/test')) return 'integration:test';
    if (method === 'POST' && path !== '/') return 'integration:view';
    return fallback;
  },
  pathPermissions: [
    { method: 'GET', path: '/:id/draft', permission: 'integration:view' },
    { method: 'PUT', path: '/:id/draft', permission: 'integration:edit' },
    { method: 'DELETE', path: '/:id/draft', permission: 'integration:edit' },
    { method: 'POST', path: '/:id/draft/simulate', permission: 'integration:test' },
    { method: 'GET', path: '/:id/draft/review', permission: 'integration:view' },
    { method: 'POST', path: '/:id/draft/publish', permission: 'integration:edit' },
    { method: 'POST', path: '/:id/draft/rebase', permission: 'integration:edit' },
  ],
});
const { requestAxiosForOrg } = require('../services/destination-http-client');
const { claimInboundRequest, settleInboundClaim } = require('../services/inbound-deduplication');
const multer = require('multer');
const mongodb = require('../mongodb');
const data = require('../data');
const { captureRevision } = require('../data/integration-revisions');
const { isInternalCall } = require('../utils/internal-call');
const runtimeConfig = require('../config');
const { buildAuthHeaders, clearCachedToken } = require('../processor/auth-helper');
const { applyTransform, applyResponseTransform, hasResponseTransform, truncateForTrace, validateScript, scriptMistake } = require('../services/transformer');
const { maskSensitiveData } = require('../utils/mask');
const { maskIntegrationSecrets, restoreMaskedSecrets, containsSecretMask } = require('../utils/integration-secrets');
const { withoutIdentityFields } = require('../utils/identity-fields');
const { requireSuperAdmin } = require('../middleware/permission');
const { auditIntegration } = require('../middleware/audit');
const { log } = require('../logger');
const { ObjectId } = require('mongodb');
const { createExecutionLogger } = require('../utils/execution-logger');
const adapterRegistry = require('../services/communication/adapter-registry');
const { validateLookupConfigs } = require('../services/lookup-validator');
const { isSenderRoutingEnabled, resolveSenderRoute } = require('../services/communication/sender-routing');
const {
  normalizeRateLimit,
  normalizeRequestPolicy,
  evaluateInboundRequestPolicy,
  validateRequestPolicy,
} = require('../services/request-policy');
const { verifySignedRequest } = require('../services/integration-signing');
const { resolveCustomHeaders } = require('../utils/custom-headers');
const { resolveClientIp } = require('../utils/client-ip');
const { declare, revisionOf, destinationCount } = require('../utils/test-declaration');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const STREAM_HEADER_BLOCKLIST = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const filterStreamHeaders = (headers = {}) => {
  const filtered = {};
  Object.entries(headers).forEach(([key, value]) => {
    if (!key) return;
    const lowerKey = key.toLowerCase();
    if (STREAM_HEADER_BLOCKLIST.has(lowerKey)) return;
    filtered[key] = value;
  });
  return filtered;
};

/**
 * A refusal the integration expects, such as "no such patient": a response rule
 * with outcome SUCCESS matches it. The caller's reply does not change.
 */
const expectedRefusal = (config, status, body) => {
  const bodyText = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  const rule = evaluateResponseRules(config.responseRules, { status, bodyText });
  return rule?.outcome === 'SUCCESS' ? rule : null;
};

const readStreamBody = (stream, limit = 5000) =>
  new Promise((resolve) => {
    if (!stream || typeof stream.on !== 'function') {
      resolve(null);
      return;
    }

    const chunks = [];
    let total = 0;

    stream.on('data', (chunk) => {
      if (!chunk || total >= limit) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = limit - total;
      if (buffer.length > remaining) {
        chunks.push(buffer.slice(0, remaining));
        total = limit;
      } else {
        chunks.push(buffer);
        total += buffer.length;
      }
    });

    stream.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    stream.on('error', () => resolve('[stream read error]'));
  });

const computeRetryDelayMs = (attempt, baseMs = 1000, capMs = 5000) => {
  const jitter = Math.floor(Math.random() * 250);
  const delay = Math.min(baseMs * 2 ** Math.max(0, attempt - 1), capMs);
  return delay + jitter;
};

const isRetryableStatus = (status) => status === 408 || status === 429 || status >= 500;

const isRetryableError = (error) => {
  const code = error?.code;
  return code === 'ECONNABORTED' || code === 'ETIMEDOUT' || code === 'ENOTFOUND' || code === 'ECONNREFUSED';
};

const DEFAULT_INBOUND_FILE_SIZE_MB = 50;
const MAX_INBOUND_FILE_SIZE_MB = 100;
const DEFAULT_INBOUND_FILE_SIZE_BYTES = DEFAULT_INBOUND_FILE_SIZE_MB * 1024 * 1024;
const MAX_INBOUND_FILE_SIZE_BYTES = MAX_INBOUND_FILE_SIZE_MB * 1024 * 1024;
const createInboundMultipartUpload = (fileSizeBytes) =>
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: fileSizeBytes, files: 1 },
  }).single('file');

const INBOUND_BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);
const TOKEN_AUTH_TYPES = new Set(['OAUTH2', 'CUSTOM']);

const createNoopExecutionLogger = () => ({
  start: async () => {},
  addStep: async () => {},
  updateStatus: async () => {},
  fail: async () => {},
  success: async () => {},
});

const buildInboundRuntimeReplayPayload = ({ requestBody, queryParams, requestHeaders, inboundFile }) => ({
  body: requestBody || {},
  query: queryParams || {},
  headers: requestHeaders || {},
  file: inboundFile
    ? {
        fieldName: inboundFile.fieldName,
        originalName: inboundFile.originalName,
        mimeType: inboundFile.mimeType,
        sizeBytes: inboundFile.sizeBytes,
        base64: inboundFile.base64 || '',
      }
    : null,
});

const buildInboundRuntimeReplayMetadata = ({ type, requestUrl, requestMethod, streamResponse }) => ({
  replayMode: 'INBOUND_RUNTIME',
  eventType: type,
  requestUrl,
  requestMethod,
  streamResponse: streamResponse === true,
});

const isInboundMinimalLoggingEnabled = () => runtimeConfig.logging?.inboundMinimalMode === true;

const resolveHttpMethod = (config) => String(config?.httpMethod || 'POST').toUpperCase();

const resolveTimeoutMs = (config) => {
  const raw = Number(config?.timeoutMs ?? config?.timeout);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return 30000;
};

const resolveContentType = (config) => {
  const raw = config?.contentType;
  if (!raw || typeof raw !== 'string') return 'application/json';
  return raw;
};

const normalizeInboundFileSizeMb = (value, fallback = DEFAULT_INBOUND_FILE_SIZE_MB) => {
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(MAX_INBOUND_FILE_SIZE_MB, Math.max(1, Math.floor(raw)));
};

const resolveInboundMaxFileSizeMb = (config) =>
  normalizeInboundFileSizeMb(config?.maxInboundFileSizeMb, DEFAULT_INBOUND_FILE_SIZE_MB);

const resolveInboundMaxFileSizeBytes = (config) => resolveInboundMaxFileSizeMb(config) * 1024 * 1024;

const isMultipartContentType = (contentType) =>
  String(contentType || '')
    .toLowerCase()
    .includes('multipart/form-data');

const isPdfUpload = (file) => {
  if (!file) return false;
  const mime = String(file.mimetype || '').toLowerCase();
  const name = String(file.originalname || '').toLowerCase();
  return mime === 'application/pdf' || name.endsWith('.pdf');
};

// API responses never carry credentials; see utils/integration-secrets.
const mapIntegrationConfig = (integration) => {
  if (!integration) return integration;
  const mapped = maskIntegrationSecrets(integration);
  if (integration._id) {
    mapped.id = integration._id.toString();
    mapped._id = integration._id.toString();
  }
  return mapped;
};

function validateCommunicationAction(action) {
  if (!action || action.kind !== 'COMMUNICATION') {
    return null;
  }

  const cfg = action.communicationConfig || {};
  if (!cfg.channel) return 'communicationConfig.channel is required';
  if (!cfg.provider) return 'communicationConfig.provider is required';

  if (cfg.channel === 'EMAIL' && cfg.provider === 'ROUTED_EMAIL') {
    const senderRouting = cfg.senderRouting || {};
    if (senderRouting.enabled !== true) {
      return 'communicationConfig.senderRouting.enabled must be true for ROUTED_EMAIL';
    }
    if (!senderRouting.defaultProfileId && !senderRouting.defaultProfileKey) {
      return 'communicationConfig.senderRouting.defaultProfileId or defaultProfileKey is required for ROUTED_EMAIL';
    }
    return null;
  }

  if (cfg.channel === 'EMAIL' && cfg.provider === 'SMTP') {
    const smtp = cfg.smtp || {};
    if (!smtp.host) return 'communicationConfig.smtp.host is required';
    if (!smtp.port || !Number.isFinite(Number(smtp.port))) {
      return 'communicationConfig.smtp.port is required and must be numeric';
    }
    const port = Number(smtp.port);
    if (port <= 0 || port > 65535) {
      return 'communicationConfig.smtp.port must be between 1 and 65535';
    }
    if (!smtp.username) return 'communicationConfig.smtp.username is required';
    if (!smtp.password) return 'communicationConfig.smtp.password is required';
    if (!smtp.fromEmail) return 'communicationConfig.smtp.fromEmail is required';
  }

  if (cfg.channel === 'WHATSAPP' && cfg.provider === 'META') {
    const meta = cfg.meta || {};
    if (!meta.phoneNumberId) return 'communicationConfig.meta.phoneNumberId is required';
    if (!meta.accessToken) return 'communicationConfig.meta.accessToken is required';
  }

  if (cfg.channel === 'PUSH' && cfg.provider === 'FCM') {
    const fcm = cfg.fcm || {};
    if (!fcm.projectId) return 'communicationConfig.fcm.projectId is required';
    if (!fcm.clientEmail) return 'communicationConfig.fcm.clientEmail is required';
    if (!fcm.privateKey) return 'communicationConfig.fcm.privateKey is required';
  }

  if (cfg.channel === 'SMS' && cfg.provider === 'MSG91') {
    // Config stored at communicationConfig.msg91.* (same pattern as .meta.*, .fcm.*)
    const msg91 = cfg.msg91 || {};
    if (!msg91.authKey) return 'communicationConfig.msg91.authKey is required';
    if (!msg91.senderId) return 'communicationConfig.msg91.senderId is required';
    if (msg91.senderId.length !== 6) return 'communicationConfig.msg91.senderId must be exactly 6 characters';
  }

  // Future SMS providers: add validation blocks here following the same pattern
  // if (cfg.channel === 'SMS' && cfg.provider === 'TWILIO') { ... }

  return null;
}

function validateInboundPayload(payload) {
  if (!payload?.name || !payload?.type) {
    return 'Missing required fields: name, type';
  }
  const [ruleProblem] = validateResponseRules(payload.responseRules);
  if (ruleProblem) return ruleProblem;

  const inboundAuthType = String(payload.inboundAuthType || 'NONE').toUpperCase();
  const inboundAuthConfig = payload.inboundAuthConfig || {};
  if (inboundAuthType === 'HMAC') {
    const hasSecret =
      (typeof inboundAuthConfig.secret === 'string' && inboundAuthConfig.secret.trim()) ||
      (Array.isArray(inboundAuthConfig.secrets) &&
        inboundAuthConfig.secrets.some((secret) => String(secret || '').trim()));

    if (!hasSecret) {
      return 'inboundAuthConfig.secret is required for HMAC auth';
    }

    if (
      inboundAuthConfig.toleranceSeconds !== undefined &&
      (!Number.isFinite(Number(inboundAuthConfig.toleranceSeconds)) || Number(inboundAuthConfig.toleranceSeconds) < 0)
    ) {
      return 'inboundAuthConfig.toleranceSeconds must be a non-negative number when provided';
    }
  }

  if (payload.maxInboundFileSizeMb !== undefined) {
    const maxInboundFileSizeMb = Number(payload.maxInboundFileSizeMb);
    if (!Number.isFinite(maxInboundFileSizeMb)) {
      return 'maxInboundFileSizeMb must be a number when provided';
    }
    if (maxInboundFileSizeMb < 1 || maxInboundFileSizeMb > MAX_INBOUND_FILE_SIZE_MB) {
      return `maxInboundFileSizeMb must be between 1 and ${MAX_INBOUND_FILE_SIZE_MB}`;
    }
  }

  if (payload.rateLimits !== undefined && payload.rateLimits !== null) {
    if (typeof payload.rateLimits !== 'object' || Array.isArray(payload.rateLimits)) {
      return 'rateLimits must be an object when provided';
    }
  }

  const requestPolicyError = validateRequestPolicy(payload.requestPolicy);
  if (requestPolicyError) {
    return requestPolicyError;
  }

  if (payload.lookups !== undefined && payload.lookups !== null) {
    if (!Array.isArray(payload.lookups)) {
      return 'lookups must be an array when provided';
    }
    try {
      validateLookupConfigs(payload.lookups);
    } catch (error) {
      return error.message;
    }
  }

  const actions = Array.isArray(payload.actions) ? payload.actions : [];
  const communicationActions = actions.filter((a) => a?.kind === 'COMMUNICATION');
  const hasCommunicationAction = communicationActions.length > 0;

  if (!hasCommunicationAction && !payload?.targetUrl) {
    return 'Missing required field: targetUrl (required for HTTP integrations)';
  }

  for (const action of communicationActions) {
    const err = validateCommunicationAction(action);
    if (err) return err;
  }

  for (const [name, transformation] of [['request', payload.requestTransformation], ['response', payload.responseTransformation]]) {
    if (transformation?.mode === 'SCRIPT' && transformation.script && !validateScript(transformation.script)) {
      return `Invalid ${name} transformation script${scriptMistake(transformation.script)}`;
    }
  }

  return null;
}

function buildOrgScopeQuery(orgId) {
  const normalizedOrgId = parsePositiveInt(orgId);
  if (!normalizedOrgId) {
    const { ValidationError } = require('../utils/errors');
    throw new ValidationError('A valid orgId is required');
  }
  return { orgId: normalizedOrgId };
}

function getByPath(obj, path) {
  if (!path || !obj || typeof obj !== 'object') return undefined;
  return path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

function resolveTargetUrlTemplate(template, context = {}) {
  if (!template || typeof template !== 'string') return template;
  return template.replace(/\{\{\s*([^}]+)\s*\}\}/g, (_match, rawExpr) => {
    const expr = String(rawExpr || '').trim();
    if (!expr) return '';
    const value = getByPath(context, expr);
    return value === undefined || value === null ? '' : String(value);
  });
}

async function parseInboundRuntimeRequest(req, res, next) {
  const method = String(req.method || '').toUpperCase();
  if (!INBOUND_BODY_METHODS.has(method)) {
    return next();
  }

  const isMultipart = req.is('multipart/form-data');
  if (!isMultipart) {
    return next();
  }

  let inboundFileSizeBytes = DEFAULT_INBOUND_FILE_SIZE_BYTES;
  // Authenticated callers act for the org they authenticated as; the public
  // route identifies the org from the query and relies on the integration's
  // own inbound auth.
  const resolvedOrgId = Number(req.user ? req.orgId : req.query?.orgId);
  if (Number.isFinite(resolvedOrgId) && resolvedOrgId > 0 && req.params?.type) {
    try {
      const db = await mongodb.getDbSafe();
      // Fetch the full config here (no projection) so the main handler can reuse it
      // from req.resolvedInboundConfig, avoiding a second findOne per request.
      const inboundConfig = await db
        .collection('integration_configs')
        .findOne(
          Object.assign(
            { type: req.params.type, direction: 'INBOUND', isActive: true },
            buildOrgScopeQuery(resolvedOrgId)
          )
        );
      inboundFileSizeBytes = resolveInboundMaxFileSizeBytes(inboundConfig);
      req.resolvedInboundConfig = inboundConfig || null; // cache for main handler
    } catch (error) {
      log('warn', 'Failed to resolve per-integration inbound file size, using default limit', {
        type: req.params.type,
        orgId: resolvedOrgId,
        error: error.message,
      });
    }
  }

  const effectiveFileSizeBytes = Math.min(inboundFileSizeBytes, MAX_INBOUND_FILE_SIZE_BYTES);
  const upload = createInboundMultipartUpload(effectiveFileSizeBytes);

  return upload(req, res, (err) => {
    if (err) {
      const isTooLarge = err.code === 'LIMIT_FILE_SIZE';
      const effectiveFileSizeMb = Math.floor(effectiveFileSizeBytes / (1024 * 1024));
      return res.status(isTooLarge ? 413 : 400).json({
        error: isTooLarge ? 'FILE_TOO_LARGE' : 'INVALID_MULTIPART_REQUEST',
        message: isTooLarge
          ? `File exceeds maximum size of ${effectiveFileSizeMb}MB`
          : err.message || 'Invalid multipart form-data payload',
      });
    }

    if (req.file) {
      req.inboundFile = {
        fieldName: req.file.fieldname,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
        buffer: req.file.buffer,
        base64: req.file.buffer ? req.file.buffer.toString('base64') : '',
      };
    } else {
      req.inboundFile = null;
    }

    return next();
  });
}

/**
 * CRUD Endpoints for Inbound Integration Management
 */

// GET /api/v1/inbound-integrations - List all inbound integrations
router.get('/', async (req, res) => {
  try {
    const db = await mongodb.getDbSafe();
    const integrations = await db
      .collection('integration_configs')
      .find({
        ...buildOrgScopeQuery(req.orgId),
        direction: 'INBOUND',
      })
      .sort({ createdAt: -1 })
      .toArray();

    res.json(integrations.map(mapIntegrationConfig));
  } catch (error) {
    log('error', 'Failed to fetch inbound integrations', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Failed to fetch inbound integrations',
    });
  }
});

// GET /api/v1/inbound-integrations/:id - Get single inbound integration
router.get('/:id([0-9a-fA-F]{24})', async (req, res) => {
  try {
    const { id } = req.params;

    const db = await mongodb.getDbSafe();
    const integration = await db.collection('integration_configs').findOne({
      _id: new ObjectId(id),
      ...buildOrgScopeQuery(req.orgId),
      direction: 'INBOUND',
    });

    if (!integration) {
      return res.status(404).json({
        success: false,
        error: 'Inbound integration not found',
      });
    }

    res.json(mapIntegrationConfig(integration));
  } catch (error) {
    log('error', 'Failed to fetch inbound integration', { error: error.message, id: req.params.id });
    res.status(500).json({
      success: false,
      error: 'Failed to fetch inbound integration',
    });
  }
});

// Drafts on revisions for inbound integrations (#35)
const inboundDraftService = () => require('../services/integration-draft-service');
const inboundActorFrom = (req) =>
  req.user ? { id: String(req.user.id || req.user._id || ''), email: req.user.email || null } : null;

router.get('/:id([0-9a-fA-F]{24})/draft', async (req, res, next) => {
  try {
    return res.json(await inboundDraftService().getDraftState(req.orgId, req.params.id));
  } catch (error) {
    return next(error);
  }
});

router.put('/:id([0-9a-fA-F]{24})/draft', async (req, res, next) => {
  try {
    if (req.user?.isPortalSession || req.user?.role === 'VIEWER') {
      return res.status(403).json({ error: 'Read-only access cannot edit drafts.' });
    }
    const body = req.body || {};
    const result = await inboundDraftService().saveDraft(req.orgId, req.params.id, {
      changes: body.changes || {},
      clearedSecrets: body.clearedSecrets,
      clearedPaths: body.clearedPaths,
      revertedSecrets: body.revertedSecrets,
      keepReplacedSecrets: body.keepReplacedSecrets,
      replacePatch: body.replacePatch === true,
      expectedDraftVersion: body.expectedDraftVersion,
      expectedBaseRevision: body.expectedBaseRevision,
      expectedBaseUpdatedAt: body.expectedBaseUpdatedAt,
      actor: inboundActorFrom(req),
    });
    if (result.conflict) return res.status(409).json(result);
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.delete('/:id([0-9a-fA-F]{24})/draft', async (req, res, next) => {
  try {
    if (req.user?.isPortalSession || req.user?.role === 'VIEWER') {
      return res.status(403).json({ error: 'Read-only access cannot discard drafts.' });
    }
    const expectedDraftVersion = req.query.expectedDraftVersion ?? req.body?.expectedDraftVersion;
    const result = await inboundDraftService().discardDraft(req.orgId, req.params.id, { expectedDraftVersion });
    if (result.conflict) return res.status(409).json(result);
    return res.json({ discarded: result.discarded });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id([0-9a-fA-F]{24})/draft/simulate', async (req, res, next) => {
  try {
    if (req.user?.isPortalSession || req.user?.role === 'VIEWER') {
      return res.status(403).json({ error: 'Read-only access cannot simulate drafts.' });
    }
    const result = await inboundDraftService().simulateDraft(req.orgId, req.params.id, {
      sample: req.body?.sample,
      actor: inboundActorFrom(req),
      user: req.user,
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.get('/:id([0-9a-fA-F]{24})/draft/review', async (req, res, next) => {
  try {
    return res.json(await inboundDraftService().reviewDraft(req.orgId, req.params.id, { user: req.user }));
  } catch (error) {
    return next(error);
  }
});

router.post('/:id([0-9a-fA-F]{24})/draft/publish', async (req, res, next) => {
  try {
    if (req.user?.isPortalSession || req.user?.role === 'VIEWER') {
      return res.status(403).json({ error: 'Read-only access cannot publish drafts.' });
    }
    const body = req.body || {};
    const result = await inboundDraftService().publishDraft(req.orgId, req.params.id, {
      expectedRevision: body.expectedRevision,
      expectedUpdatedAt: body.expectedUpdatedAt,
      expectedDraftVersion: body.expectedDraftVersion,
      user: req.user,
      req,
      auditIntegration,
    });
    if (result.conflict) return res.status(409).json(result);
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

router.post('/:id([0-9a-fA-F]{24})/draft/rebase', async (req, res, next) => {
  try {
    if (req.user?.isPortalSession || req.user?.role === 'VIEWER') {
      return res.status(403).json({ error: 'Read-only access cannot rebase drafts.' });
    }
    const result = await inboundDraftService().rebaseDraft(req.orgId, req.params.id, {
      expectedDraftVersion: req.body?.expectedDraftVersion,
      actor: inboundActorFrom(req),
    });
    if (result.conflict) return res.status(409).json(result);
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

// POST /api/v1/inbound-integrations - Create inbound integration
router.post('/', async (req, res, next) => {
  try {
    const {
      name,
      type,
      targetUrl,
      httpMethod = 'POST',
      inboundAuthType = 'NONE',
      inboundAuthConfig = {},
      outgoingAuthType = 'NONE',
      outgoingAuthConfig = {},
      requestTransformation = { mode: 'SCRIPT', script: '' },
      responseTransformation = { mode: 'SCRIPT', script: '' },
      streamResponse = false,
      requestPolicy = null,
      rateLimits = null,
      timeout = 10000,
      retryCount = 3,
      contentType = 'application/json',
      maxInboundFileSizeMb = DEFAULT_INBOUND_FILE_SIZE_MB,
      isActive = true,
      lookups = null,
      actions = null, // NEW: Support actions array for COMMUNICATION integrations
    } = req.body;

    const validationError = validateInboundPayload(req.body);
    if (validationError) {
      return res.status(400).json({
        success: false,
        error: validationError,
      });
    }

    // Check for duplicate type
    const db = await mongodb.getDbSafe();
    const existing = await db.collection('integration_configs').findOne({
      ...buildOrgScopeQuery(req.orgId),
      type: type,
      direction: 'INBOUND',
    });

    if (existing) {
      return res.status(409).json({
        success: false,
        error: `Inbound integration with type '${type}' already exists for this tenant`,
      });
    }

    // Pipeline stages: an inbound integration's deliveries are its actions (email, SMS...).
    assertMayEditStages(req);
    const stageFields = await stageFieldsForCreate(req.orgId, { ...req.body, direction: 'INBOUND', actions: actions || null });

    const integrationConfig = {
      orgId: req.orgId,
      name,
      type,
      direction: 'INBOUND',
      targetUrl,
      httpMethod,
      inboundAuthType,
      inboundAuthConfig,
      outgoingAuthType,
      outgoingAuthConfig,
      requestTransformation,
      responseTransformation,
      streamResponse: !!streamResponse,
      requestPolicy: normalizeRequestPolicy(requestPolicy, rateLimits),
      rateLimits: normalizeRateLimit(rateLimits),
      timeout,
      timeoutMs: timeout,
      retryCount,
      contentType,
      maxInboundFileSizeMb: normalizeInboundFileSizeMb(maxInboundFileSizeMb),
      isActive,
      lookups: Array.isArray(lookups) ? lookups : null,
      ...stageFields,
      actions: stageFields.actions || actions || null, // NEW: Support actions array
      createdAt: new Date(),
      updatedAt: new Date(),
      createdBy: req.user?.username || 'system',
    };

    const result = await db.collection('integration_configs').insertOne(integrationConfig);
    await captureRevision({ integrationId: result.insertedId, source: 'CREATED' });

    log('info', 'Inbound integration created', {
      id: result.insertedId.toString(),
      name,
      type,
      orgId: req.orgId,
    });
    await auditIntegration.created(req, { ...integrationConfig, _id: result.insertedId });

    res.status(201).json({
      success: true,
      id: result.insertedId.toString(),
      message: 'Inbound integration created successfully',
    });
  } catch (error) {
    // Validation and permission errors (stages) answer as everywhere else.
    if (error.statusCode) return next(error);
    log('error', 'Failed to create inbound integration', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Failed to create inbound integration',
    });
  }
});

// PUT /api/v1/inbound-integrations/:id - Update inbound integration
// Super admins can see stored credentials in the UI; every reveal is audited.
router.get('/:id([0-9a-fA-F]{24})/credentials', requireSuperAdmin, async (req, res, next) => {
  try {
    const db = await mongodb.getDbSafe();
    const integration = await db.collection('integration_configs').findOne({
      _id: new ObjectId(req.params.id),
      ...buildOrgScopeQuery(req.orgId),
      direction: 'INBOUND',
    });
    if (!integration) {
      return res.status(404).json({ success: false, error: 'Inbound integration not found' });
    }
    await auditIntegration.credentialsRevealed(req, req.params.id, integration.name);
    const revealed = { ...integration, id: integration._id.toString(), _id: integration._id.toString() };
    return res.json(revealed);
  } catch (error) {
    return next(error);
  }
});

router.put('/:id([0-9a-fA-F]{24})', async (req, res, next) => {
  try {
    const { id } = req.params;
    let beforeIntegration = null;

    // The edit form sends back the masks it was given; keep the stored values.
    if (ObjectId.isValid(id)) {
      const storedDb = await mongodb.getDbSafe();
      beforeIntegration = await storedDb
        .collection('integration_configs')
        .findOne({ _id: new ObjectId(id), ...buildOrgScopeQuery(req.orgId), direction: 'INBOUND' });
      req.body = restoreMaskedSecrets(req.body || {}, beforeIntegration || {});
      if (containsSecretMask(req.body)) {
        return res.status(400).json({
          success: false,
          error: 'A hidden value could not be matched to the stored one. Enter the full value again (for example the whole URL).',
        });
      }
    }

    const validationError = validateInboundPayload(req.body);
    if (validationError) {
      return res.status(400).json({
        success: false,
        error: validationError,
      });
    }

    // An integration never changes organization or kind through an edit.
    const updateData = withoutIdentityFields(req.body);
    if (Object.prototype.hasOwnProperty.call(updateData, 'rateLimits')) {
      updateData.rateLimits = normalizeRateLimit(updateData.rateLimits);
    }
    if (
      Object.prototype.hasOwnProperty.call(updateData, 'requestPolicy') ||
      Object.prototype.hasOwnProperty.call(updateData, 'rateLimits')
    ) {
      updateData.requestPolicy = normalizeRequestPolicy(updateData.requestPolicy, updateData.rateLimits);
    }
    if (Object.prototype.hasOwnProperty.call(updateData, 'timeout')) {
      updateData.timeoutMs = updateData.timeout;
    }
    if (
      Object.prototype.hasOwnProperty.call(updateData, 'timeoutMs') &&
      !Object.prototype.hasOwnProperty.call(updateData, 'timeout')
    ) {
      updateData.timeout = updateData.timeoutMs;
    }
    if (Object.prototype.hasOwnProperty.call(updateData, 'maxInboundFileSizeMb')) {
      updateData.maxInboundFileSizeMb = normalizeInboundFileSizeMb(updateData.maxInboundFileSizeMb);
    }
    if (Object.prototype.hasOwnProperty.call(updateData, 'lookups')) {
      updateData.lookups = Array.isArray(updateData.lookups) ? updateData.lookups : null;
    }
    updateData.updatedAt = new Date();

    assertMayEditStages(req, beforeIntegration);
    const stageFields = await stageFieldsForUpdate(req.orgId, { ...(beforeIntegration || {}), direction: 'INBOUND' }, updateData);
    if (stageFields) Object.assign(updateData, stageFields);

    const db = await mongodb.getDbSafe();
    const duplicate = await db.collection('integration_configs').findOne({
      ...buildOrgScopeQuery(req.orgId),
      direction: 'INBOUND',
      type: updateData.type,
      _id: { $ne: new ObjectId(id) },
    });

    if (duplicate) {
      return res.status(409).json({
        success: false,
        error: `Inbound integration with type '${updateData.type}' already exists for this tenant`,
      });
    }

    const inboundSelector = { _id: new ObjectId(id), ...buildOrgScopeQuery(req.orgId), direction: 'INBOUND' };
    const rawBeforeUpdate = await db.collection('integration_configs').findOne(inboundSelector);
    const result = await db.collection('integration_configs').updateOne(inboundSelector, { $set: updateData });

    if (result.matchedCount === 0) {
      return res.status(404).json({
        success: false,
        error: 'Inbound integration not found',
      });
    }
    await captureRevision({ integrationId: id, source: 'UPDATED', previous: rawBeforeUpdate });
    // Pause, resume or cancel scheduled stage work to match the change.
    await applyStageLifecycle({ orgId: req.orgId, integrationId: id, before: rawBeforeUpdate, after: { ...rawBeforeUpdate, ...updateData } });

    log('info', 'Inbound integration updated', {
      id,
      orgId: req.orgId,
    });
    await auditIntegration.updated(req, id, { before: beforeIntegration, after: { ...beforeIntegration, ...updateData } });

    res.json({
      success: true,
      message: 'Inbound integration updated successfully',
    });
  } catch (error) {
    // Validation and permission errors (stages) answer as everywhere else.
    if (error.statusCode) return next(error);
    log('error', 'Failed to update inbound integration', { error: error.message, id: req.params.id });
    res.status(500).json({
      success: false,
      error: 'Failed to update inbound integration',
    });
  }
});

// DELETE /api/v1/inbound-integrations/:id - Delete inbound integration
router.delete('/:id([0-9a-fA-F]{24})', async (req, res) => {
  try {
    const { id } = req.params;

    const db = await mongodb.getDbSafe();
    const scopeQuery = {
      _id: new ObjectId(id),
      ...buildOrgScopeQuery(req.orgId),
      direction: 'INBOUND',
    };
    const beforeIntegration = await db.collection('integration_configs').findOne(scopeQuery);
    const result = await db.collection('integration_configs').deleteOne(scopeQuery);

    if (result.deletedCount === 0) {
      return res.status(404).json({
        success: false,
        error: 'Inbound integration not found',
      });
    }

    await applyStageLifecycle({ orgId: req.orgId, integrationId: id, before: beforeIntegration, after: null });
    log('info', 'Inbound integration deleted', {
      id,
      orgId: req.orgId,
    });
    await auditIntegration.deleted(req, id, beforeIntegration);

    res.json({
      success: true,
      message: 'Inbound integration deleted successfully',
    });
  } catch (error) {
    log('error', 'Failed to delete inbound integration', { error: error.message, id: req.params.id });
    res.status(500).json({
      success: false,
      error: 'Failed to delete inbound integration',
    });
  }
});

// POST /api/v1/inbound-integrations/:id/test - Test inbound integration
router.post('/:id([0-9a-fA-F]{24})/test', async (req, res) => {
  if (runtimeConfig.sending?.paused) return sendingPausedResponse(res);
  try {
    const { id } = req.params;
    const testPayload = req.body || { test: true, timestamp: new Date().toISOString() };

    const db = await mongodb.getDbSafe();
    const integration = await db.collection('integration_configs').findOne({
      _id: new ObjectId(id),
      ...buildOrgScopeQuery(req.orgId),
      direction: 'INBOUND',
    });

    if (!integration) {
      return res.status(404).json({
        success: false,
        error: 'Inbound integration not found',
      });
    }

    // Check if this is a COMMUNICATION integration
    const isCommunication = integration.actions && integration.actions.length > 0;

    // Build request transformation
    let transformedPayload = testPayload;
    const hasTransformScript =
      integration.requestTransformation?.script && integration.requestTransformation.script.trim().length > 0;

    if (hasTransformScript) {
      try {
        const result = await applyTransform(
          {
            transformation: integration.requestTransformation,
            transformationMode: 'SCRIPT',
            lookups: integration.lookups || null,
          },
          testPayload,
          {
            eventType: integration.type,
            orgId: integration.orgId || req.orgId,
          }
        );
        // Only use transformed result if it's not undefined/null
        if (result !== undefined && result !== null) {
          transformedPayload = result;
        }
      } catch (error) {
        return res.status(400).json({
          success: false,
          error: 'Request transformation failed',
          details: error.message,
        });
      }
    }

    // Handle COMMUNICATION integrations differently
    if (isCommunication) {
      const startTime = Date.now();
      try {
        const action = integration.actions[0]; // Get first action
        const { channel, provider } = action.communicationConfig;

        // Build provider config based on provider type
        let providerConfig;
        let effectiveProvider = provider;
        let effectivePayload = transformedPayload;

        if (isSenderRoutingEnabled(action.communicationConfig)) {
          const senderRoute = await resolveSenderRoute({
            orgId: integration.orgId || req.orgId,
            communicationConfig: action.communicationConfig,
            payload: transformedPayload,
          });
          effectiveProvider = senderRoute.provider;
          providerConfig = senderRoute.adapterConfig;
          effectivePayload = senderRoute.payload;
        } else {
          // Normalize: extract the provider-specific sub-config so adapters receive only what they need.
          // Matches the same normalization logic used in delivery-engine.js.
          // Examples: SMTP → .smtp, META → .meta, FCM → .fcm, MSG91 → .msg91
          const { channel: _ch, provider: _pr, ...rest } = action.communicationConfig;
          const providerKey = provider.split('_')[0].toLowerCase(); // MSG91→msg91, GMAIL_OAUTH→gmail
          providerConfig = rest[providerKey] || rest;
        }

        log('debug', 'Test endpoint - sending email', {
          id,
          channel,
          provider: effectiveProvider,
          transformedPayload: effectivePayload,
          hasTo: !!effectivePayload?.to,
          payloadKeys: Object.keys(effectivePayload || {}),
        });

        // Send via adapter registry
        const result = await adapterRegistry.send(channel, effectiveProvider, effectivePayload, providerConfig);

        const responseTime = Date.now() - startTime;

        return res.json({
          success: true,
          status: 200,
          responseTime: `${responseTime}ms`,
          response: result,
          message: `Test ${channel} sent successfully via ${effectiveProvider}`,
          messageId: result.messageId,
          declaration: declare({
            kind: 'live',
            target: revisionOf(integration),
            stepsRun: [...(hasTransformScript ? ['request transformation'] : []), 'send'],
            omitted: ['stages', 'other destinations'],
            networkEffects: 'live_partner',
            destinations: { tested: 1, total: destinationCount(integration) },
          }),
        });
      } catch (error) {
        const responseTime = Date.now() - startTime;
        return res.status(500).json({
          success: false,
          error: 'Communication send failed',
          details: error.message,
          responseTime: `${responseTime}ms`,
        });
      }
    }

    // Handle HTTP integrations (existing logic)
    // Build auth headers
    let authHeaders = {};
    try {
      authHeaders = await buildAuthHeaders(integration, integration.httpMethod || 'POST', integration.targetUrl, { freshToken: true });
    } catch (error) {
      return res.status(400).json({
        success: false,
        error: 'Authentication failed',
        details: error.message,
      });
    }

    // Call external API
    const startTime = Date.now();
    try {
      const response = await requestAxiosForOrg({
        method: integration.httpMethod || 'POST',
        url: integration.targetUrl,
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        data: transformedPayload,
        timeout: integration.timeout || 10000,
        validateStatus: null,
      }, integration.orgId || req.orgId);

      const responseTime = Date.now() - startTime;

      // Apply response transformation if configured
      let transformedResponse = response.data;
      if (integration.responseTransformation?.script) {
        try {
          transformedResponse = await applyResponseTransform(
            { responseTransformation: integration.responseTransformation },
            { data: response.data, status: response.status, headers: response.headers },
            { orgId: integration.orgId || req.orgId }
          );
        } catch (error) {
          return res.status(400).json({
            success: false,
            error: 'Response transformation failed',
            details: error.message,
          });
        }
      }

      res.json({
        success: response.status < 400,
        status: response.status,
        responseTime: `${responseTime}ms`,
        response: transformedResponse,
        message: 'Test request sent successfully (with transformations applied)',
        declaration: declare({
          kind: 'live',
          target: revisionOf(integration),
          stepsRun: [...(hasTransformScript ? ['request transformation'] : []), 'send', ...(integration.responseTransformation?.script ? ['response transformation'] : [])],
          omitted: ['stages'],
          networkEffects: 'live_partner',
        }),
      });
    } catch (error) {
      const responseTime = Date.now() - startTime;
      res.status(500).json({
        success: false,
        error: 'Test request failed',
        details: error.message,
        responseTime: `${responseTime}ms`,
      });
    }
  } catch (error) {
    log('error', 'Failed to test inbound integration', { error: error.message, id: req.params.id });
    res.status(500).json({
      success: false,
      error: 'Failed to test inbound integration',
    });
  }
});

// POST /api/v1/inbound-integrations/:id/refresh-token - Manually refresh cached OAuth/Custom token
router.post('/:id([0-9a-fA-F]{24})/refresh-token', async (req, res) => {
  try {
    const { id } = req.params;
    const { clearCachedToken } = require('../processor/auth-helper');

    const db = await mongodb.getDbSafe();
    const integration = await db.collection('integration_configs').findOne({
      _id: new ObjectId(id),
      ...buildOrgScopeQuery(req.orgId),
    });

    if (!integration) {
      return res.status(404).json({
        success: false,
        error: 'Integration not found',
      });
    }

    // Check if integration uses OAuth2 or Custom auth
    if (integration.outgoingAuthType !== 'OAUTH2' && integration.outgoingAuthType !== 'CUSTOM') {
      return res.status(400).json({
        success: false,
        error: 'Token refresh only supported for OAUTH2 and CUSTOM auth types',
        authType: integration.outgoingAuthType,
      });
    }

    // Clear the cached token
    await clearCachedToken(new ObjectId(id));

    log('info', 'Manually refreshed integration token', {
      integrationId: id,
      authType: integration.outgoingAuthType,
      requestedBy: req.user?.email,
    });

    res.json({
      success: true,
      message: 'Token cache cleared. Next API call will fetch a fresh token.',
      authType: integration.outgoingAuthType,
    });
  } catch (error) {
    log('error', 'Failed to refresh token', {
      integrationId: req.params.id,
      error: error.message,
      stack: error.stack,
    });
    res.status(500).json({
      success: false,
      error: 'Failed to refresh token',
      details: error.message,
    });
  }
});

/**
 * Generic inbound integration endpoint (Runtime Proxy)
 * POST/GET /api/v1/integrations/:type?orgId=<rid>
 */
const handleInboundRuntime = async (req, res) => {
  if (runtimeConfig.sending?.paused) return sendingPausedResponse(res);
  const { type } = req.params;
  const { orgId, ...queryParams } = req.query;
  let requestBody = req.body || {};
  const correlationId = req.id; // From request-id middleware
  // See parseInboundRuntimeRequest: never let ?orgId= override the caller's org.
  const resolvedOrgId = Number(req.user ? req.orgId : orgId);
  const minimalLoggingEnabled = isInboundMinimalLoggingEnabled();
  let executionLogger = createNoopExecutionLogger();
  let persistIntegrationLogFn = async () => {};
  let inboundRuntimeReplayPayload = null;
  let inboundRuntimeReplayMetadata = null;

  log('info', 'Inbound integration request received', {
    type,
    orgId,
    correlationId,
  });

  try {
    if (!Number.isFinite(resolvedOrgId) || resolvedOrgId <= 0) {
      return res.status(400).json({
        error: 'INVALID_TENANT',
        message: 'Missing or invalid orgId',
      });
    }

    // 1. Find integration config — reuse the doc pre-fetched by parseInboundRuntimeRequest
    // (multipart middleware) when available, otherwise fetch it now (non-multipart path).
    const db = await mongodb.getDbSafe();
    let config =
      req.resolvedInboundConfig !== undefined
        ? req.resolvedInboundConfig
        : await db
            .collection('integration_configs')
            .findOne(
              Object.assign({ type: type, direction: 'INBOUND', isActive: true }, buildOrgScopeQuery(resolvedOrgId))
            );

    // 1b. Fallback org — if no integration configured for this org, use the common sender org.
    // The requesting orgId is preserved for all logging so callers see their own activity.
    let usingFallbackOrg = false;
    if (!config) {
      const fallbackOrgId = Number(process.env.INBOUND_FALLBACK_ORG_ID);
      if (Number.isFinite(fallbackOrgId) && fallbackOrgId > 0 && fallbackOrgId !== resolvedOrgId) {
        const fallbackConfig = await db
          .collection('integration_configs')
          .findOne({ type, direction: 'INBOUND', isActive: true, orgId: fallbackOrgId });
        if (fallbackConfig) {
          config = fallbackConfig;
          usingFallbackOrg = true;
          log('info', 'No integration for requested org — using fallback org config', {
            type,
            requestedOrgId: resolvedOrgId,
            fallbackOrgId,
            configId: fallbackConfig._id?.toString(),
            correlationId,
          });
        }
      }
    }

    if (!config) {
      log('warn', 'Integration not found (no fallback available)', {
        type,
        orgId,
        correlationId,
      });

      return res.status(404).json({
        error: 'INTEGRATION_NOT_FOUND',
        message: `No active integration found for type '${type}' and orgId ${orgId}`,
      });
    }

    log('debug', 'Integration config found', {
      configId: config._id.toString(),
      name: config.name,
      targetUrl: config.targetUrl,
    });

    const configuredMethod = resolveHttpMethod(config);
    const inboundMethod = String(req.method || '').toUpperCase();
    if (inboundMethod !== configuredMethod) {
      res.set('Allow', configuredMethod);
      return res.status(405).json({
        error: 'METHOD_NOT_ALLOWED',
        message: `Integration '${type}' only accepts ${configuredMethod}`,
        expectedMethod: configuredMethod,
      });
    }

    const expectedContentType = resolveContentType(config);
    const expectsMultipart = isMultipartContentType(expectedContentType);
    const isMultipartRequest = req.is('multipart/form-data');
    const maxInboundFileSizeBytes = resolveInboundMaxFileSizeBytes(config);
    const maxInboundFileSizeMb = resolveInboundMaxFileSizeMb(config);

    if (expectsMultipart && !isMultipartRequest && INBOUND_BODY_METHODS.has(inboundMethod)) {
      return res.status(415).json({
        error: 'UNSUPPORTED_MEDIA_TYPE',
        message: `Integration '${type}' expects multipart/form-data`,
      });
    }

    if (!expectsMultipart && isMultipartRequest) {
      return res.status(415).json({
        error: 'UNSUPPORTED_MEDIA_TYPE',
        message: `Integration '${type}' expects ${expectedContentType}`,
      });
    }

    if (expectsMultipart && INBOUND_BODY_METHODS.has(inboundMethod)) {
      if (!req.inboundFile) {
        return res.status(400).json({
          error: 'FILE_REQUIRED',
          message: 'Multipart integration requires a file field named "file"',
        });
      }
      if (!isPdfUpload(req.inboundFile)) {
        return res.status(400).json({
          error: 'INVALID_FILE_TYPE',
          message: 'Only PDF files are supported for this integration',
        });
      }
      if (req.inboundFile.sizeBytes > maxInboundFileSizeBytes) {
        return res.status(413).json({
          error: 'FILE_TOO_LARGE',
          message: `File exceeds maximum size of ${maxInboundFileSizeMb}MB`,
        });
      }

      requestBody = {
        ...(requestBody && typeof requestBody === 'object' ? requestBody : {}),
        file: {
          fieldName: req.inboundFile.fieldName,
          originalName: req.inboundFile.originalName,
          mimeType: req.inboundFile.mimeType,
          sizeBytes: req.inboundFile.sizeBytes,
        },
      };
    }

    const hasCommunicationAction =
      config.actions && Array.isArray(config.actions) && config.actions.some((a) => a.kind === 'COMMUNICATION');
    const executionLoggingEnabled = !minimalLoggingEnabled || hasCommunicationAction;

    const _inboundCallerHeaders = maskSensitiveData(req.headers);
    const _clientIp = resolveClientIp(req);
    const _executionSpans = [];

    if (executionLoggingEnabled) {
      executionLogger = createExecutionLogger({
        traceId: correlationId,
        direction: 'INBOUND',
        triggerType: 'MANUAL',
        integrationConfigId: config._id,
        integrationName: usingFallbackOrg ? `${config.name} [fallback]` : config.name,
        orgId: resolvedOrgId,
        messageId: correlationId || null,
        request: {
          url: req.originalUrl,
          method: req.method,
          headers: req.headers || {},
          body: requestBody || {},
        },
      });

      persistIntegrationLogFn = async (cfg, status, details) =>
        logIntegration(cfg, status, {
          ...details,
          // Callers pass body/query/headers only; without the real URL the log fell
          // back to /api/v1/integrations/... even for calls to /public/integrations.
          request: { url: req.originalUrl, method: req.method, ...(details?.request || {}) },
          inboundRequestHeaders: _inboundCallerHeaders,
          clientIp: _clientIp,
          executionTrace: _executionSpans.length > 0 ? _executionSpans : null,
        });

      await executionLogger.start().catch((err) => {
        log('warn', 'Failed to start execution logger', { error: err.message, correlationId });
      });
    } else {
      log('debug', 'Inbound minimal logging enabled', {
        correlationId,
        type,
        orgId: resolvedOrgId,
        integrationId: config._id?.toString(),
      });
    }

    // 2. Validate inbound authentication (if configured). The gateway's own calls
    // (alert channels forwarding through this integration) are already trusted.
    const internalCall = isInternalCall(req.headers);
    if (!internalCall && config.inboundAuthType && config.inboundAuthType !== 'NONE') {
      const _authStart = Date.now();
      const rawBody =
        typeof req.rawBody === 'string'
          ? req.rawBody
          : typeof req.body === 'string'
            ? req.body
            : JSON.stringify(req.body || {});
      const isAuthorized = validateInboundAuth({ ...config, __rawBody: rawBody }, req.headers);
      if (!isAuthorized) {
        _executionSpans.push({
          name: 'inbound_auth',
          kind: 'AUTH',
          startedAt: _authStart,
          duration: Date.now() - _authStart,
          status: 'error',
          authType: config.inboundAuthType,
          error: 'Authentication failed',
        });
        await executionLogger
          .addStep('inbound_auth', {
            status: 'failed',
            durationMs: 0,
            error: { message: 'Authentication failed' },
          })
          .catch(() => {});

        await persistIntegrationLogFn(config, 'FAILED', {
          request: { body: requestBody, query: queryParams, headers: maskSensitiveData(req.headers) },
          response: { status: 401 },
          error: {
            error: 'AUTHENTICATION_FAILED',
            message: 'Invalid or missing authentication credentials',
          },
          correlationId,
        });

        const authError = new Error('Authentication failed');
        authError.code = 'AUTHENTICATION_FAILED';
        await executionLogger
          .fail(authError, {
            createDLQ: false,
            statusCode: 401,
          })
          .catch(() => {});

        log('warn', 'Inbound authentication failed', {
          type,
          orgId,
          authType: config.inboundAuthType,
          correlationId,
        });

        return res.status(401).json({
          error: 'AUTHENTICATION_FAILED',
          message: 'Invalid or missing authentication credentials for this integration',
        });
      }

      _executionSpans.push({
        name: 'inbound_auth',
        kind: 'AUTH',
        startedAt: _authStart,
        duration: Date.now() - _authStart,
        status: 'ok',
        authType: config.inboundAuthType,
      });
      await executionLogger
        .addStep('inbound_auth', {
          status: 'success',
          durationMs: 0,
          metadata: { authType: config.inboundAuthType },
        })
        .catch(() => {});

      log('debug', 'Inbound authentication successful', {
        correlationId,
        authType: config.inboundAuthType,
      });
    }

    const galleryRequiredFields = config.galleryExampleConfig?.requiredFields;
    if (config.galleryExampleId === 'inbound-webhook-forward' && Array.isArray(galleryRequiredFields)) {
      const missingFields = galleryRequiredFields.filter((field) => {
        const value = getByPath(requestBody, String(field));
        return value === undefined || value === null || value === '';
      });
      if (missingFields.length) {
        const message = `Missing required field${missingFields.length === 1 ? '' : 's'}: ${missingFields.join(', ')}`;
        await executionLogger.addStep('request_validation', {
          status: 'failed',
          durationMs: 0,
          error: { message },
        }).catch(() => {});
        await persistIntegrationLogFn(config, 'FAILED', {
          request: { body: requestBody, query: queryParams, headers: maskSensitiveData(req.headers) },
          response: { status: 400 },
          error: { error: 'REQUIRED_FIELDS_MISSING', message },
          correlationId,
        });
        const validationError = new Error(message);
        validationError.code = 'REQUIRED_FIELDS_MISSING';
        await executionLogger.fail(validationError, { createDLQ: false, statusCode: 400 }).catch(() => {});
        return res.status(400).json({ error: 'REQUIRED_FIELDS_MISSING', message, fields: missingFields });
      }
      await executionLogger.addStep('request_validation', {
        status: 'success',
        durationMs: 0,
        metadata: { requiredFieldCount: galleryRequiredFields.length },
      }).catch(() => {});
    }

    // 2.5 Evaluate request policy before any provider work
    const requestPolicyStart = Date.now();
    try {
      const policyDecision = internalCall
        ? { allowed: true, headers: null, metadata: { internalCall: true } }
        : await evaluateInboundRequestPolicy(req, config);
      if (policyDecision.headers) {
        res.set(policyDecision.headers);
      }

      _executionSpans.push({
        name: 'request_policy',
        kind: 'POLICY',
        startedAt: requestPolicyStart,
        duration: Date.now() - requestPolicyStart,
        status: policyDecision.allowed ? 'ok' : 'error',
        ...(policyDecision.allowed ? {} : { error: policyDecision.message, code: policyDecision.code }),
      });
      await executionLogger
        .addStep('request_policy', {
          status: policyDecision.allowed ? 'success' : 'failed',
          durationMs: Date.now() - requestPolicyStart,
          metadata: policyDecision.metadata,
          error: policyDecision.allowed ? undefined : { message: policyDecision.message },
        })
        .catch(() => {});

      if (!policyDecision.allowed) {
        log('warn', 'Inbound request blocked by request policy', {
          type,
          orgId: resolvedOrgId,
          integrationId: config._id?.toString(),
          integrationName: config.name,
          correlationId,
          code: policyDecision.code,
          statusCode: policyDecision.statusCode,
          metadata: policyDecision.metadata,
        });

        await persistIntegrationLogFn(config, 'FAILED', {
          request: { body: requestBody, query: queryParams, headers: maskSensitiveData(req.headers) },
          response: { status: policyDecision.statusCode },
          error: {
            error: policyDecision.code,
            message: policyDecision.message,
            ...policyDecision.metadata,
          },
          correlationId,
        });

        const policyError = new Error(policyDecision.message);
        policyError.code = policyDecision.code;
        await executionLogger
          .fail(policyError, {
            createDLQ: false,
            statusCode: policyDecision.statusCode,
          })
          .catch(() => {});

        return res.status(policyDecision.statusCode).json({
          error: policyDecision.code,
          message: policyDecision.message,
          ...(policyDecision.metadata?.retryAfter ? { retryAfter: policyDecision.metadata.retryAfter } : {}),
          ...(policyDecision.metadata?.resetAt ? { resetAt: policyDecision.metadata.resetAt } : {}),
        });
      }
    } catch (error) {
      log('warn', 'Request policy evaluation failed', { error: error.message, correlationId });
    }

    // A repeat of a request the caller identified (idempotency header or configured payload id) is not sent twice.
    // Reads are always answered by the partner.
    if (req.method !== 'GET') {
      const dedupeClaim = await claimInboundRequest(db, {
        orgId: resolvedOrgId,
        integrationId: config._id?.toString?.() || config._id,
        headers: req.headers,
        body: requestBody,
        payloadIdPath: config.inboundDedupe?.payloadIdPath || config.idempotency?.payloadIdPath || config.payloadIdPath,
        windowMs: config.inboundDedupe?.windowMs,
      });
      if (!dedupeClaim.claimed) {
        if (dedupeClaim.completed) return res.status(200).json({ success: true, deduplicated: true, traceId: correlationId });
        return res.status(409).set('Retry-After', '5').json({
          error: 'REQUEST_IN_PROGRESS',
          message: 'The first request with this id is still being processed',
          traceId: correlationId,
        });
      }
      // 'finish' covers every exit below. If the caller disconnects first, the result is unknown and the claim simply expires.
      res.once('finish', () => {
        settleInboundClaim(db, dedupeClaim.key, res.statusCode < 400).catch((error) =>
          log('warn', 'Could not settle the inbound request claim', { error: error.message, correlationId })
        );
      });
    }

    // 2.75 Check if this integration has COMMUNICATION actions (async delivery)
    if (hasCommunicationAction) {
      log('info', 'INBOUND COMMUNICATION integration - creating async job', {
        type,
        orgId,
        correlationId,
      });

      // Transform request payload
      const basePayload = req.method === 'GET' ? queryParams : requestBody;
      let transformedRequest = basePayload;
      const transformStart = Date.now();

      try {
        if (config.requestTransformation?.script) {
          const requestContext = {
            body: requestBody,
            query: queryParams,
            headers: req.headers,
            file: req.inboundFile
              ? {
                  fieldName: req.inboundFile.fieldName,
                  originalName: req.inboundFile.originalName,
                  mimeType: req.inboundFile.mimeType,
                  sizeBytes: req.inboundFile.sizeBytes,
                  base64: req.inboundFile.base64,
                }
              : null,
          };

          transformedRequest = await applyTransform(
            {
              transformation: config.requestTransformation,
              transformationMode: 'SCRIPT',
              lookups: config.lookups || null,
            },
            basePayload,
            {
              eventType: type,
              orgId: resolvedOrgId,
              ...requestContext,
            }
          );

          await executionLogger
            .addStep('request_transformation', {
              status: 'success',
              durationMs: Date.now() - transformStart,
            })
            .catch(() => {});
        }
      } catch (error) {
        log('error', 'Request transformation failed', {
          correlationId,
          error: error.message,
        });

        await executionLogger
          .addStep('request_transformation', {
            status: 'failed',
            durationMs: Date.now() - transformStart,
            error: { message: error.message },
          })
          .catch(() => {});

        const transformError = new Error(`Request transformation failed: ${error.message}`);
        transformError.code = 'TRANSFORMATION_ERROR';
        await executionLogger
          .fail(transformError, {
            createDLQ: false,
            statusCode: 500,
          })
          .catch(() => {});

        return res.status(500).json({
          error: 'TRANSFORMATION_ERROR',
          message: `Request transformation failed: ${error.message}`,
        });
      }

      // Create pending delivery job for worker
      try {
        const db = await mongodb.getDbSafe();
        const pendingDelivery = {
          integrationConfigId: config._id,
          // integrationOrgId is the org the config belongs to (may differ from requesting orgId when fallback is used)
          integrationOrgId: config.orgId ?? resolvedOrgId,
          orgId: resolvedOrgId,
          eventType: type,
          direction: 'COMMUNICATION', // Use COMMUNICATION direction for filtering
          triggerType: 'MANUAL',
          payload: transformedRequest,
          originalPayload: basePayload,
          traceId: correlationId,
          createdAt: new Date(),
          status: 'PENDING',
          retryCount: 0,
          maxRetries: config.retryCount ?? 3,
        };

        // Before the job exists: the worker may finish it at once and must have the last word on the status.
        await executionLogger.updateStatus('queued').catch(() => {});
        const result = await db.collection('pending_deliveries').insertOne(pendingDelivery);

        await executionLogger
          .addStep('job_creation', {
            status: 'success',
            durationMs: 0,
            metadata: {
              jobId: result.insertedId.toString(),
              traceId: correlationId,
            },
          })
          .catch(() => {});

        log('info', 'INBOUND COMMUNICATION job created', {
          jobId: result.insertedId.toString(),
          traceId: correlationId,
          type,
          orgId,
        });

        return res.status(202).json({
          success: true,
          status: 'queued',
          traceId: correlationId,
          jobId: result.insertedId.toString(),
          message: 'Communication job created successfully. Check execution logs for status.',
        });
      } catch (error) {
        log('error', 'Failed to create COMMUNICATION job', {
          correlationId,
          error: error.message,
        });

        const jobError = new Error(`Failed to create job: ${error.message}`);
        jobError.code = 'JOB_CREATION_ERROR';
        await executionLogger
          .fail(jobError, {
            createDLQ: false,
            statusCode: 500,
          })
          .catch(() => {});

        return res.status(500).json({
          error: 'JOB_CREATION_ERROR',
          message: `Failed to create communication job: ${error.message}`,
        });
      }
    }

    // 3. Transform request (client app → External API) - for HTTP integrations only
    // SCRIPT transforms: body is payload for POST/PUT/PATCH, query is payload for GET
    const requestContext = {
      body: requestBody,
      query: queryParams,
      headers: req.headers,
      file: req.inboundFile
        ? {
            fieldName: req.inboundFile.fieldName,
            originalName: req.inboundFile.originalName,
            mimeType: req.inboundFile.mimeType,
            sizeBytes: req.inboundFile.sizeBytes,
            base64: req.inboundFile.base64,
          }
        : null,
    };
    const resolvedTargetUrl = resolveTargetUrlTemplate(config.targetUrl, {
      ...requestContext,
      orgId: resolvedOrgId,
      type,
    });
    inboundRuntimeReplayPayload = buildInboundRuntimeReplayPayload({
      requestBody,
      queryParams,
      requestHeaders: req.headers,
      inboundFile: req.inboundFile,
    });
    inboundRuntimeReplayMetadata = buildInboundRuntimeReplayMetadata({
      type,
      requestUrl: req.originalUrl,
      requestMethod: req.method,
      streamResponse: config.streamResponse,
    });

    if (!resolvedTargetUrl || typeof resolvedTargetUrl !== 'string') {
      return res.status(500).json({
        error: 'INVALID_TARGET_URL',
        message: 'Resolved target URL is invalid',
      });
    }

    // Declared before transform/auth error paths so logging can safely reference them.
    let authHeaders;
    let outboundHeaders;
    const configuredHttpMethod = resolveHttpMethod(config);
    const resolvedTimeoutMs = resolveTimeoutMs(config);
    const resolvedContentType = resolveContentType(config);
    const usesTokenAuth = TOKEN_AUTH_TYPES.has(String(config.outgoingAuthType || '').toUpperCase());

    const basePayload = req.method === 'GET' ? queryParams : requestBody;
    let transformedRequest = basePayload;
    const transformStart = Date.now();
    const _reqTransformScriptSpans = [];
    try {
      if (config.requestTransformation?.script) {
        transformedRequest = await applyTransform(
          {
            transformation: config.requestTransformation,
            transformationMode: 'SCRIPT',
            lookups: config.lookups || null,
          },
          basePayload,
          {
            eventType: type,
            orgId: resolvedOrgId,
            ...requestContext,
          },
          _reqTransformScriptSpans
        );

        log('debug', 'Request transformation successful', {
          correlationId,
          hasTransformation: true,
          mode: 'SCRIPT',
        });

        _executionSpans.push({
          name: 'request_transform',
          kind: 'TRANSFORM',
          startedAt: transformStart,
          duration: Date.now() - transformStart,
          status: 'ok',
          children: _reqTransformScriptSpans,
        });
        await executionLogger
          .addStep('request_transformation', {
            status: 'success',
            durationMs: Date.now() - transformStart,
          })
          .catch(() => {});
      }
    } catch (error) {
      log('error', 'Request transformation failed', {
        correlationId,
        error: error.message,
      });

      _executionSpans.push({
        name: 'request_transform',
        kind: 'TRANSFORM',
        startedAt: transformStart,
        duration: Date.now() - transformStart,
        status: 'error',
        error: error.message,
        children: _reqTransformScriptSpans,
      });
      await executionLogger
        .addStep('request_transformation', {
          status: 'failed',
          durationMs: Date.now() - transformStart,
          error: { message: error.message },
        })
        .catch(() => {});

      await persistIntegrationLogFn(config, 'FAILED', {
        request: {
          body: requestBody,
          query: queryParams,
          headers: maskSensitiveData(outboundHeaders || req.headers),
          transformed: transformedRequest,
        },
        response: { status: 500 },
        error: {
          error: 'TRANSFORMATION_ERROR',
          message: error.message,
        },
        correlationId,
      });

      const transformError = new Error(`Request transformation failed: ${error.message}`);
      transformError.code = 'TRANSFORMATION_ERROR';
      await executionLogger
        .fail(transformError, {
          createDLQ: true,
          payload: inboundRuntimeReplayPayload,
          metadata: inboundRuntimeReplayMetadata,
          statusCode: 500,
        })
        .catch(() => {});

      return res.status(500).json({
        error: 'TRANSFORMATION_ERROR',
        message: `Request transformation failed: ${error.message}`,
        details: {
          script: 'requestTransformation',
          error: error.message,
        },
      });
    }

    // 4. Build auth headers for external API
    const _authBuildStart = Date.now();
    try {
      authHeaders = await buildAuthHeaders(config, configuredHttpMethod, resolvedTargetUrl);
      outboundHeaders = { ...authHeaders, ...resolveCustomHeaders(config.customHeaders, req.headers) };
      if (configuredHttpMethod !== 'GET' && resolvedContentType) {
        outboundHeaders['Content-Type'] = resolvedContentType;
      }

      log('debug', 'Auth headers built', {
        correlationId,
        authType: config.outgoingAuthType,
      });

      _executionSpans.push({
        name: usesTokenAuth ? 'token_request' : 'outbound_auth',
        kind: 'AUTH',
        startedAt: _authBuildStart,
        duration: Date.now() - _authBuildStart,
        status: 'ok',
        authType: config.outgoingAuthType,
      });
      await executionLogger
        .addStep(usesTokenAuth ? 'token_request' : 'outbound_auth', {
          status: 'success',
          durationMs: 0,
          metadata: { authType: config.outgoingAuthType, tokenAuth: usesTokenAuth },
        })
        .catch(() => {});
    } catch (error) {
      log('error', 'Failed to build auth headers', {
        correlationId,
        error: error.message,
      });

      _executionSpans.push({
        name: usesTokenAuth ? 'token_request' : 'outbound_auth',
        kind: 'AUTH',
        startedAt: _authBuildStart,
        duration: Date.now() - _authBuildStart,
        status: 'error',
        authType: config.outgoingAuthType,
        error: error.message,
      });
      await executionLogger
        .addStep(usesTokenAuth ? 'token_request' : 'outbound_auth', {
          status: 'failed',
          durationMs: 0,
          metadata: { authType: config.outgoingAuthType, tokenAuth: usesTokenAuth },
          error: { message: error.message },
        })
        .catch(() => {});

      await persistIntegrationLogFn(config, 'FAILED', {
        request: {
          body: requestBody,
          query: queryParams,
          headers: maskSensitiveData(outboundHeaders || req.headers),
          transformed: transformedRequest,
        },
        response: { status: 500 },
        error: {
          error: 'AUTHENTICATION_ERROR',
          message: error.message,
        },
        correlationId,
      });

      const authError = new Error(`Failed to build authentication: ${error.message}`);
      authError.code = 'AUTHENTICATION_ERROR';
      await executionLogger
        .fail(authError, {
          createDLQ: true,
          payload: inboundRuntimeReplayPayload,
          metadata: inboundRuntimeReplayMetadata,
          statusCode: 500,
        })
        .catch(() => {});

      return res.status(500).json({
        error: 'AUTHENTICATION_ERROR',
        message: `Failed to build authentication: ${error.message}`,
      });
    }

    // 5. Call external API (with retry support)
    const startTime = Date.now();
    let upstreamResponse;
    let lastError = null;
    let attemptsUsed = 0;
    const maxAttempts = Math.max(1, Number(config.retryCount ?? 1));

    // Check if streaming is enabled
    const isStreamingEnabled = config.streamResponse === true;

    // If streaming is enabled and response transformation is configured, log a warning
    if (isStreamingEnabled && config.responseTransformation && config.responseTransformation.script) {
      log('warn', 'Streaming enabled with response transformation configured - transformation will be skipped', {
        correlationId,
        configId: config._id.toString(),
      });
    }

    // === STREAMING PATH: Direct pipe to client ===
    if (isStreamingEnabled) {
      try {
        log('info', 'Starting streaming response', {
          correlationId,
          method: configuredHttpMethod,
          url: resolvedTargetUrl,
        });

        const httpStart = Date.now();

        // Make streaming request
        const streamResponse = await requestAxiosForOrg({
          method: configuredHttpMethod,
          url: resolvedTargetUrl,
          headers: outboundHeaders,
          params: configuredHttpMethod === 'GET' ? transformedRequest : undefined,
          data: configuredHttpMethod !== 'GET' ? transformedRequest : undefined,
          timeout: resolvedTimeoutMs,
          responseType: 'stream', // Enable streaming
          validateStatus: null,
        }, config.orgId || resolvedOrgId);

        const httpDuration = Date.now() - httpStart;

        await executionLogger
          .addStep('http_request', {
            status: streamResponse.status < 400 ? 'success' : 'failed',
            durationMs: httpDuration,
            metadata: {
              statusCode: streamResponse.status,
              method: configuredHttpMethod,
              url: resolvedTargetUrl,
              streaming: true,
            },
          })
          .catch(() => {});

        // Check for upstream errors
        if (streamResponse.status >= 400) {
          // For errors, we need to read the stream body for logging
          const errorBody = await readStreamBody(streamResponse.data, 5000);
          const expected = expectedRefusal(config, streamResponse.status, errorBody);

          await persistIntegrationLogFn(config, expected ? 'SUCCESS' : 'FAILED', {
            request: {
              body: requestBody,
              query: queryParams,
              headers: maskSensitiveData(outboundHeaders || req.headers),
              transformed: transformedRequest,
            },
            upstream: {
              url: resolvedTargetUrl,
              method: configuredHttpMethod,
              status: streamResponse.status,
              responseTime: httpDuration,
              response: errorBody,
            },
            error: expected ? null : {
              error: 'UPSTREAM_ERROR',
              message: 'External API returned error',
            },
            correlationId,
          });

          if (expected) {
            await executionLogger
              .success({
                response: { statusCode: streamResponse.status, body: maskSensitiveData(errorBody) },
                metadata: { responseRule: expected.reason },
              })
              .catch(() => {});
          } else {
            const upstreamError = new Error('External API returned error');
            upstreamError.code = 'UPSTREAM_ERROR';
            upstreamError.statusCode = streamResponse.status;
            await executionLogger
              .fail(upstreamError, {
                createDLQ: true,
                payload: inboundRuntimeReplayPayload,
                metadata: inboundRuntimeReplayMetadata,
                statusCode: streamResponse.status,
              })
              .catch(() => {});
          }

          return res.status(502).json({
            error: 'UPSTREAM_ERROR',
            message: 'External API returned error',
            details: {
              upstream: {
                status: streamResponse.status,
                body: errorBody,
              },
            },
          });
        }

        // Stream successful response directly to client
        res.status(streamResponse.status);
        res.set(filterStreamHeaders(streamResponse.headers));

        // Pipe the stream
        streamResponse.data.pipe(res);

        // Handle stream completion
        streamResponse.data.on('end', async () => {
          const responseTime = Date.now() - startTime;

          log('info', 'Streaming response completed', {
            correlationId,
            status: streamResponse.status,
            responseTime,
          });

          await executionLogger
            .addStep('response_streaming', {
              status: 'success',
              durationMs: responseTime,
              metadata: { streamed: true },
            })
            .catch(() => {});

          await persistIntegrationLogFn(config, 'SUCCESS', {
            request: {
              body: maskSensitiveData(requestBody),
              query: queryParams,
              headers: maskSensitiveData(outboundHeaders || req.headers),
              transformed: maskSensitiveData(transformedRequest),
            },
            upstream: {
              url: resolvedTargetUrl,
              method: configuredHttpMethod,
              status: streamResponse.status,
              responseTime,
              response: '[STREAMED - not logged]',
            },
            response: {
              status: streamResponse.status,
              body: '[STREAMED - not logged]',
            },
            correlationId,
          });

          await executionLogger
            .success({
              response: {
                statusCode: streamResponse.status,
                headers: filterStreamHeaders(streamResponse.headers),
                body: '[STREAMED]',
              },
            })
            .catch(() => {});
        });

        // Handle stream errors
        streamResponse.data.on('error', async (error) => {
          log('error', 'Streaming error', {
            correlationId,
            error: error.message,
          });

          await executionLogger
            .addStep('response_streaming', {
              status: 'failed',
              durationMs: Date.now() - startTime,
              error: { message: error.message },
            })
            .catch(() => {});

          await persistIntegrationLogFn(config, 'FAILED', {
            request: {
              body: requestBody,
              query: queryParams,
              headers: maskSensitiveData(outboundHeaders || req.headers),
              transformed: transformedRequest,
            },
            upstream: {
              url: resolvedTargetUrl,
              method: configuredHttpMethod,
              status: streamResponse.status,
              responseTime: Date.now() - startTime,
            },
            error: {
              error: 'STREAMING_ERROR',
              message: error.message,
            },
            correlationId,
          });

          const streamError = new Error(`Streaming failed: ${error.message}`);
          streamError.code = 'STREAMING_ERROR';
          await executionLogger
            .fail(streamError, {
              createDLQ: true,
              payload: inboundRuntimeReplayPayload,
              metadata: inboundRuntimeReplayMetadata,
              statusCode: 500,
            })
            .catch(() => {});

          if (!res.headersSent) {
            res.status(500).json({
              error: 'STREAMING_ERROR',
              message: `Failed to stream response: ${error.message}`,
            });
          }
        });

        // Exit early - streaming is handled asynchronously
        return;
      } catch (error) {
        log('error', 'Failed to initiate streaming', {
          correlationId,
          error: error.message,
        });

        await executionLogger
          .addStep('http_request', {
            status: 'failed',
            durationMs: Date.now() - startTime,
            error: { message: error.message, code: error.code },
          })
          .catch(() => {});

        await persistIntegrationLogFn(config, 'FAILED', {
          request: {
            body: requestBody,
            query: queryParams,
            headers: maskSensitiveData(outboundHeaders || req.headers),
            transformed: transformedRequest,
          },
          error: {
            error: 'STREAMING_SETUP_ERROR',
            message: error.message,
          },
          correlationId,
        });

        const setupError = new Error(`Failed to setup streaming: ${error.message}`);
        setupError.code = 'STREAMING_SETUP_ERROR';
        await executionLogger
          .fail(setupError, {
            createDLQ: true,
            payload: inboundRuntimeReplayPayload,
            metadata: inboundRuntimeReplayMetadata,
            statusCode: 500,
          })
          .catch(() => {});

        return res.status(500).json({
          error: 'STREAMING_SETUP_ERROR',
          message: `Failed to setup streaming: ${error.message}`,
        });
      }
    }

    // === BUFFERED PATH: Original behavior with transformations ===
    try {
      const standardMaxAttempts = maxAttempts;
      let authRefreshRetryRemaining = usesTokenAuth ? 1 : 0;
      let maxLoopAttempts = standardMaxAttempts + authRefreshRetryRemaining;

      for (let attempt = 1; attempt <= maxLoopAttempts; attempt += 1) {
        const httpStart = Date.now();
        attemptsUsed = attempt;
        try {
          log('debug', 'Calling external API', {
            correlationId,
            method: configuredHttpMethod,
            url: resolvedTargetUrl,
            timeout: resolvedTimeoutMs,
            attempt,
            maxAttempts,
          });

          upstreamResponse = await requestAxiosForOrg({
            method: configuredHttpMethod,
            url: resolvedTargetUrl,
            headers: outboundHeaders,
            params: configuredHttpMethod === 'GET' ? transformedRequest : undefined,
            data: configuredHttpMethod !== 'GET' ? transformedRequest : undefined,
            timeout: resolvedTimeoutMs,
            validateStatus: null, // Don't throw on non-2xx status
          }, config.orgId || resolvedOrgId);

          const responseTime = Date.now() - startTime;
          const httpDuration = Date.now() - httpStart;

          log('info', 'External API responded', {
            correlationId,
            status: upstreamResponse.status,
            responseTime,
            attempt,
            maxAttempts,
          });

          _executionSpans.push({
            name: 'http_request',
            kind: 'HTTP',
            startedAt: httpStart,
            duration: httpDuration,
            status: upstreamResponse.status < 400 ? 'ok' : 'error',
            method: configuredHttpMethod,
            url: resolvedTargetUrl,
            statusCode: upstreamResponse.status,
            attempt,
            requestBody: truncateForTrace(configuredHttpMethod !== 'GET' ? transformedRequest : null),
            responseBody: truncateForTrace(upstreamResponse.data),
          });
          await executionLogger
            .addStep('http_request', {
              status: upstreamResponse.status < 400 ? 'success' : 'failed',
              durationMs: httpDuration,
              metadata: {
                statusCode: upstreamResponse.status,
                method: configuredHttpMethod,
                url: resolvedTargetUrl,
                attempt,
                maxAttempts,
              },
              error: upstreamResponse.status < 400 ? null : { message: `HTTP ${upstreamResponse.status}` },
            })
            .catch(() => {});

          if (upstreamResponse.status === 401 && usesTokenAuth && authRefreshRetryRemaining > 0) {
            authRefreshRetryRemaining -= 1;
            maxLoopAttempts = standardMaxAttempts + authRefreshRetryRemaining;

            await executionLogger
              .addStep('token_refresh', {
                status: 'success',
                durationMs: 0,
                metadata: {
                  reason: 'upstream_401',
                  attempt,
                },
              })
              .catch(() => {});

            if (config._id) {
              await clearCachedToken(config).catch((err) => {
                log('warn', 'Failed to clear cached token for inbound 401 retry', {
                  correlationId,
                  configId: config._id.toString(),
                  error: err.message,
                });
              });
            }

            authHeaders = await buildAuthHeaders(config, configuredHttpMethod, resolvedTargetUrl, { freshToken: true });
            outboundHeaders = { ...authHeaders, ...resolveCustomHeaders(config.customHeaders, req.headers) };
            if (configuredHttpMethod !== 'GET' && resolvedContentType) {
              outboundHeaders['Content-Type'] = resolvedContentType;
            }

            await executionLogger
              .addStep('token_request', {
                status: 'success',
                durationMs: 0,
                metadata: { authType: config.outgoingAuthType, refreshedAfter401: true },
              })
              .catch(() => {});

            continue;
          }

          if (
            upstreamResponse.status >= 400 &&
            isRetryableStatus(upstreamResponse.status) &&
            attempt < standardMaxAttempts
          ) {
            const delayMs = computeRetryDelayMs(attempt);
            log('warn', 'Retrying inbound integration call', {
              correlationId,
              status: upstreamResponse.status,
              attempt,
              maxAttempts,
              delayMs,
            });
            await sleep(delayMs);
            continue;
          }

          break;
        } catch (error) {
          lastError = error;

          _executionSpans.push({
            name: 'http_request',
            kind: 'HTTP',
            startedAt: httpStart,
            duration: Date.now() - httpStart,
            status: 'error',
            method: configuredHttpMethod,
            url: resolvedTargetUrl,
            attempt,
            error: error.message,
            code: error.code,
          });
          await executionLogger
            .addStep('http_request', {
              status: 'failed',
              durationMs: Date.now() - httpStart,
              metadata: {
                method: configuredHttpMethod,
                url: resolvedTargetUrl,
                attempt,
                maxAttempts,
              },
              error: { message: error.message, code: error.code },
            })
            .catch(() => {});

          if (isRetryableError(error) && attempt < standardMaxAttempts) {
            const delayMs = computeRetryDelayMs(attempt);
            log('warn', 'Retrying inbound integration call after error', {
              correlationId,
              code: error.code,
              attempt,
              maxAttempts,
              delayMs,
            });
            await sleep(delayMs);
            continue;
          }

          throw error;
        }
      }

      if (!upstreamResponse && lastError) {
        throw lastError;
      }

      const responseTime = Date.now() - startTime;

      // 6. Check for upstream errors
      if (upstreamResponse.status >= 400) {
        const error = {
          error: 'UPSTREAM_ERROR',
          message: 'External API returned error',
          details: {
            upstream: {
              status: upstreamResponse.status,
              body: upstreamResponse.data,
            },
          },
        };

        const expected = expectedRefusal(config, upstreamResponse.status, upstreamResponse.data);

        await persistIntegrationLogFn(config, expected ? 'SUCCESS' : 'FAILED', {
          request: {
            body: requestBody,
            query: queryParams,
            headers: maskSensitiveData(outboundHeaders || req.headers),
            transformed: transformedRequest,
          },
          upstream: {
            url: resolvedTargetUrl,
            method: configuredHttpMethod,
            status: upstreamResponse.status,
            responseTime,
            response: maskSensitiveData(upstreamResponse.data),
          },
          attempts: attemptsUsed,
          error: expected ? null : error,
          correlationId,
        });

        const upstreamReply = { statusCode: upstreamResponse.status, body: maskSensitiveData(upstreamResponse.data) };
        if (expected) {
          await executionLogger
            .success({ response: upstreamReply, metadata: { responseRule: expected.reason } })
            .catch(() => {});
        } else {
          const upstreamError = new Error('External API returned error');
          upstreamError.code = 'UPSTREAM_ERROR';
          upstreamError.statusCode = upstreamResponse.status;
          await executionLogger
            .fail(upstreamError, {
              createDLQ: true,
              payload: inboundRuntimeReplayPayload,
              metadata: inboundRuntimeReplayMetadata,
              statusCode: upstreamResponse.status,
              response: upstreamReply,
            })
            .catch(() => {});
        }

        return res.status(502).json(error);
      }

      // 7. Transform response (External API → client app)
      // Pass full response context for transformations to access data, status, headers
      const responseContext = {
        data: upstreamResponse.data,
        status: upstreamResponse.status,
        headers: upstreamResponse.headers,
      };

      let transformedResponse = upstreamResponse.data;
      const _respTransformStart = Date.now();
      const _respTransformScriptSpans = [];
      try {
        if (hasResponseTransform(config.responseTransformation)) {
          transformedResponse = await applyResponseTransform(
            config,
            responseContext,
            {
              orgId: resolvedOrgId,
            },
            _respTransformScriptSpans
          );

          log('debug', 'Response transformation successful', {
            correlationId,
            hasTransformation: !!config.responseTransformation,
            mode: config.responseTransformation.mode,
          });

          _executionSpans.push({
            name: 'response_transform',
            kind: 'TRANSFORM',
            startedAt: _respTransformStart,
            duration: Date.now() - _respTransformStart,
            status: 'ok',
            children: _respTransformScriptSpans,
          });
          await executionLogger
            .addStep('response_transformation', {
              status: 'success',
              durationMs: 0,
            })
            .catch(() => {});
        }
      } catch (error) {
        _executionSpans.push({
          name: 'response_transform',
          kind: 'TRANSFORM',
          startedAt: _respTransformStart,
          duration: Date.now() - _respTransformStart,
          status: 'error',
          error: error.message,
          children: _respTransformScriptSpans,
        });
        log('error', 'Response transformation failed', {
          correlationId,
          error: error.message,
        });

        await executionLogger
          .addStep('response_transformation', {
            status: 'failed',
            durationMs: 0,
            error: { message: error.message },
          })
          .catch(() => {});

        // Log failure
        await persistIntegrationLogFn(config, 'FAILED', {
          request: {
            body: requestBody,
            query: queryParams,
            headers: maskSensitiveData(outboundHeaders || req.headers),
            transformed: transformedRequest,
          },
          upstream: {
            url: resolvedTargetUrl,
            method: configuredHttpMethod,
            status: upstreamResponse.status,
            responseTime,
            response: maskSensitiveData(upstreamResponse.data),
          },
          error: {
            error: 'TRANSFORMATION_ERROR',
            message: error.message,
          },
          correlationId,
        });

        const transformError = new Error(`Response transformation failed: ${error.message}`);
        transformError.code = 'TRANSFORMATION_ERROR';
        await executionLogger
          .fail(transformError, {
            createDLQ: true,
            payload: inboundRuntimeReplayPayload,
            metadata: inboundRuntimeReplayMetadata,
            statusCode: 500,
            response: {
              statusCode: upstreamResponse.status,
              body: maskSensitiveData(upstreamResponse.data),
            },
          })
          .catch(() => {});

        return res.status(500).json({
          error: 'TRANSFORMATION_ERROR',
          message: `Response transformation failed: ${error.message}`,
          details: {
            script: 'responseTransformation',
            error: error.message,
          },
        });
      }

      // 8. Log success
      await persistIntegrationLogFn(config, 'SUCCESS', {
        request: {
          body: maskSensitiveData(requestBody),
          query: queryParams,
          headers: maskSensitiveData(outboundHeaders || req.headers),
          transformed: maskSensitiveData(transformedRequest),
        },
        upstream: {
          url: resolvedTargetUrl,
          method: configuredHttpMethod,
          status: upstreamResponse.status,
          responseTime,
          response: maskSensitiveData(upstreamResponse.data),
        },
        attempts: attemptsUsed,
        response: {
          status: 200,
          body: maskSensitiveData(transformedResponse),
        },
        correlationId,
      });

      log('info', 'Inbound integration completed successfully', {
        correlationId,
        type,
        orgId: config.orgId || resolvedOrgId,
        responseTime,
      });

      await executionLogger
        .success({
          response: {
            statusCode: upstreamResponse.status,
            headers: upstreamResponse.headers,
            body: maskSensitiveData(transformedResponse),
          },
        })
        .catch(() => {});

      // 9. Return to the client app
      res.json(transformedResponse);
    } catch (error) {
      const responseTime = Date.now() - startTime;

      // Handle timeout errors
      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        log('error', 'External API timeout', {
          correlationId,
          timeout: resolvedTimeoutMs,
          responseTime,
        });

        await persistIntegrationLogFn(config, 'TIMEOUT', {
          request: {
            body: requestBody,
            query: queryParams,
            headers: maskSensitiveData(outboundHeaders || req.headers),
            transformed: transformedRequest,
          },
          response: { status: 504 },
          upstream: {
            url: resolvedTargetUrl,
            method: configuredHttpMethod,
            responseTime,
          },
          error: {
            error: 'UPSTREAM_TIMEOUT',
            message: 'External API did not respond in time',
          },
          correlationId,
        });

        const timeoutError = new Error('External API did not respond in time');
        timeoutError.code = 'UPSTREAM_TIMEOUT';
        await executionLogger
          .fail(timeoutError, {
            createDLQ: true,
            payload: inboundRuntimeReplayPayload,
            metadata: inboundRuntimeReplayMetadata,
            statusCode: 504,
          })
          .catch(() => {});

        return res.status(504).json({
          error: 'UPSTREAM_TIMEOUT',
          message: 'External API did not respond in time',
          details: {
            timeout: resolvedTimeoutMs,
          },
        });
      }

      // Handle network errors
      if (error.code === 'ENOTFOUND' || error.code === 'ECONNREFUSED') {
        log('error', 'External API connection failed', {
          correlationId,
          error: error.message,
          code: error.code,
        });

        await persistIntegrationLogFn(config, 'FAILED', {
          request: {
            body: requestBody,
            query: queryParams,
            headers: maskSensitiveData(outboundHeaders || req.headers),
            transformed: transformedRequest,
          },
          response: { status: 502 },
          upstream: {
            url: resolvedTargetUrl,
            method: configuredHttpMethod,
            responseTime,
          },
          error: {
            error: 'UPSTREAM_ERROR',
            message: error.message,
          },
          correlationId,
        });

        const upstreamError = new Error(error.message);
        upstreamError.code = 'UPSTREAM_ERROR';
        await executionLogger
          .fail(upstreamError, {
            createDLQ: true,
            payload: inboundRuntimeReplayPayload,
            metadata: inboundRuntimeReplayMetadata,
            statusCode: 502,
          })
          .catch(() => {});

        return res.status(502).json({
          error: 'UPSTREAM_ERROR',
          message: `Failed to connect to external API: ${error.message}`,
        });
      }

      // Generic error
      throw error;
    }
  } catch (error) {
    log('error', 'Inbound integration failed', {
      correlationId,
      type,
      orgId,
      error: error.message,
      stack: error.stack,
    });

    if (executionLogger) {
      const internalError = new Error(error.message || 'Internal server error');
      internalError.code = 'INTERNAL_ERROR';
      await executionLogger
        .fail(internalError, {
          createDLQ: true,
          payload: inboundRuntimeReplayPayload,
          metadata: inboundRuntimeReplayMetadata,
          statusCode: 500,
        })
        .catch(() => {});
    }

    // Generic error
    res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: error.message || 'Internal server error',
    });
  }
};

router.post('/:type', parseInboundRuntimeRequest, handleInboundRuntime);
router.put('/:type', parseInboundRuntimeRequest, handleInboundRuntime);
router.get('/:type', parseInboundRuntimeRequest, handleInboundRuntime);

/**
 * Validate inbound authentication
 * Checks if the request has valid credentials based on integration's inboundAuthType
 */
function validateInboundAuth(integration, headers) {
  if (!integration.inboundAuthType || integration.inboundAuthType === 'NONE') {
    return true; // No auth required
  }

  const authConfig = integration.inboundAuthConfig || {};
  const authType = String(integration.inboundAuthType || '').toUpperCase();

  switch (authType) {
    case 'API_KEY': {
      const headerName = authConfig.headerName || 'x-api-key';
      // The console saves `apiKey`; `value`/`key` come from older API payloads.
      const expectedKey = authConfig.apiKey || authConfig.value || authConfig.key;
      const providedKey = headers[headerName.toLowerCase()];
      return providedKey && providedKey === expectedKey;
    }

    case 'BEARER': {
      const expectedToken = authConfig.token || authConfig.value;
      const providedAuth = headers.authorization || headers.Authorization;
      return providedAuth?.startsWith('Bearer ') && providedAuth.substring(7) === expectedToken;
    }

    case 'BASIC': {
      const expectedUsername = authConfig.username;
      const expectedPassword = authConfig.password;
      const providedAuth = headers.authorization || headers.Authorization;

      if (!providedAuth || !providedAuth.startsWith('Basic ')) {
        return false;
      }

      try {
        const credentials = Buffer.from(providedAuth.substring(6), 'base64').toString('utf-8');
        const [username, password] = credentials.split(':');
        return username === expectedUsername && password === expectedPassword;
      } catch (error) {
        log('error', 'Failed to decode Basic auth', { error: error.message });
        return false;
      }
    }

    case 'HMAC': {
      const rawBody = typeof integration.__rawBody === 'string' ? integration.__rawBody : '';
      return verifySignedRequest(authConfig, headers, rawBody);
    }

    default:
      log('warn', 'Unknown inbound auth type', {
        authType: integration.inboundAuthType,
      });
      return false;
  }
}

/**
 * Log integration request/response
 */
async function logIntegration(config, status, details) {
  try {
    const MAX_LOG_RESPONSE_BODY_CHARS = 250000;
    const requestBody = maskSensitiveData(details?.request?.body || {});
    const transformedBody = maskSensitiveData(details?.request?.transformed || requestBody);
    const responseBody = details?.upstream?.response ?? details?.response?.body ?? null;
    const errorMessage = details?.error?.message || details?.error?.error || null;
    const requestQuery =
      details?.request?.query && typeof details.request.query === 'object' ? details.request.query : {};

    let responseBodyText = responseBody;
    if (responseBody && typeof responseBody !== 'string') {
      responseBodyText = JSON.stringify(maskSensitiveData(responseBody), null, 2);
    }
    if (typeof responseBodyText === 'string' && responseBodyText.length > MAX_LOG_RESPONSE_BODY_CHARS) {
      const truncatedChars = responseBodyText.length - MAX_LOG_RESPONSE_BODY_CHARS;
      responseBodyText = `${responseBodyText.slice(0, MAX_LOG_RESPONSE_BODY_CHARS)}\n...[truncated ${truncatedChars} chars]`;
    }

    const queryParams = new URLSearchParams();
    if (
      !Object.prototype.hasOwnProperty.call(requestQuery, 'orgId') &&
      config.orgId !== undefined &&
      config.orgId !== null
    ) {
      queryParams.set('orgId', String(config.orgId));
    }
    Object.entries(requestQuery).forEach(([key, value]) => {
      if (value === undefined || value === null) return;
      if (Array.isArray(value)) {
        value.forEach((v) => {
          if (v !== undefined && v !== null) queryParams.append(key, String(v));
        });
        return;
      }
      queryParams.set(key, String(value));
    });

    const fallbackRequestUrl = `/api/v1/integrations/${encodeURIComponent(config.type)}${
      queryParams.toString() ? `?${queryParams.toString()}` : ''
    }`;
    const requestUrl = details?.request?.url || fallbackRequestUrl;
    const requestMethod = details?.request?.method || (Object.keys(requestQuery).length > 0 ? 'GET' : 'POST');

    const normalizedStatus = status === 'TIMEOUT' ? 'FAILED' : status;
    const responseStatus =
      details?.upstream?.status || details?.response?.status || (status === 'TIMEOUT' ? 504 : null);

    await data.recordLog(config.orgId, {
      id: details?.correlationId || null,
      integrationConfigId: config._id,
      integrationName: config.name,
      eventType: config.type,
      integrationType: config.type,
      direction: 'INBOUND',
      triggerType: 'MANUAL',
      status: normalizedStatus,
      responseStatus,
      responseTimeMs: details?.upstream?.responseTime || details?.response?.responseTime || null,
      attemptCount: Number(details?.attempts || 1),
      originalPayload: requestBody,
      requestPayload: transformedBody,
      responseBody: responseBodyText || null,
      errorMessage,
      targetUrl: details?.upstream?.url || config.targetUrl,
      httpMethod: details?.upstream?.method || config.httpMethod || 'POST',
      correlationId: details?.correlationId || null,
      traceId: details?.correlationId || null,
      requestHeaders: details?.request?.headers || null,
      inboundRequestHeaders: details?.inboundRequestHeaders || null,
      clientIp: details?.clientIp || null,
      executionTrace: details?.executionTrace || null,
      requestUrl,
      requestMethod,
      requestQuery,
      shouldRetry: false,
    });
  } catch (error) {
    log('error', 'Failed to log integration', {
      error: error.message,
      configId: config._id.toString(),
    });
  }
}

module.exports = router;
module.exports.handleInboundRuntime = handleInboundRuntime;
module.exports.parseInboundRuntimeRequest = parseInboundRuntimeRequest;
