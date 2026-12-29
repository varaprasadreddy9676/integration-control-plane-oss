const express = require('express');
const data = require('../data');
const { log } = require('../logger');
const transformer = require('../services/transformer');
const { validateTargetUrl } = require('../utils/url-check');
const { getOrgDestinationPolicy } = require('../services/destination-http-client');
const { requestFetchForOrg } = require('../services/destination-http-client');
const { validateResponseRules } = require('../services/response-rules');
const config = require('../config');
const { sendingPausedResponse } = require('../services/sending-guard');
const { buildAuthHeaders } = require('../processor/auth-helper');
const asyncHandler = require('../utils/async-handler');
const { generateSigningSecret, generateSignatureHeaders } = require('../services/integration-signing');
const { validateLookupConfigs } = require('../services/lookup-validator');
const { validatePreDeliveryChecks } = require('../services/pre-delivery-checks');
const { validateDeliveryFollowUp } = require('../services/delivery-follow-up-config');
const { testFollowUpScript } = require('../services/delivery-follow-up');
const { findPreset, copyConfig } = require('../services/delivery-follow-up-presets');
const { fetch, AbortController } = require('../utils/runtime');
const { executeSchedulingScript, validateRecurringConfig } = require('../services/scheduler');
const { generateMaskedCurlCommand } = require('../utils/curl-generator');
const { auditIntegration } = require('../middleware/audit');
const { maskIntegrationSecrets, restoreMaskedSecrets, containsSecretMask } = require('../utils/integration-secrets');
const { stripForDuplicate } = require('../utils/strip-for-duplicate');
const { requireSuperAdmin } = require('../middleware/permission');
const {
  filterIntegrationScope,
  assertIntegrationInScope,
  assertViewAllowed,
  assertPortalNotReadOnly,
} = require('../middleware/portal-scope');
const {
  INVALIDATING_ACTIONS,
  findLifecycleRule,
  normalizeSubjectExtraction,
  validateLifecycleConfig,
} = require('../services/lifecycle-config');
const {
  ALLOWED_CONDITION_ACTIONS,
  findConditionRule,
  normalizeConditionConfig,
  normalizeDeliveryMode,
  validateConditionConfig,
} = require('../services/condition-config');
const { evaluateRuleConditions } = require('../services/condition-predicates');
const { evaluateRuleScript } = require('../services/follow-up-rule-scripts');
const { normalizeEventSubject } = require('../processor/event-normalizer');
const { validateScript, scriptMistake, applyTransform } = transformer;
const getTransformationSkipReason = transformer.getTransformationSkipReason || (() => null);
const isTransformationSkipped = transformer.isTransformationSkipped || (() => false);

const router = express.Router();
async function validateTargetUrlForOrg(targetUrl, orgId) {
  const policy = await getOrgDestinationPolicy(orgId);
  return validateTargetUrl(targetUrl, { ...config.security, allowHosts: policy.allowHosts });
}
require('./route-authorization').authorizeRouter(router, {
  GET: 'integration:view', POST: 'integration:create', PUT: 'integration:edit', PATCH: 'integration:edit', DELETE: 'integration:delete',
}, { permissionForPath(method, path, fallback) {
  if (method === 'POST' && path.indexOf('test') !== -1) return 'integration:test';
  if (method === 'POST' && path.endsWith('/draft/simulate')) return 'integration:test';
  if (method === 'POST' && (path.endsWith('/draft/publish') || path.endsWith('/draft/rebase'))) return 'integration:edit';
  if (method === 'DELETE' && path.endsWith('/draft')) return 'integration:edit';
  if (method === 'POST' && (path.endsWith('/hold') || path.endsWith('/resume') || path.endsWith('/disable') || path.endsWith('/enable'))) return 'integrations:write';
  if (method === 'POST' && path.endsWith('/held/cancel')) return 'ops:replay';
  if (method === 'POST' && path.includes('/resume/') && path.endsWith('/cancel')) return 'ops:replay';
  if (method === 'POST' && (path.indexOf('replay') !== -1 || path.indexOf('retry') !== -1)) return 'ops:replay';
  if (method === 'GET' && path.indexOf('credentials') !== -1) return 'credentials:view';
  return fallback;
}, pathPermissions: [
  { method: 'POST', path: '/:id/hold', permission: 'integrations:write' },
  { method: 'POST', path: '/:id/resume', permission: 'integrations:write' },
  { method: 'POST', path: '/:id/disable', permission: 'integrations:write' },
  { method: 'POST', path: '/:id/enable', permission: 'integrations:write' },
  { method: 'GET', path: '/:id/held', permission: 'ops:read' },
  { method: 'POST', path: '/:id/held/cancel', permission: 'ops:replay' },
  { method: 'GET', path: '/:id/resume/:jobId', permission: 'ops:read' },
  { method: 'POST', path: '/:id/resume/:jobId/cancel', permission: 'ops:replay' },
  { method: 'GET', path: '/:id/actions-to-steps/preview', permission: 'integration:view' },
  { method: 'PUT', path: '/:id/actions-to-steps/opt-in', permission: 'stages:edit' },
  { method: 'GET', path: '/:id/draft', permission: 'integration:view' },
  { method: 'PUT', path: '/:id/draft', permission: 'integration:edit' },
  { method: 'DELETE', path: '/:id/draft', permission: 'integration:edit' },
  { method: 'POST', path: '/:id/draft/simulate', permission: 'integration:test' },
  { method: 'GET', path: '/:id/draft/review', permission: 'integration:view' },
  { method: 'POST', path: '/:id/draft/publish', permission: 'integration:edit' },
  { method: 'POST', path: '/:id/draft/rebase', permission: 'integration:edit' },
] });

const draftService = () => require('../services/integration-draft-service');

router.get('/:id/draft', asyncHandler(async (req, res) => {
  const state = await draftService().getDraftState(req.orgId, req.params.id);
  return res.json(state);
}));

router.put('/:id/draft', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const result = await draftService().saveDraft(req.orgId, req.params.id, {
    changes: body.changes || {},
    clearedSecrets: body.clearedSecrets,
    clearedPaths: body.clearedPaths,
    revertedSecrets: body.revertedSecrets,
    keepReplacedSecrets: body.keepReplacedSecrets,
    replacePatch: body.replacePatch === true,
    expectedDraftVersion: body.expectedDraftVersion,
    expectedBaseRevision: body.expectedBaseRevision,
    expectedBaseUpdatedAt: body.expectedBaseUpdatedAt,
    actor: req.user ? { id: String(req.user.id || req.user._id || ''), email: req.user.email || null } : null,
  });
  if (result.conflict) return res.status(409).json(result);
  return res.json(result);
}));

router.delete('/:id/draft', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const expectedDraftVersion = req.query.expectedDraftVersion ?? req.body?.expectedDraftVersion;
  const result = await draftService().discardDraft(req.orgId, req.params.id, { expectedDraftVersion });
  if (result.conflict) return res.status(409).json(result);
  return res.json({ discarded: result.discarded });
}));

router.post('/:id/draft/simulate', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const result = await draftService().simulateDraft(req.orgId, req.params.id, {
    sample: body.sample,
    actor: req.user ? { id: String(req.user.id || req.user._id || ''), email: req.user.email || null } : null,
    user: req.user,
  });
  return res.json(result);
}));

router.get('/:id/draft/review', asyncHandler(async (req, res) => {
  const review = await draftService().reviewDraft(req.orgId, req.params.id, { user: req.user });
  return res.json(review);
}));

router.post('/:id/draft/publish', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const result = await draftService().publishDraft(req.orgId, req.params.id, {
    expectedRevision: body.expectedRevision,
    expectedUpdatedAt: body.expectedUpdatedAt,
    expectedDraftVersion: body.expectedDraftVersion,
    user: req.user,
    req,
    auditIntegration,
  });
  if (result.conflict) return res.status(409).json(result);
  return res.json(result);
}));

router.post('/:id/draft/rebase', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const result = await draftService().rebaseDraft(req.orgId, req.params.id, {
    expectedDraftVersion: body.expectedDraftVersion,
    actor: req.user ? { id: String(req.user.id || req.user._id || ''), email: req.user.email || null } : null,
  });
  if (result.conflict) return res.status(409).json(result);
  return res.json(result);
}));

router.get('/:id/actions-to-steps/preview', assertViewAllowed('dashboard'), asyncHandler(async (req, res) => {
  const integration = await data.getOrgIntegration(req.orgId, req.params.id);
  if (!integration) return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
  const uiConfig = await data.getUiConfigForEntity(req.orgId).catch(() => null);
  const configuredDelay = uiConfig?.worker?.multiActionDelayMs ?? config.scheduler?.multiActionDelayMs ?? config.worker?.multiActionDelayMs ?? 0;
  const delayMs = require('../utils/action-delay').resolveActionDelay(integration, configuredDelay);
  const preview = require('../stages/actions-converter').previewActionsAsSteps(integration, delayMs);
  return res.json({ ...preview, diff: { before: preview.before, after: preview.after } });
}));

router.put('/:id/actions-to-steps/opt-in', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be a boolean', code: 'VALIDATION_ERROR' });
  const integration = await data.getOrgIntegration(req.orgId, req.params.id);
  if (!integration) return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
  if (!Array.isArray(integration.actions) || integration.actions.length === 0) return res.status(409).json({ error: 'This integration has no multi-action list to convert', code: 'NO_ACTIONS' });
  await data.updateIntegration(req.orgId, req.params.id, { useStepsForActions: enabled });
  await auditIntegration.updated(req, req.params.id, { useStepsForActions: { before: integration.useStepsForActions === true, after: enabled } }, { operation: enabled ? 'actions-to-steps-opt-in' : 'actions-to-steps-opt-out' });
  return res.json({ integrationId: req.params.id, useStepsForActions: enabled });
}));

/**
 * A narrow state change checks the version the person was looking at. If the integration changed since
 * (`updatedAt` differs from `expectedUpdatedAt`), nothing is changed and the caller is told to reload.
 */
function staleVersion(req, res, integration) {
  const expected = req.body?.expectedUpdatedAt;
  if (expected === undefined || expected === null) return false;
  const current = integration.updatedAt ? new Date(integration.updatedAt).toISOString() : null;
  if (current && new Date(expected).toISOString() === current) return false;
  res.status(409).json({ error: 'This integration changed since you loaded it. Reload and try again.', code: 'STALE_VERSION', updatedAt: current });
  return true;
}

router.post('/:id/hold', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const integration = await data.getOrgIntegration(req.orgId, req.params.id);
  if (!integration) return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
  if (staleVersion(req, res, integration)) return undefined;
  await data.updateIntegration(req.orgId, req.params.id, { holdPaused: true });
  await require('../stages/store/jobs').holdJobs(req.orgId, req.params.id);
  const held = await require('../stages/integration-hold').summary(req.orgId, req.params.id);
  await auditIntegration.updated(req, req.params.id, { holdPaused: { before: Boolean(integration.holdPaused), after: true } }, { operation: 'hold' });
  return res.json({ integrationId: req.params.id, held: true, queuedCount: held.waiting, ...held });
}));

// Stop and drop is its own, explicit action: new events for a disabled integration are not stored.
router.post('/:id/disable', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const integration = await data.getOrgIntegration(req.orgId, req.params.id);
  if (!integration) return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
  if (staleVersion(req, res, integration)) return undefined;
  await data.updateIntegration(req.orgId, req.params.id, { isActive: false });
  const held = await require('../stages/integration-hold').summary(req.orgId, req.params.id);
  await auditIntegration.updated(req, req.params.id, { isActive: { before: integration.isActive !== false, after: false } }, { operation: 'disable' });
  return res.json({ integrationId: req.params.id, isActive: false, heldWaiting: held.waiting });
}));

router.post('/:id/enable', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const integration = await data.getOrgIntegration(req.orgId, req.params.id);
  if (!integration) return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
  if (staleVersion(req, res, integration)) return undefined;
  await data.updateIntegration(req.orgId, req.params.id, { isActive: true });
  await auditIntegration.updated(req, req.params.id, { isActive: { before: integration.isActive !== false, after: true } }, { operation: 'enable' });
  return res.json({ integrationId: req.params.id, isActive: true });
}));

// What is waiting, against the cap and time to live, and what cancelling would discard.
router.get('/:id/held', asyncHandler(async (req, res) => {
  const integration = await data.getOrgIntegration(req.orgId, req.params.id);
  if (!integration) return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
  return res.json({ integrationId: req.params.id, holding: Boolean(integration.holdPaused), ...(await require('../stages/integration-hold').preview(req.orgId, req.params.id)) });
}));

// Cancel held: discards what the preview showed (expectedCount), and keeps a record of it.
router.post('/:id/held/cancel', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const integration = await data.getOrgIntegration(req.orgId, req.params.id);
  if (!integration) return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
  const expectedCount = req.body?.expectedCount;
  if (!Number.isInteger(expectedCount) || expectedCount < 0) return res.status(400).json({ error: 'expectedCount must be the number shown in the preview', code: 'VALIDATION_ERROR' });
  const result = await require('../stages/integration-hold').discard({ orgId: req.orgId, integrationId: req.params.id, actor: req.user?.id, expectedCount });
  if (!result.ok) return res.status(409).json({ error: 'The held events changed since the preview. Review them again.', code: 'HELD_CHANGED', waiting: result.waiting });
  await auditIntegration.updated(req, req.params.id, { heldEvents: { before: result.cancelled, after: 0 } }, { operation: 'cancel-held', cancelled: result.cancelled });
  return res.json({ integrationId: req.params.id, cancelled: result.cancelled });
}));

router.post('/:id/resume', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const integration = await data.getOrgIntegration(req.orgId, req.params.id);
  if (!integration) return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
  if (staleVersion(req, res, integration)) return undefined;
  const ratePerSecond = req.body?.ratePerSecond === undefined ? 5 : Number(req.body.ratePerSecond);
  if (!Number.isInteger(ratePerSecond) || ratePerSecond < 1 || ratePerSecond > 100) return res.status(400).json({ error: 'ratePerSecond must be an integer from 1 to 100', code: 'VALIDATION_ERROR' });
  let result;
  try {
    result = await require('../stages/integration-hold-release-jobs').create({ orgId: req.orgId, integration, ratePerSecond });
  } catch (error) {
    if (/capped at 10,000/.test(error.message)) return res.status(413).json({ error: error.message, code: 'RESUME_LIMIT' });
    throw error;
  }
  if (!result.locked) return res.status(409).json({ error: 'Another backend is already resuming this integration', code: 'RESUME_IN_PROGRESS' });
  // Show the release in the activity centre, under the release job's own id (issue #39).
  require('../data/operations').start({
    id: result.job._id, orgId: req.orgId, kind: 'held_release', requestedBy: req.user?.id, total: result.job.total,
    scope: { label: `Release held events: ${integration.name || 'integration'}`, integrationId: String(req.params.id) },
    resultLink: `/integrations/${encodeURIComponent(req.params.id)}`,
  }).catch(() => {});
  await auditIntegration.updated(req, req.params.id, { resumeJob: { before: null, after: result.job._id } }, { operation: 'resume-job-created', ratePerSecond, total: result.job.total });
  return res.status(202).json({ integrationId: req.params.id, held: true, ...result.job });
}));

router.get('/:id/resume/:jobId', asyncHandler(async (req, res) => {
  const job = await require('../stages/integration-hold-release-jobs').get(req.params.jobId, req.orgId, req.params.id);
  if (!job) return res.status(404).json({ error: 'Resume job not found', code: 'NOT_FOUND' });
  return res.json(job);
}));

router.post('/:id/resume/:jobId/cancel', assertPortalNotReadOnly, asyncHandler(async (req, res) => {
  const jobs = require('../stages/integration-hold-release-jobs');
  const cancelled = await jobs.cancel(req.params.jobId, req.orgId, req.params.id);
  const job = await jobs.get(req.params.jobId, req.orgId, req.params.id);
  if (!job) return res.status(404).json({ error: 'Resume job not found', code: 'NOT_FOUND' });
  if (!cancelled && job.status !== 'CANCELLED') return res.status(409).json({ error: 'Resume job is already finished', code: 'JOB_FINISHED' });
  return res.json(job);
}));

// Changing stages or the Send bindings is its own permission (stages:edit).
const { assertMayEditStages } = require('../stages/integration-config');
const { normalizeCreatePayload, idempotencyFingerprint } = require('../services/integration-contract');

/** The answer to a create retried with a used Idempotency-Key. */
function replayIdempotentCreate(res, existing, fingerprint) {
  const { idempotencyFingerprint: storedFingerprint, ...integration } = existing;
  if (storedFingerprint && storedFingerprint !== fingerprint) {
    return res.status(409).json({
      error: 'This Idempotency-Key was already used for a different request',
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  }
  return res.status(200).json(maskIntegrationSecrets(integration));
}
const { integrationHealth } = require('../data/integration-health');
const { executeDeps } = require('../stages/executor');
const { declare, revisionOf, destinationCount } = require('../utils/test-declaration');

router.get(
  '/',
  assertViewAllowed('dashboard'),
  asyncHandler(async (req, res) => {
    // Use the summary projection — skips scripts, auth configs, signing secrets, etc.
    // Full document (listIntegrations) is only needed when opening the detail/edit page.
    const integrations = await data.listIntegrationsSummary(req.orgId);
    const holding = require('../stages/integration-hold');
    const visible = filterIntegrationScope(req, integrations).map(maskIntegrationSecrets);
    // Say how many events a holding integration has waiting.
    const withHeld = await Promise.all(visible.map(async (integration) => (integration.holdPaused ? { ...integration, heldWaiting: (await holding.summary(req.orgId, integration.id)).waiting } : integration)));
    res.json(withHeld);
  })
);

/**
 * Auth canary: ask the partner whether it still accepts this integration's
 * credential, before a business event has to fail first. One HEAD through the
 * ordinary recorder, so the probe is masked and readable as a cURL.
 */
router.post(
  '/:id/canary',
  assertPortalNotReadOnly,
  asyncHandler(async (req, res) => {
    if (config.sending?.paused) return sendingPausedResponse(res);
    // The probe calls the partner with the stored credential: an editor's action.
    const { userHasPermission } = require('../rbac/permissions');
    if (!userHasPermission(req.user, 'integration:edit')) {
      return res.status(403).json({ error: 'Testing a credential needs the integration:edit permission', code: 'FORBIDDEN' });
    }
    const integration = await data.getOrgIntegration(req.orgId, req.params.id);
    if (!integration) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }
    const { effectiveRedaction } = require('../stages/redaction');
    const { probeIntegration } = require('../services/auth-canary');
    const redaction = await effectiveRedaction(req.orgId, integration);
    const result = await probeIntegration({
      orgId: req.orgId,
      integration,
      redaction,
      admit: executeDeps().admit,
    });
    log('info', 'Integration credential probed', {
      orgId: req.orgId,
      integrationId: integration.id,
      outcome: result.outcome,
      statusCode: result.statusCode,
    });
    return res.json(result);
  })
);

/**
 * Health per integration: failing, silent, auth-broken, never, ok. Read on demand
 * from the delivery log window; nothing is stored, so it cannot drift.
 */
router.get(
  '/health',
  assertViewAllowed('dashboard'),
  asyncHandler(async (req, res) => {
    const integrations = await data.listIntegrationsSummary(req.orgId);
    const allowed = new Set(filterIntegrationScope(req, integrations).map((row) => String(row.id || row._id)));
    // Which store answers is config: MongoDB by default, ClickHouse when the
    // analytics track is switched on. The classifier is shared, so the statuses
    // cannot differ between them.
    const store = require('../log-store').getLogsStore();
    const rows = store.kind === 'clickhouse' ? await store.health(req.orgId) : await integrationHealth(req.orgId);
    // Attempt, failure and last-success counts are in partner terms: a delivery counts as delivered when the partner accepted it (issue #19).
    res.json({ unit: 'partner_accepted', integrations: rows.filter((row) => allowed.has(row.integrationId)) });
  })
);

// The follow-up a provider's integrations start with, for a form that has just been given its URL.
router.get('/follow-up-preset', (req, res) => {
  const preset = findPreset({ targetUrl: String(req.query.targetUrl || '') });
  res.json({ preset: preset ? { id: preset.id, label: preset.label, config: copyConfig(preset) } : null });
});

router.get(
  '/event-types',
  asyncHandler(async (req, res) => {
    const eventTypes = await data.listEventTypes(req.orgId);
    res.json({ eventTypes });
  })
);

// Checks may sit on the integration and on each action (an action's own replace the integration's).
function validateAllPreDeliveryChecks(body) {
  const error = validatePreDeliveryChecks(body.preDeliveryChecks);
  if (error) return error;
  const actions = Array.isArray(body.actions) ? body.actions : [];
  for (let i = 0; i < actions.length; i++) {
    const actionError = validatePreDeliveryChecks(actions[i]?.preDeliveryChecks);
    if (actionError) return `Action ${i + 1}: ${actionError}`;
  }
  return null;
}

// Bulk operations - Must be defined BEFORE /:id routes to avoid parameter matching
router.patch(
  '/bulk',
  assertPortalNotReadOnly,
  asyncHandler(async (req, res) => {
    const { action, ids } = req.body;

    // Validation
    if (!action || !['enable', 'disable'].includes(action)) {
      return res.status(400).json({
        error: 'Invalid action. Must be "enable" or "disable"',
        code: 'VALIDATION_ERROR',
      });
    }

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({
        error: 'ids must be a non-empty array',
        code: 'VALIDATION_ERROR',
      });
    }

    if (ids.length > 100) {
      return res.status(400).json({
        error: 'Cannot update more than 100 integrations at once',
        code: 'VALIDATION_ERROR',
      });
    }

    const isActive = action === 'enable';
    const result = await data.bulkUpdateIntegrations(req.orgId, ids, { isActive });

    log('info', 'Bulk integration update', {
      orgId: req.orgId,
      action,
      idsCount: ids.length,
      updatedCount: result.updatedCount,
    });

    if (action === 'enable') {
      await auditIntegration.bulkEnabled(req, ids);
    } else {
      await auditIntegration.bulkDisabled(req, ids);
    }

    return res.json({
      message: `Successfully ${action}d ${result.updatedCount} integration(s)`,
      updatedCount: result.updatedCount,
      failedIds: result.failedIds,
    });
  })
);

router.delete(
  '/bulk',
  assertPortalNotReadOnly,
  asyncHandler(async (req, res) => {
    const { ids } = req.body;

    // Validation
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({
        error: 'ids must be a non-empty array',
        code: 'VALIDATION_ERROR',
      });
    }

    if (ids.length > 100) {
      return res.status(400).json({
        error: 'Cannot delete more than 100 integrations at once',
        code: 'VALIDATION_ERROR',
      });
    }

    const result = await data.bulkDeleteIntegrations(req.orgId, ids);

    log('info', 'Bulk integration delete', {
      orgId: req.orgId,
      idsCount: ids.length,
      deletedCount: result.deletedCount,
    });

    await auditIntegration.bulkDeleted(req, ids);

    return res.json({
      message: `Successfully deleted ${result.deletedCount} integration(s)`,
      deletedCount: result.deletedCount,
      failedIds: result.failedIds,
    });
  })
);

// Super admins can see stored credentials in the UI; every reveal is audited.
router.get(
  '/:id/credentials',
  requireSuperAdmin,
  asyncHandler(async (req, res) => {
    const integration = await data.getIntegration(req.params.id);
    if (!integration || integration.orgId !== req.orgId) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }
    await auditIntegration.credentialsRevealed(req, req.params.id, integration.name);
    // The headers exactly as a send builds them, so a sign-in that fetches a token can be shown too.
    let authHeaders = {};
    let authHeadersError;
    try {
      authHeaders = {
        ...(integration.customHeaders || {}),
        ...(await buildAuthHeaders(integration, integration.httpMethod || 'POST', integration.targetUrl)),
      };
    } catch (error) {
      authHeadersError = error.message;
    }
    return res.json({ ...integration, authHeaders, ...(authHeadersError ? { authHeadersError } : {}) });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const integration = await data.getIntegration(req.params.id);
    if (!integration || integration.orgId !== req.orgId) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }
    assertIntegrationInScope(req, integration);
    return res.json(maskIntegrationSecrets(integration));
  })
);

// Get curl command for INBOUND integration
router.get(
  '/:id/curl',
  asyncHandler(async (req, res) => {
    const integration = await data.getIntegration(req.params.id);
    if (!integration || integration.orgId !== req.orgId) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }
    assertIntegrationInScope(req, integration);

    // Only generate curl for INBOUND integrations
    if (integration.direction !== 'INBOUND') {
      return res.status(400).json({
        error: 'Curl generation only available for INBOUND integrations',
        code: 'INVALID_DIRECTION',
      });
    }

    // Generate curl command with masked credentials
    const baseUrl = req.query.baseUrl || `${req.protocol}://${req.get('host')}`;

    // Sample payload can be provided via query param as JSON string
    let samplePayload;
    if (req.query.samplePayload) {
      try {
        samplePayload = JSON.parse(req.query.samplePayload);
      } catch (e) {
        log('warn', 'Failed to parse samplePayload query param', { error: e.message });
      }
    }

    const curlCommand = generateMaskedCurlCommand(integration, {
      baseUrl,
      samplePayload,
    });

    return res.json({
      curlCommand,
      integration: {
        id: integration.id,
        name: integration.name,
        type: integration.type,
        direction: integration.direction,
      },
    });
  })
);

// Duplicate integration - Must be before POST / to avoid parameter matching
router.post(
  '/:id/duplicate',
  assertPortalNotReadOnly,
  asyncHandler(async (req, res) => {
    const integration = await data.getIntegration(req.params.id);
    if (!integration || integration.orgId !== req.orgId) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }
    assertIntegrationInScope(req, integration);

    // Never copy secrets, recipients, activation state, or old destination ids.
    const duplicateData = stripForDuplicate(integration);
    duplicateData.name = `${integration.name} (Copy)`;
    duplicateData.isActive = false;

    // Create the new integration (assigns fresh permanent destination ids and signing secret).
    const newIntegration = await data.addIntegration(req.orgId, duplicateData);
    log('info', 'Integration duplicated', {
      originalId: req.params.id,
      newId: newIntegration.id,
      orgId: req.orgId,
    });

    await auditIntegration.duplicated(req, req.params.id, newIntegration);
    return res.status(201).json(maskIntegrationSecrets(newIntegration));
  })
);

router.post(
  '/',
  assertPortalNotReadOnly,
  asyncHandler(async (req, res) => {
    // Reject deprecated entityRid field — use orgUnitRid instead
    if (req.body.entityRid !== undefined) {
      return res.status(400).json({
        error: 'entityRid is not supported. Use orgUnitRid instead.',
        code: 'ENTITY_RID_NOT_ALLOWED',
      });
    }

    // Normalize eventType ↔ type for backward compatibility
    if (req.body.type && !req.body.eventType) {
      req.body.eventType = req.body.type;
    } else if (req.body.eventType && !req.body.type) {
      req.body.type = req.body.eventType;
    }

    // One contract decides required fields, defaults and the error shape for
    // both payload versions (v2 deliveries[], legacy targetUrl). It never
    // changes what is stored: the derived legacy fields are what goes on.
    const contract = normalizeCreatePayload(req.body);
    if (!contract.ok) {
      return res.status(400).json({ error: contract.error, code: contract.code, fields: contract.fields });
    }
    req.body = contract.legacy;

    // A create retried with the same Idempotency-Key returns the first result.
    const idempotencyKey = req.get('Idempotency-Key') || req.body.idempotencyKey;
    if (idempotencyKey) {
      const key = String(idempotencyKey).slice(0, 200);
      const fingerprint = idempotencyFingerprint(req.body);
      const existing = await data.findIntegrationByIdempotencyKey(req.orgId, key);
      if (existing) return replayIdempotentCreate(res, existing, fingerprint);
      req.body.idempotencyKey = key;
      req.body.idempotencyFingerprint = fingerprint;
    }

    // Check if this is a multi-action integration
    const isMultiAction = req.body.actions && Array.isArray(req.body.actions) && req.body.actions.length > 0;

    if (isMultiAction) {
      // Action-level required fields; name/eventType/timing come from the contract.
      const required = ['scope', 'outgoingAuthType', 'timeoutMs', 'retryCount', 'actions'];
      const missing = required.filter((field) => req.body[field] === undefined || req.body[field] === null);
      if (missing.length) {
        return res.status(400).json({ error: `Missing fields: ${missing.join(', ')}`, code: 'VALIDATION_ERROR' });
      }

      // Validate each action
      for (let i = 0; i < req.body.actions.length; i++) {
        const action = req.body.actions[i];

        // Action must have targetUrl (can fall back to integration-level targetUrl if provided)
        if (!action.targetUrl && !req.body.targetUrl) {
          return res.status(400).json({
            error: `Action ${i + 1} (${action.name || 'unnamed'}) requires targetUrl`,
            code: 'VALIDATION_ERROR',
          });
        }

        // Validate action's target URL if present
        if (action.targetUrl) {
          const urlCheck = await validateTargetUrlForOrg(action.targetUrl, req.orgId);
          if (!urlCheck.valid) {
            return res.status(400).json({
              error: `Action ${i + 1}: ${urlCheck.reason}`,
              code: 'TARGET_URL_INVALID',
            });
          }
        }

        // Validate action's transformation script if present
        if (action.transformationMode === 'SCRIPT' && action.transformation?.script) {
          if (!validateScript(action.transformation.script)) {
            return res.status(400).json({
              error: `Action ${i + 1}: Invalid transformation script${scriptMistake(action.transformation.script)}`,
              code: 'SCRIPT_INVALID',
            });
          }
        }
      }

      // Validate integration-level targetUrl if provided
      if (req.body.targetUrl) {
        const urlCheck = await validateTargetUrlForOrg(req.body.targetUrl, req.orgId);
        if (!urlCheck.valid) {
          return res.status(400).json({ error: urlCheck.reason, code: 'TARGET_URL_INVALID' });
        }
      }
    } else {
      // Legacy single-action integration validation
      const required = [
        'name',
        'eventType',
        'targetUrl',
        'httpMethod',
        'scope',
        'outgoingAuthType',
        'timeoutMs',
        'retryCount',
      ];
      const missing = required.filter((field) => req.body[field] === undefined || req.body[field] === null);
      if (missing.length) {
        return res.status(400).json({ error: `Missing fields: ${missing.join(', ')}`, code: 'VALIDATION_ERROR' });
      }

      const urlCheck = await validateTargetUrlForOrg(req.body.targetUrl, req.orgId);
      if (!urlCheck.valid) {
        return res.status(400).json({ error: urlCheck.reason, code: 'TARGET_URL_INVALID' });
      }
    }

    // Validate integration-level transformation script if present
    if (req.body.transformationMode === 'SCRIPT' && req.body.transformation?.script) {
      if (!validateScript(req.body.transformation.script)) {
        return res.status(400).json({ error: `Invalid transformation script${scriptMistake(req.body.transformation.script)}`, code: 'SCRIPT_INVALID' });
      }
    }

    const preDeliveryChecksError = validateAllPreDeliveryChecks(req.body);
    if (preDeliveryChecksError) {
      return res.status(400).json({ error: preDeliveryChecksError, code: 'VALIDATION_ERROR' });
    }

    const responseRuleProblems = [

      ...validateResponseRules(req.body.responseRules),

      ...((Array.isArray(req.body.actions) ? req.body.actions : []).flatMap((a) => validateResponseRules(a && a.responseRules))),

    ];

    if (responseRuleProblems.length) {

      return res.status(400).json({ error: responseRuleProblems[0], code: 'VALIDATION_ERROR' });

    }


    const deliveryFollowUpError = validateDeliveryFollowUp(req.body.deliveryFollowUp);
    if (deliveryFollowUpError) {
      return res.status(400).json({ error: deliveryFollowUpError, code: 'VALIDATION_ERROR' });
    }

    // Validate lookup configurations if present
    if (req.body.lookups && Array.isArray(req.body.lookups) && req.body.lookups.length > 0) {
      try {
        validateLookupConfigs(req.body.lookups);
      } catch (err) {
        return res.status(400).json({
          error: `Invalid lookup configuration: ${err.message}`,
          code: 'LOOKUP_VALIDATION_ERROR',
        });
      }
    }

    // Validate excludedOrgUnits if provided
    if (req.body.excludedOrgUnits && Array.isArray(req.body.excludedOrgUnits) && req.body.excludedOrgUnits.length > 0) {
      if (req.body.scope === 'INCLUDE_CHILDREN') {
        try {
          const tenant = await data.getTenant(req.orgId);
          const childRids = tenant.childEntities.map((c) => c.rid);

          const invalidRids = req.body.excludedOrgUnits.filter((rid) => !childRids.includes(rid) && rid !== req.orgId);

          if (invalidRids.length > 0) {
            return res.status(400).json({
              error: `Invalid excluded entity RIDs: ${invalidRids.join(', ')}. These are not children of parent entity ${req.orgId}`,
              code: 'VALIDATION_ERROR',
            });
          }
        } catch (err) {
          log('warn', 'Failed to validate excludedOrgUnits', { error: err.message });
          // Continue anyway - tenant might not be found in database
        }
      } else if (req.body.scope === 'ENTITY_ONLY') {
        // Excluded entities don't make sense for ENTITY_ONLY scope
        return res.status(400).json({
          error: 'excludedOrgUnits can only be used with scope "INCLUDE_CHILDREN"',
          code: 'VALIDATION_ERROR',
        });
      }
    }

    assertMayEditStages(req);
    let integration;
    try {
      integration = await data.addIntegration(req.orgId, req.body);
    } catch (error) {
      // Two retries raced: the unique index let one insert; answer with it.
      if (error && error.code === 11000 && req.body.idempotencyKey) {
        const existing = await data.findIntegrationByIdempotencyKey(req.orgId, req.body.idempotencyKey);
        if (existing) return replayIdempotentCreate(res, existing, req.body.idempotencyFingerprint);
      }
      throw error;
    }
    log('info', 'Integration created', { id: integration.id, orgId: req.orgId, isMultiAction });
    await auditIntegration.created(req, integration);
    return res.status(201).json(maskIntegrationSecrets(integration));
  })
);

router.put(
  '/:id',
  assertPortalNotReadOnly,
  asyncHandler(async (req, res) => {
    if (req.body.entityRid !== undefined) {
      return res.status(400).json({
        error: 'entityRid is not supported. Use orgUnitRid instead.',
        code: 'ENTITY_RID_NOT_ALLOWED',
      });
    }
    const beforeIntegration = await data.getIntegration(req.params.id);
    if (beforeIntegration && beforeIntegration.orgId === req.orgId && staleVersion(req, res, beforeIntegration)) {
      return undefined;
    }
    // The edit form sends back the masks it was given; keep the stored values.
    if (beforeIntegration && beforeIntegration.orgId === req.orgId) {
      req.body = restoreMaskedSecrets(req.body, beforeIntegration);
    }
    if (containsSecretMask(req.body)) {
      return res.status(400).json({ error: 'A hidden value could not be matched to the stored one. Enter the full value again (for example the whole URL).', code: 'MASKED_VALUE_UNMATCHED' });
    }
    if (req.body.targetUrl) {
      const urlCheck = await validateTargetUrlForOrg(req.body.targetUrl, req.orgId);
      if (!urlCheck.valid) {
        return res.status(400).json({ error: urlCheck.reason, code: 'TARGET_URL_INVALID' });
      }
    }
    if (Array.isArray(req.body.actions)) {
      for (const action of req.body.actions) {
        if (!action?.targetUrl) continue;
        const urlCheck = await validateTargetUrlForOrg(action.targetUrl, req.orgId);
        if (!urlCheck.valid) return res.status(400).json({ error: urlCheck.reason, code: 'TARGET_URL_INVALID' });
      }
    }
    if (req.body.transformationMode === 'SCRIPT' && req.body.transformation?.script) {
      if (!validateScript(req.body.transformation.script)) {
        return res.status(400).json({ error: `Invalid transformation script${scriptMistake(req.body.transformation.script)}`, code: 'SCRIPT_INVALID' });
      }
    }

    const preDeliveryChecksError = validateAllPreDeliveryChecks(req.body);
    if (preDeliveryChecksError) {
      return res.status(400).json({ error: preDeliveryChecksError, code: 'VALIDATION_ERROR' });
    }

    const responseRuleProblems = [

      ...validateResponseRules(req.body.responseRules),

      ...((Array.isArray(req.body.actions) ? req.body.actions : []).flatMap((a) => validateResponseRules(a && a.responseRules))),

    ];

    if (responseRuleProblems.length) {

      return res.status(400).json({ error: responseRuleProblems[0], code: 'VALIDATION_ERROR' });

    }


    const deliveryFollowUpError = validateDeliveryFollowUp(req.body.deliveryFollowUp);
    if (deliveryFollowUpError) {
      return res.status(400).json({ error: deliveryFollowUpError, code: 'VALIDATION_ERROR' });
    }

    // Validate lookup configurations if present
    if (req.body.lookups && Array.isArray(req.body.lookups) && req.body.lookups.length > 0) {
      try {
        validateLookupConfigs(req.body.lookups);
      } catch (err) {
        return res.status(400).json({
          error: `Invalid lookup configuration: ${err.message}`,
          code: 'LOOKUP_VALIDATION_ERROR',
        });
      }
    }

    // Validate excludedOrgUnits if provided
    if (req.body.excludedOrgUnits && Array.isArray(req.body.excludedOrgUnits) && req.body.excludedOrgUnits.length > 0) {
      // Get existing integration to check current scope
      const existingIntegration = await data.getIntegration(req.params.id);
      const scope = req.body.scope || existingIntegration?.scope;

      if (scope === 'INCLUDE_CHILDREN') {
        try {
          const tenant = await data.getTenant(req.orgId);
          const childRids = tenant.childEntities.map((c) => c.rid);

          const invalidRids = req.body.excludedOrgUnits.filter((rid) => !childRids.includes(rid) && rid !== req.orgId);

          if (invalidRids.length > 0) {
            return res.status(400).json({
              error: `Invalid excluded entity RIDs: ${invalidRids.join(', ')}. These are not children of parent entity ${req.orgId}`,
              code: 'VALIDATION_ERROR',
            });
          }
        } catch (err) {
          log('warn', 'Failed to validate excludedOrgUnits', { error: err.message });
          // Continue anyway - tenant might not be found in database
        }
      } else if (scope === 'ENTITY_ONLY') {
        // Excluded entities don't make sense for ENTITY_ONLY scope
        return res.status(400).json({
          error: 'excludedOrgUnits can only be used with scope "INCLUDE_CHILDREN"',
          code: 'VALIDATION_ERROR',
        });
      }
    }

    assertMayEditStages(req, beforeIntegration);
    const integration = await data.updateIntegration(req.orgId, req.params.id, req.body);
    if (!integration) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }
    log('info', 'Integration updated', { id: integration.id, orgId: req.orgId });
    await auditIntegration.updated(req, req.params.id, { before: beforeIntegration, after: integration });
    return res.json(maskIntegrationSecrets(integration));
  })
);

router.delete(
  '/:id',
  assertPortalNotReadOnly,
  asyncHandler(async (req, res) => {
    const beforeIntegration = await data.getIntegration(req.params.id);
    const removed = await data.deleteIntegration(req.orgId, req.params.id);
    if (!removed) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }
    log('info', 'Integration deleted', { id: req.params.id, orgId: req.orgId });
    await auditIntegration.deleted(req, req.params.id, beforeIntegration);
    return res.json({ message: 'Integration deleted' });
  })
);

/**
 * POST /api/v1/outbound-integrations/validate-transformation
 * Validate a transformation script without saving
 */
router.post(
  '/validate-transformation',
  asyncHandler(async (req, res) => {
    const { script, samplePayload } = req.body;

    if (!script) {
      return res.status(400).json({
        success: false,
        error: 'Script is required',
        code: 'VALIDATION_ERROR',
      });
    }

    // Use provided sample or create a default one
    const payload = samplePayload || {
      testMode: true,
      timestamp: new Date().toISOString(),
      sampleData: 'Sample transformation test',
    };

    try {
      // Create a mock integration config for transformation
      const mockIntegration = {
        transformationMode: 'SCRIPT',
        transformation: {
          script,
          mappings: [],
          staticFields: [],
        },
      };

      const context = {
        eventType: 'TEST_EVENT',
        orgId: req.orgId || 1,
        entityName: 'Test Entity',
      };

      // Execute transformation
      const result = await applyTransform(mockIntegration, payload, context);
      const skipped = result === null || isTransformationSkipped(result);
      const skipReason = getTransformationSkipReason(result);

      log('info', 'Transformation script validated', {
        orgId: req.orgId,
        inputSize: JSON.stringify(payload).length,
        outputSize: JSON.stringify(skipped ? null : result).length,
      });

      return res.json({
        success: true,
        message: skipped ? 'Transformation script requested skip' : 'Transformation script executed successfully',
        result: {
          input: payload,
          output: skipped ? null : result,
          skipped,
          skipReason,
          inputSize: JSON.stringify(payload).length,
          outputSize: JSON.stringify(skipped ? null : result).length,
        },
      });
    } catch (err) {
      log('error', 'Transformation script validation failed', {
        orgId: req.orgId,
        error: err.message,
      });

      return res.status(400).json({
        success: false,
        error: err.message || 'Script execution failed',
        code: 'SCRIPT_ERROR',
      });
    }
  })
);

router.post(
  '/preview-subject',
  asyncHandler(async (req, res) => {
    const { eventType, resourceType, subjectExtraction, samplePayload } = req.body || {};
    const payload = samplePayload && typeof samplePayload === 'object' ? samplePayload : {};

    const validation = validateLifecycleConfig({
      resourceType,
      subjectExtraction,
      lifecycleRules: [],
    });

    if (!validation.valid) {
      return res.status(400).json({
        error: validation.error,
        code: 'VALIDATION_ERROR',
      });
    }

    const subject = await normalizeEventSubject(eventType || 'PREVIEW_EVENT', payload, {
      subjectType: resourceType || null,
      subjectExtraction: validation.normalizedSubjectExtraction,
    });

    return res.json({
      subject,
      extractedKeys: Object.keys(subject?.data || {}),
      warnings: subject?.warnings || [],
    });
  })
);

router.post(
  '/preview-cancellation',
  asyncHandler(async (req, res) => {
    const { eventType, integrationId, resourceType, subjectExtraction, lifecycleRules, samplePayload } = req.body || {};

    if (!eventType || typeof eventType !== 'string') {
      return res.status(400).json({
        error: 'eventType is required',
        code: 'VALIDATION_ERROR',
      });
    }

    const validation = validateLifecycleConfig({
      resourceType,
      subjectExtraction,
      lifecycleRules,
    });

    if (!validation.valid) {
      return res.status(400).json({
        error: validation.error,
        code: 'VALIDATION_ERROR',
      });
    }

    const lifecycleRule = findLifecycleRule(validation.normalizedLifecycleRules, eventType);
    if (!lifecycleRule) {
      return res.status(400).json({
        error: `No lifecycle rule configured for ${eventType}`,
        code: 'VALIDATION_ERROR',
      });
    }

    const lifecycleRuleMatched =
      lifecycleRule.ruleMode === 'SCRIPT'
        ? await evaluateRuleScript(lifecycleRule.script, {
            payload: samplePayload || {},
            eventType,
            context: {
              integrationId,
              action: lifecycleRule.action,
            },
          })
        : true;

    const subject = await normalizeEventSubject(eventType, samplePayload || {}, {
      subjectType: resourceType || null,
      subjectExtraction: validation.normalizedSubjectExtraction,
    });

    if (!subject?.data) {
      return res.json({
        subject,
        wouldCancel: [],
        matchedOn: [],
        warnings: [
          ...(!lifecycleRuleMatched ? ['Rule logic did not match the sample payload'] : []),
          'No subject keys were extracted from the sample payload',
        ],
      });
    }

    if (!INVALIDATING_ACTIONS.includes(lifecycleRule.action)) {
      return res.json({
        subject,
        wouldCancel: [],
        matchedOn: [],
        warnings: [`Lifecycle action ${lifecycleRule.action} does not cancel pending rows`],
      });
    }

    if (!integrationId) {
      return res.json({
        subject,
        wouldCancel: [],
        matchedOn: [],
        warnings: ['Save the integration before previewing scheduled-row impact'],
      });
    }

    const integration = await data.getIntegration(integrationId);
    if (!integration || integration.orgId !== req.orgId) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }

    const matches = await data.findScheduledIntegrationsByMatch(req.orgId, {
      eventType,
      integrationConfigId: integrationId,
      subject,
      lifecycleRule,
      subjectExtraction: normalizeSubjectExtraction(validation.normalizedSubjectExtraction),
    });

    return res.json({
      subject,
      wouldCancel: (lifecycleRuleMatched ? matches : []).map((match) => ({
        id: match.scheduledId,
        integrationName: match.integrationName,
        scheduledFor: match.scheduledFor,
        status: match.status,
        matchedOn: match.matchedOn,
      })),
      matchedOn: lifecycleRuleMatched ? Array.from(new Set(matches.map((match) => match.matchedOn))) : [],
      warnings: [
        ...(subject.warnings || []),
        ...(!lifecycleRuleMatched ? ['Rule logic did not match the sample payload'] : []),
      ],
    });
  })
);

router.post(
  '/preview-condition',
  asyncHandler(async (req, res) => {
    const { eventType, integrationId, resourceType, subjectExtraction, conditionConfig, samplePayload } =
      req.body || {};

    if (!eventType || typeof eventType !== 'string') {
      return res.status(400).json({
        error: 'eventType is required',
        code: 'VALIDATION_ERROR',
      });
    }

    const validation = validateConditionConfig({
      deliveryMode: 'WAIT_FOR_CONDITION',
      resourceType,
      subjectExtraction,
      conditionConfig,
    });

    if (!validation.valid) {
      return res.status(400).json({
        error: validation.error,
        code: 'VALIDATION_ERROR',
      });
    }

    const conditionRule = findConditionRule(validation.normalizedConditionConfig, eventType);
    if (!conditionRule) {
      return res.status(400).json({
        error: `No condition rule configured for ${eventType}`,
        code: 'VALIDATION_ERROR',
      });
    }

    const conditionsMatch =
      conditionRule.ruleMode === 'SCRIPT'
        ? await evaluateRuleScript(conditionRule.script, {
            payload: samplePayload || {},
            eventType,
            context: {
              integrationId,
              action: conditionRule.action,
            },
          })
        : evaluateRuleConditions(conditionRule.conditions, samplePayload || {});

    const subject = await normalizeEventSubject(eventType, samplePayload || {}, {
      subjectType: resourceType || null,
      subjectExtraction: validation.normalizedSubjectExtraction,
    });

    if (!subject?.data) {
      return res.json({
        subject,
        action: conditionRule.action,
        wouldAffect: [],
        matchedOn: [],
        warnings: [
          ...(!conditionsMatch ? ['Rule conditions did not match the sample payload'] : []),
          'No subject keys were extracted from the sample payload',
        ],
      });
    }

    if (!ALLOWED_CONDITION_ACTIONS.includes(conditionRule.action)) {
      return res.json({
        subject,
        action: conditionRule.action,
        wouldAffect: [],
        matchedOn: [],
        warnings: [`Condition action ${conditionRule.action} is not supported`],
      });
    }

    if (!integrationId) {
      return res.json({
        subject,
        action: conditionRule.action,
        wouldAffect: [],
        matchedOn: [],
        warnings: ['Save the integration before previewing held delivery impact'],
      });
    }

    const integration = await data.getIntegration(integrationId);
    if (!integration || integration.orgId !== req.orgId) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }

    const matches = await data.findHeldOutboundDeliveriesByMatch(req.orgId, {
      eventType,
      integrationConfigId: integrationId,
      subject,
      conditionRule,
      conditionConfig: normalizeConditionConfig(validation.normalizedConditionConfig),
      subjectExtraction: normalizeSubjectExtraction(validation.normalizedSubjectExtraction),
    });

    return res.json({
      subject,
      action: conditionRule.action,
      wouldAffect: (conditionsMatch ? matches : []).map((match) => ({
        id: match.heldId,
        integrationName: match.integrationName,
        status: match.status,
        createdAt: match.createdAt,
        matchedOn: match.matchedOn,
        eventType: match.eventType,
      })),
      matchedOn: conditionsMatch ? Array.from(new Set(matches.map((match) => match.matchedOn))) : [],
      warnings: [
        ...(subject.warnings || []),
        ...(!conditionsMatch ? ['Rule conditions did not match the sample payload'] : []),
      ],
    });
  })
);

/**
 * Sends one test delivery for an integration and answers the request with the result.
 * recordLog receives each delivery-log entry; a draft test passes a no-op so nothing is stored.
 */
async function runIntegrationTest(req, res, integration, recordLog) {
  const incomingPayload = req.body?.payload || {
    sample: true,
    testMode: true,
    timestamp: new Date().toISOString(),
  };

  const start = Date.now();
  const isMultiAction = integration.actions && Array.isArray(integration.actions) && integration.actions.length > 0;

  // Every answer from this test, success or failure, says what the test was: a live send to the
  // partner, of the saved revision or of the unsaved settings, to this many of the destinations (issue #22).
  const declaration = declare({
    kind: 'live',
    target: integration.id ? revisionOf(integration) : 'unsaved',
    stepsRun: ['transformation', 'send'],
    omitted: ['stages'],
    networkEffects: 'live_partner',
    destinations: { tested: destinationCount(integration), total: destinationCount(integration) },
  });
  const sendJson = res.json.bind(res);
  res.json = (body) => sendJson(body && typeof body === 'object' && !Array.isArray(body) ? { ...body, declaration } : body);

  // Handle multi-action integrations
  if (isMultiAction) {
    const actionResults = [];

    for (const action of integration.actions) {
      const actionStart = Date.now();
      let actionStatus = 'FAILED';
      let actionResponseStatus = 500;
      let actionResponseBody = null;
      let actionError = null;
      let transformed = incomingPayload;

      try {
        // Validate action target URL
        const targetUrl = action.targetUrl || integration.targetUrl;
        if (!targetUrl) {
          throw new Error('No target URL specified for action');
        }

        const urlCheck = await validateTargetUrlForOrg(targetUrl, req.orgId);
        if (!urlCheck.valid) {
          throw new Error(urlCheck.reason);
        }

        // Apply action transformation (infer mode for legacy actions that omitted transformationMode)
        const hasActionTransformation = action.transformation && typeof action.transformation === 'object';
        const hasActionScript =
          typeof action.transformation?.script === 'string' && action.transformation.script.trim().length > 0;
        const actionTransformationMode =
          action.transformationMode || (hasActionTransformation ? (hasActionScript ? 'SCRIPT' : usesFieldMappings(action.transformation) ? 'SIMPLE' : 'NONE') : null);

        if (hasActionTransformation || actionTransformationMode) {
          const actionIntegration = {
            ...integration,
            transformation: hasActionTransformation ? action.transformation : integration.transformation,
            transformationMode: actionTransformationMode || integration.transformationMode,
          };
          transformed = await applyTransform(actionIntegration, incomingPayload, {
            eventType: integration.type,
            orgId: integration.orgId,
          });
        }

        // Execute action
        const controller = new AbortController();
        const timeout = integration.timeoutMs ?? config.worker?.timeoutMs ?? 10000;
        const timer = setTimeout(() => controller.abort(), timeout);

        const httpMethod = action.httpMethod || integration.httpMethod || 'POST';
        const headers = await buildAuthHeaders(integration, httpMethod, targetUrl, { freshToken: true });
        headers['Content-Type'] = 'application/json';

        if (integration.enableSigning && integration.signingSecrets && integration.signingSecrets.length > 0) {
          const messageId = `test_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
          const timestamp = Math.floor(Date.now() / 1000);
          Object.assign(
            headers,
            generateSignatureHeaders(integration.signingSecrets, messageId, timestamp, JSON.stringify(transformed))
          );
        }

        const resp = await requestFetchForOrg(targetUrl, {
          method: httpMethod,
          headers,
          body: JSON.stringify(transformed),
          signal: controller.signal,
        }, integration.orgId || req.orgId);

        clearTimeout(timer);
        actionResponseStatus = resp.status;

        try {
          const text = await resp.text();
          actionResponseBody = text.slice(0, 5000);
        } catch (err) {
          actionResponseBody = `Unable to read response: ${err.message}`;
        }

        if (resp.status >= 200 && resp.status < 300) {
          actionStatus = 'SUCCESS';
        } else if (resp.status >= 400 && resp.status < 500) {
          actionStatus = 'FAILED';
          actionError = `Client error: ${resp.status}`;
        } else {
          actionStatus = 'FAILED';
          actionError = `Server error: ${resp.status}`;
        }
      } catch (err) {
        actionError = err.message;
        actionStatus = 'FAILED';
      }

      actionResults.push({
        action: action.name,
        status: actionStatus,
        responseStatus: actionResponseStatus,
        responseBody: actionResponseBody,
        responseTimeMs: Date.now() - actionStart,
        errorMessage: actionError,
      });
    }

    const totalResponseTimeMs = Date.now() - start;
    const overallStatus = actionResults.every((r) => r.status === 'SUCCESS') ? 'SUCCESS' : 'FAILED';

    // Record log
    await recordLog({
      triggerType: 'TEST', // a console test: shown in logs, not counted as a real failure
      integrationConfigId: integration.id,
      integrationName: integration.name,
      eventType: integration.type,
      status: overallStatus,
      responseStatus: actionResults[0]?.responseStatus || 500,
      responseTimeMs: totalResponseTimeMs,
      attemptCount: 1,
      requestPayload: incomingPayload,
      actionResults,
    });

    return res.json({
      id: integration.id,
      status: overallStatus.toLowerCase(),
      deliveredAt: new Date().toISOString(),
      responseTimeMs: totalResponseTimeMs,
      actionResults,
    });
  }

  // Handle traditional single-action integrations
  // Validate target URL
  const urlCheck = await validateTargetUrlForOrg(integration.targetUrl, req.orgId);
  if (!urlCheck.valid) {
    return res.status(400).json({
      error: urlCheck.reason,
      code: 'TARGET_URL_INVALID',
    });
  }

  let transformed = incomingPayload;
  let errorMessage = null;
  let deliveryStatus = 'FAILED';
  let responseStatus = 500;
  let responseBody = null;

  // Step 1: Apply transformation
  try {
    transformed = await applyTransform(integration, incomingPayload, {
      eventType: integration.type,
      orgId: integration.orgId,
    });
  } catch (err) {
    errorMessage = `Transformation failed: ${err.message}`;
    log('warn', 'Test integration transformation failed', {
      id: integration.id,
      error: err.message,
    });

    // Record transformation failure
    await recordLog({
      triggerType: 'TEST', // a console test: shown in logs, not counted as a real failure
      integrationConfigId: integration.id,
      integrationName: integration.name,
      eventType: integration.type,
      status: 'FAILED',
      responseStatus: 500,
      responseTimeMs: Date.now() - start,
      attemptCount: 1,
      requestPayload: incomingPayload,
      errorMessage,
    });

    return res.status(400).json({
      id: integration.id,
      status: 'failed',
      error: errorMessage,
      responseStatus: 500,
    });
  }

  if (transformed === null || isTransformationSkipped(transformed)) {
    const skipReason = getTransformationSkipReason(transformed) || 'transformation returned null';
    const skipMessage = `Skipping delivery: ${skipReason}`;

    await recordLog({
      triggerType: 'TEST', // a console test: shown in logs, not counted as a real failure
      integrationConfigId: integration.id,
      integrationName: integration.name,
      eventType: integration.type,
      status: 'SKIPPED',
      responseStatus: 204,
      responseTimeMs: Date.now() - start,
      attemptCount: 1,
      requestPayload: null,
      errorMessage: skipMessage,
    });

    return res.json({
      id: integration.id,
      status: 'skipped',
      error: skipMessage,
      responseStatus: 204,
    });
  }

  // Step 2: Actually deliver the integration (like worker.js does)
  // Declared outside the try: the catch below names it in the timeout message.
  const timeout = integration.timeoutMs ?? config.worker?.timeoutMs ?? 10000;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    // Build headers with authentication
    const httpMethod = integration.httpMethod || 'POST';
    const headers = await buildAuthHeaders(integration, httpMethod, integration.targetUrl, { freshToken: true });
    headers['Content-Type'] = 'application/json';

    if (integration.enableSigning && integration.signingSecrets && integration.signingSecrets.length > 0) {
      const messageId = `test_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const timestamp = Math.floor(Date.now() / 1000);
      Object.assign(
        headers,
        generateSignatureHeaders(integration.signingSecrets, messageId, timestamp, JSON.stringify(transformed))
      );
    }

    // Make the actual HTTP request
    const resp = await requestFetchForOrg(integration.targetUrl, {
      method: httpMethod,
      headers,
      body: JSON.stringify(transformed),
      signal: controller.signal,
    }, integration.orgId || req.orgId);

    clearTimeout(timer);
    const responseTimeMs = Date.now() - start;
    const statusOk = resp.status >= 200 && resp.status < 300;

    // Read response body (limit to 5000 chars)
    try {
      const text = await resp.text();
      responseBody = text.slice(0, 5000);
    } catch (err) {
      responseBody = `Unable to read response: ${err.message}`;
    }

    // Determine status using same logic as worker
    if (statusOk) {
      deliveryStatus = 'SUCCESS';
      errorMessage = null;
    } else if (resp.status >= 500) {
      deliveryStatus = 'FAILED'; // For tests, don't retry
      errorMessage = `Server error: ${resp.status}`;
    } else if (resp.status === 429) {
      deliveryStatus = 'FAILED'; // For tests, don't retry
      errorMessage = 'Rate limited';
    } else if (resp.status >= 400 && resp.status < 500) {
      deliveryStatus = 'FAILED';
      errorMessage = `Client error: ${resp.status}`;
    }

    responseStatus = resp.status;

    // Record the actual delivery result
    await recordLog({
      triggerType: 'TEST', // a console test: shown in logs, not counted as a real failure
      integrationConfigId: integration.id,
      integrationName: integration.name,
      eventType: integration.type,
      status: deliveryStatus,
      responseStatus,
      responseBody,
      responseTimeMs,
      attemptCount: 1,
      requestPayload: transformed,
      errorMessage,
    });

    log('info', 'Test integration delivered', {
      id: integration.id,
      orgId: req.orgId,
      status: deliveryStatus,
      responseStatus,
      responseTimeMs,
    });

    return res.json({
      id: integration.id,
      status: deliveryStatus.toLowerCase(),
      deliveredAt: new Date().toISOString(),
      responseStatus,
      responseBody,
      responseTimeMs,
      errorMessage,
    });
  } catch (err) {
    // Handle network errors, timeouts, etc.
    const responseTimeMs = Date.now() - start;
    errorMessage = err.name === 'AbortError' ? `Request timeout after ${timeout}ms` : err.message;

    await recordLog({
      triggerType: 'TEST', // a console test: shown in logs, not counted as a real failure
      integrationConfigId: integration.id,
      integrationName: integration.name,
      eventType: integration.type,
      status: 'FAILED',
      responseStatus: 500,
      responseTimeMs,
      attemptCount: 1,
      requestPayload: transformed,
      errorMessage,
    });

    log('error', 'Test integration delivery failed', {
      id: integration.id,
      error: err.message,
    });

    // A destination the security policy blocks is the user's to fix, not a server fault: answer at once,
    // in plain words, with the switch for test installs.
    if (/^Destination not allowed/.test(String(err.message || ''))) {
      let blockedHost = '';
      try {
        blockedHost = new URL(String(integration.targetUrl || '')).hostname;
      } catch (_error) {
        blockedHost = '';
      }
      return res.status(400).json({
        id: integration.id,
        status: 'failed',
        code: 'DESTINATION_NOT_ALLOWED',
        error: `${errorMessage}. Private and internal addresses are blocked to protect your network. If this service is yours, add its host${blockedHost ? ` (${blockedHost})` : ''} to the internal network allowlist in Instance settings → Security & access, or use a public URL.`,
        responseTimeMs,
      });
    }

    return res.status(500).json({
      id: integration.id,
      status: 'failed',
      error: errorMessage,
      responseStatus: 500,
      responseTimeMs,
    });
  }
}

router.post(
  '/:id/test',
  asyncHandler(async (req, res) => {
    const integration = await data.getIntegration(req.params.id);
    if (!integration || integration.orgId !== req.orgId) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }
    return runIntegrationTest(req, res, integration, (entry) => data.recordLog(req.orgId, entry));
  })
);

// Test unsaved settings (the guided create screen's "Send a test"). Nothing is stored: no integration,
// no delivery log, no audit entry.
router.post(
  '/test-draft',
  assertPortalNotReadOnly,
  asyncHandler(async (req, res) => {
    if (config.sending?.paused) return sendingPausedResponse(res);
    const draft = { ...(req.body?.integration || {}) };
    if (draft.type && !draft.eventType) draft.eventType = draft.type;
    else if (draft.eventType && !draft.type) draft.type = draft.eventType;
    const contract = normalizeCreatePayload(draft);
    if (!contract.ok) {
      return res.status(400).json({ error: contract.error, code: contract.code, fields: contract.fields });
    }
    const settings = contract.legacy;
    if (settings.transformationMode === 'SCRIPT' && settings.transformation?.script && !validateScript(settings.transformation.script)) {
      return res.status(400).json({ error: `Invalid transformation script${scriptMistake(settings.transformation.script)}`, code: 'SCRIPT_INVALID' });
    }
    const integration = { ...settings, id: null, orgId: req.orgId, type: settings.type || settings.eventType, enableSigning: false };
    return runIntegrationTest(req, res, integration, async () => {});
  })
);

// Try a delivery follow-up script against a sample response (nothing is stored).
router.post(
  '/:id/test-follow-up',
  asyncHandler(async (req, res) => {
    if (config.sending?.paused) return sendingPausedResponse(res);
    const { script, response, statusCode } = req.body || {};
    const scriptError = validateDeliveryFollowUp({ enabled: true, script });
    if (scriptError) {
      return res.status(400).json({ error: scriptError, code: 'VALIDATION_ERROR' });
    }

    // A saved integration supplies its auth headers; a new one (id='new') has none yet.
    let integration = null;
    if (req.params.id !== 'new') {
      integration = await data.getIntegration(req.params.id);
      if (!integration || integration.orgId !== req.orgId) {
        return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
      }
    }

    const result = await testFollowUpScript({
      integration,
      script,
      delivery: { statusCode: Number.isInteger(statusCode) ? statusCode : 200, response: response === undefined ? null : response },
    });
    res.json(result);
  })
);

// Test scheduling script (dry-run)
router.post(
  '/:id/test-schedule',
  asyncHandler(async (req, res) => {
    if (config.sending?.paused) return sendingPausedResponse(res);
    // Accept script, deliveryMode, eventType, and payload from request body for testing unsaved changes
    const {
      script: requestScript,
      deliveryMode: requestDeliveryMode,
      payload: requestPayload,
      eventType: requestEventType,
    } = req.body || {};

    // For existing integrations, fetch from database; for new integrations (id='new'), skip DB fetch
    let integration = null;
    if (req.params.id !== 'new') {
      integration = await data.getIntegration(req.params.id);
      const integrationOrgId = integration?.orgId;
      if (!integration || integrationOrgId !== req.orgId) {
        return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
      }
    }

    // What this test is: the scheduling script only, run on a sample, nothing sent or scheduled (issue #22).
    // A script in the request is what is on screen, saved or not; otherwise it is the saved revision.
    const declaration = declare({
      kind: 'simulation',
      target: requestScript || !integration ? 'unsaved' : revisionOf(integration),
      stepsRun: ['scheduling script'],
      omitted: ['sending the delivery', 'creating a schedule'],
      networkEffects: 'none',
    });
    const sendJson = res.json.bind(res);
    res.json = (body) => sendJson(body && typeof body === 'object' && !Array.isArray(body) ? { ...body, declaration } : body);

    // Use request body values if provided, otherwise fall back to saved integration config
    const deliveryMode = normalizeDeliveryMode(requestDeliveryMode || integration?.deliveryMode);
    const script = requestScript || integration?.schedulingConfig?.script;
    const eventType = requestEventType || integration?.eventType;

    // Check if we have a valid delivery mode
    if (!deliveryMode || deliveryMode === 'IMMEDIATE' || deliveryMode === 'WAIT_FOR_CONDITION') {
      return res.status(400).json({
        error: 'Integration is not configured for scheduling',
        code: 'NOT_SCHEDULED',
        message: 'deliveryMode must be DELAYED or RECURRING to test scheduling script',
      });
    }

    // Check if we have a script
    if (!script) {
      return res.status(400).json({
        error: 'No scheduling script configured',
        code: 'MISSING_SCRIPT',
        message: 'schedulingConfig.script is required for DELAYED/RECURRING integrations',
      });
    }

    // Get sample payload: custom > event-specific > generic fallback
    let samplePayload = requestPayload;

    if (!samplePayload && eventType) {
      // Try to get event-specific sample payload from event_types collection
      const eventTypeSample = await data.getEventTypeSamplePayload(eventType);
      if (eventTypeSample) {
        samplePayload = {
          ...eventTypeSample,
          sample: true,
          testMode: true,
          timestamp: eventTypeSample.timestamp || new Date().toISOString(),
          createdAt: eventTypeSample.createdAt || new Date().toISOString(),
        };
        log('info', 'Using event-specific sample payload for scheduling test', { eventType });
      }
    }

    // Fallback to generic appointment-based sample if no event-specific sample found
    if (!samplePayload) {
      samplePayload = {
        sample: true,
        testMode: true,
        timestamp: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        arrivedAt: new Date().toISOString(),
        // Generic appointment data (for templates when event type is unknown)
        appt: {
          apptDate: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().split('T')[0], // 3 days from now
          fromDate: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
          apptTime: '14:00:00',
          fromTime: '14:00:00',
          patientName: 'Test Patient',
          reasonForVisit: 'new consult',
        },
        patient: {
          fullName: 'Test Patient',
          phone: '9876543210',
          uhid: 'TEST_UHID_001',
        },
        appointmentDateTime: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
      };
      log('debug', 'Using generic appointment sample payload for scheduling test', { eventType });
    }

    try {
      const start = Date.now();

      // Execute scheduling script
      const scheduleResult = await executeSchedulingScript(script, samplePayload, {
        eventType: integration?.eventType || 'TEST_EVENT',
        orgId: integration?.orgId || req.orgId,
        __KEEP_integrationConfig__: integration || { name: 'Test Integration' },
      });

      const executionTime = Date.now() - start;

      // Validate and format result based on delivery mode
      if (deliveryMode === 'DELAYED') {
        // DELAYED mode: result should be a Unix timestamp
        if (typeof scheduleResult !== 'number') {
          return res.status(400).json({
            error: 'Invalid scheduling script result',
            code: 'INVALID_RESULT',
            message: 'DELAYED mode script must return a number (Unix timestamp in milliseconds)',
            result: scheduleResult,
            resultType: typeof scheduleResult,
          });
        }

        const scheduledDate = new Date(scheduleResult);
        const now = new Date();
        const delayMs = scheduleResult - now.getTime();
        const delayHours = Math.floor(delayMs / (1000 * 60 * 60));
        const delayMinutes = Math.floor((delayMs % (1000 * 60 * 60)) / (1000 * 60));

        return res.json({
          success: true,
          deliveryMode: 'DELAYED',
          result: {
            timestamp: scheduleResult,
            scheduledFor: scheduledDate.toISOString(),
            delayFromNow: `${delayHours}h ${delayMinutes}m`,
            delayMs: delayMs,
            isPastDue: delayMs < 0,
          },
          executionTimeMs: executionTime,
          samplePayload,
        });
      } else if (deliveryMode === 'RECURRING') {
        // RECURRING mode: result should be a config object
        if (typeof scheduleResult !== 'object' || scheduleResult === null) {
          return res.status(400).json({
            error: 'Invalid scheduling script result',
            code: 'INVALID_RESULT',
            message:
              'RECURRING mode script must return an object with firstOccurrence, intervalMs, and maxOccurrences/endDate',
            result: scheduleResult,
            resultType: typeof scheduleResult,
          });
        }

        // Validate recurring config
        try {
          validateRecurringConfig(scheduleResult);
        } catch (validationErr) {
          return res.status(400).json({
            error: 'Invalid recurring configuration',
            code: 'INVALID_CONFIG',
            message: validationErr.message,
            result: scheduleResult,
          });
        }

        const firstOccurrence = new Date(scheduleResult.firstOccurrence);
        const intervalHours = Math.floor(scheduleResult.intervalMs / (1000 * 60 * 60));
        const intervalMinutes = Math.floor((scheduleResult.intervalMs % (1000 * 60 * 60)) / (1000 * 60));

        // Calculate sample occurrences
        const sampleOccurrences = [];
        for (let i = 1; i <= Math.min(5, scheduleResult.maxOccurrences || 5); i++) {
          const occurrenceTime = scheduleResult.firstOccurrence + scheduleResult.intervalMs * (i - 1);
          sampleOccurrences.push({
            occurrence: i,
            scheduledFor: new Date(occurrenceTime).toISOString(),
          });
        }

        return res.json({
          success: true,
          deliveryMode: 'RECURRING',
          result: {
            firstOccurrence: scheduleResult.firstOccurrence,
            firstOccurrenceDate: firstOccurrence.toISOString(),
            intervalMs: scheduleResult.intervalMs,
            intervalHuman: `${intervalHours}h ${intervalMinutes}m`,
            maxOccurrences: scheduleResult.maxOccurrences,
            endDate: scheduleResult.endDate,
            endDateFormatted: scheduleResult.endDate ? new Date(scheduleResult.endDate).toISOString() : null,
            totalOccurrences: scheduleResult.maxOccurrences || 'Until endDate',
            sampleOccurrences,
          },
          executionTimeMs: executionTime,
          samplePayload,
        });
      }
    } catch (err) {
      log('error', 'Scheduling script test failed', {
        integrationId: integration?.id || 'new',
        error: err.message,
        stack: err.stack,
      });

      return res.status(500).json({
        success: false,
        error: 'Scheduling script execution failed',
        code: 'EXECUTION_ERROR',
        message: err.message,
        deliveryMode: deliveryMode,
      });
    }
  })
);

// Integration signing: Rotate secret (zero-downtime)
router.post(
  '/:id/signing/rotate',
  asyncHandler(async (req, res) => {
    const integration = await data.getIntegration(req.params.id);
    if (!integration || integration.orgId !== req.orgId) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }

    // Generate new secret
    const newSecret = generateSigningSecret();
    const currentSecrets = integration.signingSecrets || [];

    // Add new secret to the array (keep old ones for zero-downtime rotation)
    const updatedSecrets = [newSecret, ...currentSecrets].slice(0, 3); // Max 3 secrets

    // Update integration with new secret
    await data.updateIntegration(req.orgId, req.params.id, {
      signingSecret: newSecret, // New primary secret
      signingSecrets: updatedSecrets, // All active secrets
    });

    log('info', 'Integration signing secret rotated', {
      integrationId: req.params.id,
      integrationName: integration.name,
      secretCount: updatedSecrets.length,
    });

    await auditIntegration.secretRotated(req, req.params.id);
    res.json({
      message: 'New signing secret generated successfully',
      newSecret,
      signingSecrets: updatedSecrets,
    });
  })
);

// Integration signing: Remove old secret
router.post(
  '/:id/signing/remove',
  asyncHandler(async (req, res) => {
    const { secret } = req.body;

    if (!secret) {
      return res.status(400).json({ error: 'secret is required', code: 'VALIDATION_ERROR' });
    }

    const integration = await data.getIntegration(req.params.id);
    const integrationOrgId = integration?.orgId;
    if (!integration || integrationOrgId !== req.orgId) {
      return res.status(404).json({ error: 'Integration not found', code: 'NOT_FOUND' });
    }

    const currentSecrets = integration.signingSecrets || [];

    // Cannot remove the primary secret
    if (secret === integration.signingSecret) {
      return res.status(400).json({
        error: 'Cannot remove the primary signing secret',
        code: 'VALIDATION_ERROR',
      });
    }

    // Cannot remove if it's the only secret
    if (currentSecrets.length <= 1) {
      return res.status(400).json({
        error: 'Cannot remove the last signing secret',
        code: 'VALIDATION_ERROR',
      });
    }

    // Remove the secret from the array
    const updatedSecrets = currentSecrets.filter((s) => s !== secret);

    // Update integration
    await data.updateIntegration(req.orgId, req.params.id, {
      signingSecrets: updatedSecrets,
    });

    log('info', 'Integration signing secret removed', {
      integrationId: req.params.id,
      integrationName: integration.name,
      secretCount: updatedSecrets.length,
    });

    await auditIntegration.secretRemoved(req, req.params.id);
    res.json({
      message: 'Signing secret removed successfully',
      signingSecrets: updatedSecrets,
    });
  })
);

module.exports = router;
