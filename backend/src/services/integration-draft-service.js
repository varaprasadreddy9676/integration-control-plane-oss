'use strict';

/**
 * Drafts on revisions service (issue #32):
 *   - validateCandidate
 *   - simulateDraft (no live HTTP, no stored delivery logs, declaration kind='simulation')
 *   - reviewDraft (changed fields, affected destinations, destination changes, pending work, permissions, validation)
 *   - publishDraft (CAS on live pointer, goes through normal save path so destination ids reconcile, rollback on failure)
 *   - rebaseDraft (reload live keeping non-sensitive edits, resetting stale checks)
 */

const mongodb = require('../mongodb');
const config = require('../config');
const integrations = require('../data/integrations');
const revisions = require('../data/integration-revisions');
const drafts = require('../data/integration-drafts');
const { validateTargetUrl } = require('../utils/url-check');
const { getOrgDestinationPolicy } = require('../services/destination-http-client');
const { validateScript, scriptMistake, applyTransform } = require('../services/transformer');
const { validatePreDeliveryChecks } = require('../services/pre-delivery-checks');
const { validateResponseRules } = require('../services/response-rules');
const { validateDeliveryFollowUp } = require('../services/delivery-follow-up-config');
const { validateLookupConfigs } = require('../services/lookup-validator');
const { validateLifecycleConfig } = require('../services/lifecycle-config');
const { validateConditionConfig } = require('../services/condition-config');
const { containsSecretMask, maskIntegrationSecrets } = require('../utils/integration-secrets');
const { userHasPermission } = require('../rbac/permissions');
const { changesStages, stageFieldsForUpdate } = require('../stages/integration-config');
const { saveImpact } = require('../stages/save-impact');
const { normalizeStage } = require('../stages/config');
const stageStore = require('../stages/store');
const stageJobs = require('../stages/store/jobs');
const { compareRevision, stubRequest } = require('../services/integration-shadow');
const { executeDeps } = require('../stages/executor');
const { declare, destinationCount } = require('../utils/test-declaration');
const { currentActor } = require('../utils/request-context');
const cron = require('node-cron');
const { computeNextRuns } = require('../utils/schedule-runs');
const { getSecret, setSecret, deleteSecret } = require('./gateway-secrets');
const { normalizeDependencies, validateDependencies } = require('./node-script-runner');
const { findJobProblem } = require('./scheduled-job-guard');
const { getScheduledJobWorker } = require('../processor/scheduled-job-worker');

const SCHEDULED_DIRECTIONS = new Set(['SCHEDULED', 'SCRIPT_JOB']);
const editPermissionFor = (direction) => (SCHEDULED_DIRECTIONS.has(direction) ? 'scheduled:edit' : 'integration:edit');

function draftFingerprintDoc(candidate, draft) {
  if (!draft || !Array.isArray(draft.draftEnvVars) || draft.draftEnvVars.length === 0) {
    return candidate;
  }
  return { ...candidate, _draftEnvVars: draft.draftEnvVars };
}

function classifyWithEnvVars(baseDoc, candidate, draft) {
  const direction = String(candidate?.direction || baseDoc?.direction || '').toUpperCase();
  const baseClassification = drafts.classifyChanges(
    baseDoc,
    direction === 'SCRIPT_JOB'
      ? { ...candidate, environmentVariables: baseDoc?.environmentVariables }
      : candidate
  );
  const draftEnvVars = Array.isArray(draft?.draftEnvVars) ? draft.draftEnvVars : [];
  if (draftEnvVars.length === 0) return baseClassification;
  const envFields = draftEnvVars.map((e) => `environmentVariables.${e.key}`);
  return {
    ...baseClassification,
    changeKind: 'behaviour',
    requiresSimulation: true,
    changedFields: [...new Set([...baseClassification.changedFields, ...envFields])],
  };
}

async function validateTargetUrlForOrg(targetUrl, orgId) {
  const policy = await getOrgDestinationPolicy(orgId);
  return validateTargetUrl(targetUrl, { ...config.security, allowHosts: policy.allowHosts });
}

function checkPermissions(user, existing, candidate) {
  if (!user) return { ok: true, missing: [] }; // internal service calls without req.user
  const missing = [];
  const editPerm = editPermissionFor(candidate.direction || existing.direction);
  if (!userHasPermission(user, editPerm)) {
    missing.push(editPerm);
  }
  if (changesStages(candidate, existing) && !userHasPermission(user, 'stages:edit')) {
    missing.push('stages:edit');
  }
  return { ok: missing.length === 0, missing };
}

async function validateCandidate(orgId, candidate, { existing, user } = {}) {
  const errors = [];
  const addError = (path, message, code = 'VALIDATION_ERROR') => errors.push({ path, message, code });

  if (containsSecretMask(candidate)) {
    addError('secrets', 'A hidden value could not be matched to the stored one. Enter the full value again.', 'MASKED_VALUE_UNMATCHED');
  }

  if (!candidate.name || !String(candidate.name).trim()) {
    addError('name', 'Integration name is required');
  }

  const direction = String(candidate.direction || existing?.direction || 'OUTBOUND').toUpperCase();

  if (direction === 'INBOUND') {
    if (!candidate.type || !String(candidate.type).trim()) {
      addError('type', 'Inbound integration type is required');
    } else {
      const db = await mongodb.getDbSafe();
      const existingId = existing?._id || candidate._id;
      const duplicate = await db.collection('integration_configs').findOne({
        orgId,
        direction: 'INBOUND',
        type: candidate.type,
        ...(existingId ? { _id: { $ne: existingId } } : {}),
      });
      if (duplicate) {
        addError('type', `Inbound integration with type '${candidate.type}' already exists for this organization`, 'DUPLICATE_TYPE');
      }
    }
    const isCommunication = String(candidate.actionType || '').toUpperCase() === 'COMMUNICATION';
    if (!isCommunication && candidate.targetUrl) {
      const urlCheck = await validateTargetUrlForOrg(candidate.targetUrl, orgId);
      if (!urlCheck.valid) addError('targetUrl', urlCheck.reason, 'TARGET_URL_INVALID');
    }
    if (candidate.requestTransformation?.mode === 'SCRIPT' && candidate.requestTransformation?.script && !validateScript(candidate.requestTransformation.script)) {
      addError('requestTransformation.script', `Invalid request transformation script${scriptMistake(candidate.requestTransformation.script)}`, 'SCRIPT_INVALID');
    }
    if (candidate.responseTransformation?.mode === 'SCRIPT' && candidate.responseTransformation?.script && !validateScript(candidate.responseTransformation.script)) {
      addError('responseTransformation.script', `Invalid response transformation script${scriptMistake(candidate.responseTransformation.script)}`, 'SCRIPT_INVALID');
    }
  } else if (SCHEDULED_DIRECTIONS.has(direction)) {
    const schedule = candidate.schedule;
    if (schedule?.type === 'CRON') {
      if (!schedule.expression || !cron.validate(String(schedule.expression))) {
        addError('schedule.expression', 'Invalid cron expression', 'CRON_INVALID');
      }
    } else if (schedule?.type === 'INTERVAL') {
      const intervalMs = Number(schedule.intervalMs);
      if (!Number.isFinite(intervalMs) || intervalMs < 60000) {
        addError('schedule.intervalMs', 'Interval must be at least 60000ms (1 minute)', 'INTERVAL_INVALID');
      }
    }
    if (direction === 'SCRIPT_JOB') {
      const runtime = candidate.runtime || existing?.runtime || 'VM_SANDBOX';
      if (runtime === 'NODE_PROCESS' && !config.security?.allowNodeProcessJobs) {
        addError('runtime', 'NODE_PROCESS scheduled jobs are disabled on this server', 'RUNTIME_DISABLED');
      }
      if (runtime === 'NODE_PROCESS' && candidate.dependencies !== undefined) {
        const depCheck = validateDependencies(normalizeDependencies(candidate.dependencies));
        if (depCheck && depCheck.valid === false) {
          addError('dependencies', (depCheck.errors || []).join(', ') || 'Invalid dependencies', 'DEPENDENCIES_INVALID');
        }
      }
    } else {
      const destType = candidate.destination?.type || 'HTTP_API';
      if (destType === 'HTTP_API' && candidate.targetUrl) {
        const urlCheck = await validateTargetUrlForOrg(candidate.targetUrl, orgId);
        if (!urlCheck.valid) addError('targetUrl', urlCheck.reason, 'TARGET_URL_INVALID');
      }
    }
  }

  const actions = Array.isArray(candidate.actions) ? candidate.actions : [];
  const isMultiAction = actions.length > 0;

  if (direction === 'OUTBOUND' && isMultiAction) {
    for (let i = 0; i < actions.length; i += 1) {
      const action = actions[i] || {};
      if (!action.name || !String(action.name).trim()) {
        addError(`actions[${i}].name`, `Action ${i + 1}: Name is required`);
      }
      const kind = action.kind || 'HTTP';
      if (kind === 'HL7_MLLP') {
        const host = String(action.hl7Config?.host || '').trim();
        const port = Number(action.hl7Config?.port);
        if (!host) addError(`actions[${i}].hl7Config.host`, `Action ${i + 1}: MLLP host is required`);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          addError(`actions[${i}].hl7Config.port`, `Action ${i + 1}: MLLP port must be between 1 and 65535`);
        }
      } else if (action.targetUrl) {
        const urlCheck = await validateTargetUrlForOrg(action.targetUrl, orgId);
        if (!urlCheck.valid) {
          addError(`actions[${i}].targetUrl`, urlCheck.reason, 'TARGET_URL_INVALID');
        }
      } else if (!action.providerRef?.providerKey) {
        addError(`actions[${i}].targetUrl`, `Action ${i + 1}: Target URL is required`, 'TARGET_URL_INVALID');
      }
      if (action.transformationMode === 'SCRIPT' && action.transformation?.script && !validateScript(action.transformation.script)) {
        addError(`actions[${i}].transformation.script`, `Action ${i + 1}: Invalid transformation script${scriptMistake(action.transformation.script)}`, 'SCRIPT_INVALID');
      }
      const actionCheckErr = validatePreDeliveryChecks(action.preDeliveryChecks);
      if (actionCheckErr) addError(`actions[${i}].preDeliveryChecks`, actionCheckErr);
      for (const problem of validateResponseRules(action.responseRules)) {
        addError(`actions[${i}].responseRules`, problem);
      }
    }
  } else if (direction === 'OUTBOUND') {
    if (candidate.targetUrl) {
      const urlCheck = await validateTargetUrlForOrg(candidate.targetUrl, orgId);
      if (!urlCheck.valid) {
        addError('targetUrl', urlCheck.reason, 'TARGET_URL_INVALID');
      }
    } else {
      addError('targetUrl', 'Target URL is required', 'TARGET_URL_INVALID');
    }
  }

  if (candidate.transformationMode === 'SCRIPT' && candidate.transformation?.script) {
    if (!validateScript(candidate.transformation.script)) {
      addError('transformation.script', `Invalid transformation script${scriptMistake(candidate.transformation.script)}`, 'SCRIPT_INVALID');
    }
  }

  if (candidate.timeoutMs !== undefined && candidate.timeoutMs !== null) {
    const t = Number(candidate.timeoutMs);
    if (!Number.isFinite(t) || t < 500 || t > 60000) {
      addError('timeoutMs', 'Timeout must be between 500 and 60000 ms');
    }
  }
  if (candidate.retryCount !== undefined && candidate.retryCount !== null) {
    const r = Number(candidate.retryCount);
    if (!Number.isFinite(r) || r < 0 || r > 10) {
      addError('retryCount', 'Retry count must be between 0 and 10');
    }
  }

  const preCheckErr = validatePreDeliveryChecks(candidate.preDeliveryChecks);
  if (preCheckErr) addError('preDeliveryChecks', preCheckErr);

  for (const problem of validateResponseRules(candidate.responseRules)) {
    addError('responseRules', problem);
  }

  const followUpErr = validateDeliveryFollowUp(candidate.deliveryFollowUp);
  if (followUpErr) addError('deliveryFollowUp', followUpErr);

  if (Array.isArray(candidate.lookups) && candidate.lookups.length > 0) {
    try {
      validateLookupConfigs(candidate.lookups);
    } catch (err) {
      addError('lookups', `Invalid lookup configuration: ${err.message}`, 'LOOKUP_VALIDATION_ERROR');
    }
  }

  const lifecycleValidation = validateLifecycleConfig({
    resourceType: candidate.resourceType,
    subjectExtraction: candidate.subjectExtraction,
    lifecycleRules: candidate.lifecycleRules,
  });
  if (!lifecycleValidation.valid) addError('lifecycleRules', lifecycleValidation.error);

  const conditionValidation = validateConditionConfig({
    deliveryMode: candidate.deliveryMode,
    resourceType: candidate.resourceType,
    subjectExtraction: candidate.subjectExtraction,
    conditionConfig: candidate.conditionConfig,
  });
  if (!conditionValidation.valid) addError('conditionConfig', conditionValidation.error);

  if ((Array.isArray(candidate.stages) && candidate.stages.length > 0) || (isMultiAction && actions.some((a) => Array.isArray(a.stages) && a.stages.length > 0))) {
    try {
      await stageFieldsForUpdate(orgId, existing || candidate, {
        stages: candidate.stages,
        send: candidate.send,
        actions: candidate.actions,
        direction: candidate.direction,
        stageBudgetMs: candidate.stageBudgetMs,
      });
    } catch (err) {
      if (Array.isArray(err.details) && err.details.length > 0) {
        for (const detail of err.details) addError(detail.path || 'stages', detail.message);
      } else {
        addError('stages', err.message);
      }
    }
  }

  const permissions = checkPermissions(user, existing || candidate, candidate);
  if (SCHEDULED_DIRECTIONS.has(direction) && user) {
    const problem = await findJobProblem(candidate, { orgId, user, before: existing });
    if (problem?.statusCode === 403) {
      permissions.ok = false;
      permissions.missing.push('super admin');
    }
    if (problem) addError(problem.path, problem.message, problem.code);
  }
  return {
    valid: errors.length === 0,
    errors,
    permissions,
  };
}

async function resolveBaseAndCandidate(db, orgId, integrationId) {
  const { live, latestRev, liveRevision } = await drafts.resolveBaseForIntegration(db, orgId, integrationId);
  if (!live) throw Object.assign(new Error('Integration not found'), { statusCode: 404, code: 'NOT_FOUND' });

  const draft = await drafts.getDraft(orgId, integrationId);
  let baseDoc = live;
  if (draft && draft.baseRevision !== liveRevision) {
    const baseRevDoc = await revisions.getRevision(orgId, live._id, draft.baseRevision);
    if (baseRevDoc?.snapshot) {
      baseDoc = { ...live, ...baseRevDoc.snapshot };
    }
  }
  // Whose integration it is and what kind it is never come from the draft.
  const candidate = draft
    ? { ...drafts.applyDraft(baseDoc, draft), _id: live._id, orgId: live.orgId, direction: live.direction }
    : baseDoc;
  return { live, latestRev, liveRevision, draft, baseDoc, candidate };
}

async function getDraftState(orgId, integrationId) {
  const db = await mongodb.getDbSafe();
  const { live, liveRevision, draft, baseDoc, candidate } = await resolveBaseAndCandidate(db, orgId, integrationId);
  if (!draft) {
    return {
      integrationId: String(live._id),
      liveRevision,
      liveUpdatedAt: live.updatedAt ? new Date(live.updatedAt).toISOString() : null,
      draft: null,
    };
  }
  const classification = classifyWithEnvVars(baseDoc, candidate, draft);
  const fingerprint = await drafts.computeDraftFingerprint(orgId, draftFingerprintDoc(candidate, draft));
  return {
    integrationId: String(live._id),
    liveRevision,
    liveUpdatedAt: live.updatedAt ? new Date(live.updatedAt).toISOString() : null,
    draft: drafts.maskDraftForResponse(draft, baseDoc, { liveRevision, fingerprint, classification }),
  };
}

async function saveDraft(orgId, integrationId, options) {
  return drafts.saveDraft(orgId, integrationId, options);
}

async function discardDraft(orgId, integrationId, options) {
  return drafts.discardDraft(orgId, integrationId, options);
}

async function simulateDraft(orgId, integrationId, { sample, actor = currentActor(), user } = {}) {
  const db = await mongodb.getDbSafe();
  const { live, draft, baseDoc, candidate } = await resolveBaseAndCandidate(db, orgId, integrationId);
  const direction = String(candidate.direction || baseDoc.direction || 'OUTBOUND').toUpperCase();
  const fingerprint = await drafts.computeDraftFingerprint(orgId, draftFingerprintDoc(candidate, draft));
  const validation = await validateCandidate(orgId, candidate, { existing: baseDoc, user });
  const nextRuns = SCHEDULED_DIRECTIONS.has(direction) ? computeNextRuns(candidate.schedule, 3) : undefined;

  const totalDestinations = destinationCount(candidate);
  const buildDeclaration = (stepsRun) =>
    declare({
      kind: 'simulation',
      target: draft ? `draft:v${draft.baseRevision}` : `v${live.liveRevision || 1}`,
      stepsRun,
      stubbed: ['http requests'],
      omitted: ['sending the delivery', 'delivery logs'],
      networkEffects: 'none',
      destinations: totalDestinations > 1 ? { tested: totalDestinations, total: totalDestinations } : null,
    });

  const samplePayload = sample && typeof sample === 'object' ? sample : { sample: true, testMode: true };

  if (!validation.valid) {
    const check = {
      kind: 'simulation',
      status: 'failed',
      fingerprint,
      checkedAt: new Date().toISOString(),
      checkedBy: actor || null,
      summary: validation.errors[0]?.message || 'Validation failed',
      errors: validation.errors,
    };
    if (draft) await drafts.recordDraftCheck(orgId, integrationId, check);
    return {
      passed: false,
      status: 'failed',
      fingerprint,
      validation,
      check,
      declaration: buildDeclaration(['validation']),
    };
  }

  const stepsRun = ['validation'];
  const transformErrors = [];
  const transformPreview = [];

  if (Array.isArray(candidate.actions) && candidate.actions.length > 0) {
    stepsRun.push('transformation');
    for (const action of candidate.actions) {
      try {
        const actionIntegration = {
          ...candidate,
          transformation: action.transformation || candidate.transformation,
          transformationMode: action.transformationMode || candidate.transformationMode,
        };
        const out = await applyTransform(actionIntegration, samplePayload, {
          eventType: candidate.type || candidate.eventType,
          orgId,
        });
        transformPreview.push({ actionId: action.id || null, actionName: action.name, output: out });
      } catch (err) {
        transformErrors.push({ path: `actions.${action.id || action.name}`, message: err.message });
      }
    }
  } else if (direction === 'INBOUND') {
    stepsRun.push('request-transformation', 'response-transformation');
    try {
      const reqTransform = candidate.requestTransformation;
      const reqOut =
        reqTransform && reqTransform.mode && reqTransform.mode !== 'NONE'
          ? await applyTransform(
              { ...candidate, transformationMode: reqTransform.mode, transformation: reqTransform },
              samplePayload,
              { eventType: candidate.type, orgId }
            )
          : samplePayload;
      transformPreview.push({ actionId: null, actionName: 'Request mapping', output: reqOut });
    } catch (err) {
      transformErrors.push({ path: 'requestTransformation', message: err.message });
    }
  } else if (direction === 'SCRIPT_JOB') {
    stepsRun.push('schedule', 'dependencies');
  } else {
    stepsRun.push('transformation');
    try {
      const out = await applyTransform(candidate, samplePayload, {
        eventType: candidate.type || candidate.eventType,
        orgId,
      });
      transformPreview.push({ actionId: candidate.primaryActionId || null, actionName: candidate.name, output: out });
    } catch (err) {
      transformErrors.push({ path: 'transformation', message: err.message });
    }
  }

  if (transformErrors.length > 0) {
    const check = {
      kind: 'simulation',
      status: 'failed',
      fingerprint,
      checkedAt: new Date().toISOString(),
      checkedBy: actor || null,
      summary: transformErrors[0].message,
      errors: transformErrors,
    };
    if (draft) await drafts.recordDraftCheck(orgId, integrationId, check);
    return {
      passed: false,
      status: 'failed',
      fingerprint,
      validation,
      transformPreview,
      errors: transformErrors,
      check,
      declaration: buildDeclaration(stepsRun),
    };
  }

  let shadowComparison = null;
  const hasStages =
    (Array.isArray(candidate.stages) && candidate.stages.length > 0) ||
    (Array.isArray(candidate.actions) && candidate.actions.some((a) => Array.isArray(a.stages) && a.stages.length > 0));
  if (hasStages) {
    stepsRun.push('stages');
    shadowComparison = await compareRevision({
      orgId,
      integration: live,
      snapshot: candidate,
      sample: samplePayload,
      deps: { ...executeDeps(), request: stubRequest, admit: undefined },
    });
    if (shadowComparison.candidate?.outcome === 'failed') {
      const check = {
        kind: 'simulation',
        status: 'failed',
        fingerprint,
        checkedAt: new Date().toISOString(),
        checkedBy: actor || null,
        summary: 'Stage simulation ended in failed state',
        errors: [{ path: 'stages', message: 'One or more pipeline stages failed during simulation' }],
      };
      if (draft) await drafts.recordDraftCheck(orgId, integrationId, check);
      return {
        passed: false,
        status: 'failed',
        fingerprint,
        validation,
        transformPreview,
        shadowComparison,
        check,
        declaration: buildDeclaration(stepsRun),
      };
    }
  }

  const check = {
    kind: 'simulation',
    status: 'passed',
    fingerprint,
    checkedAt: new Date().toISOString(),
    checkedBy: actor || null,
    summary: 'Simulation passed with no live partner requests sent',
    errors: [],
  };
  if (draft) await drafts.recordDraftCheck(orgId, integrationId, check);

  return {
    passed: true,
    status: 'passed',
    fingerprint,
    validation,
    transformPreview,
    shadowComparison,
    ...(nextRuns ? { nextRuns } : {}),
    check,
    declaration: buildDeclaration(stepsRun),
  };
}

async function countPendingWork(db, orgId, live, candidate) {
  let stageImpact = {
    stages: [],
    totals: { keepOldVersion: 0, paused: 0, resumed: 0, cancelled: 0 },
  };
  try {
    const jobRows = await stageJobs.hashCounts(orgId, String(live._id));
    if (Array.isArray(jobRows) && jobRows.length > 0) {
      const hashOf = (stage) => stageStore.definitions.definitionHash(orgId, normalizeStage(stage));
      stageImpact = saveImpact(live, candidate, jobRows, hashOf);
    }
  } catch {
    // Stage jobs collection may not exist in unit tests without stages.
  }

  let queuedDeliveries = 0;
  try {
    if (typeof db.collection('execution_logs').countDocuments === 'function') {
      queuedDeliveries = await db.collection('execution_logs').countDocuments({
        orgId,
        integrationConfigId: String(live._id),
        status: { $in: ['PENDING', 'RETRYING'] },
      });
    }
  } catch {
    queuedDeliveries = 0;
  }

  return {
    stageJobs: stageImpact,
    queuedDeliveries,
    note:
      stageImpact.totals.keepOldVersion > 0 || queuedDeliveries > 0
        ? 'Pending work continues on its existing definition and cannot be recalled.'
        : 'No pending work is waiting on the previous definition.',
  };
}

async function reviewDraft(orgId, integrationId, { user } = {}) {
  const db = await mongodb.getDbSafe();
  const { live, liveRevision, draft, baseDoc, candidate } = await resolveBaseAndCandidate(db, orgId, integrationId);

  if (!draft) {
    return {
      integrationId: String(live._id),
      liveRevision,
      liveUpdatedAt: live.updatedAt ? new Date(live.updatedAt).toISOString() : null,
      draft: null,
      changedFields: [],
      changes: [],
      changeKind: 'none',
      requiresSimulation: false,
      affectedDestinations: [],
      destinationChanges: [],
      pendingWork: await countPendingWork(db, orgId, live, live),
      permissions: checkPermissions(user, live, live),
      validation: { valid: true, errors: [] },
      checks: { status: 'not_required', fingerprint: null, requiresSimulation: false, lastCheck: null },
      conflict: null,
      canPublish: false,
      blockingReasons: ['No draft changes to publish.'],
    };
  }

  const classification = classifyWithEnvVars(baseDoc, candidate, draft);
  const fingerprint = await drafts.computeDraftFingerprint(orgId, draftFingerprintDoc(candidate, draft));
  const validation = await validateCandidate(orgId, candidate, { existing: live, user });
  const destinationSummary = drafts.describeDestinationChanges(baseDoc, candidate);
  const pendingWork = await countPendingWork(db, orgId, live, candidate);
  const checkStatus = drafts.evaluateCheckStatus(draft, fingerprint, classification);

  const staleBase = draft.baseRevision !== liveRevision;
  const conflict = staleBase
    ? {
        staleBase: true,
        baseRevision: draft.baseRevision,
        liveRevision,
        threeWay: drafts.buildThreeWayDiff(
          revisions.toSnapshot(baseDoc),
          revisions.toSnapshot(live),
          revisions.toSnapshot(candidate)
        ),
      }
    : null;

  const blockingReasons = [];
  if (classification.changeKind === 'none') blockingReasons.push('No draft changes to publish.');
  if (staleBase) blockingReasons.push(`Live integration moved from v${draft.baseRevision} to v${liveRevision}. Reload and resolve before publishing.`);
  if (!validation.permissions.ok) blockingReasons.push(`Missing permission: ${validation.permissions.missing.join(', ')}`);
  if (!validation.valid) blockingReasons.push(validation.errors[0]?.message || 'Configuration validation failed.');
  if (checkStatus === 'failed') blockingReasons.push(draft.lastCheck?.summary || 'A failing check blocks publishing.');
  if (classification.requiresSimulation && checkStatus === 'untested') {
    blockingReasons.push('Run a simulation on this draft before publishing behaviour changes.');
  }
  if (classification.requiresSimulation && checkStatus === 'stale') {
    blockingReasons.push('The draft or its dependencies changed since the last simulation. Run simulation again.');
  }

  return {
    integrationId: String(live._id),
    liveRevision,
    liveUpdatedAt: live.updatedAt ? new Date(live.updatedAt).toISOString() : null,
    draft: drafts.maskDraftForResponse(draft, baseDoc, { liveRevision, fingerprint, classification }),
    changedFields: classification.changedFields,
    changes: classification.changes,
    changeKind: classification.changeKind,
    requiresSimulation: classification.requiresSimulation,
    affectedDestinations: destinationSummary.affectedDestinations,
    destinationChanges: destinationSummary.destinationChanges,
    pendingWork,
    permissions: validation.permissions,
    validation: { valid: validation.valid, errors: validation.errors },
    checks: {
      status: checkStatus,
      fingerprint,
      requiresSimulation: classification.requiresSimulation,
      lastCheck: draft.lastCheck || null,
    },
    conflict,
    canPublish: blockingReasons.length === 0,
    blockingReasons,
  };
}

function buildPublishConflict(baseDoc, live, candidate, baseRevision, liveRevision) {
  return {
    conflict: true,
    code: 'PUBLISH_CONFLICT',
    error: `The live integration changed from v${baseRevision} to v${liveRevision} while you were editing this draft.`,
    baseRevision,
    liveRevision,
    liveUpdatedAt: live.updatedAt ? new Date(live.updatedAt).toISOString() : null,
    threeWay: {
      baseRevision,
      liveRevision,
      ...drafts.buildThreeWayDiff(
        revisions.toSnapshot(baseDoc),
        revisions.toSnapshot(live),
        revisions.toSnapshot(candidate)
      ),
    },
  };
}

async function publishDraft(
  orgId,
  integrationId,
  { expectedRevision, expectedUpdatedAt, expectedDraftVersion, user, req = null, auditIntegration = null } = {}
) {
  const db = await mongodb.getDbSafe();
  const { live, liveRevision, draft, baseDoc, candidate } = await resolveBaseAndCandidate(db, orgId, integrationId);

  if (!draft) {
    throw Object.assign(new Error('No draft found to publish'), { statusCode: 400, code: 'NO_DRAFT' });
  }

  if (expectedDraftVersion !== undefined && expectedDraftVersion !== null && Number(expectedDraftVersion) !== draft.version) {
    return {
      conflict: true,
      code: 'DRAFT_CONFLICT',
      error: 'Another editor saved a newer version of this draft. Review the draft before publishing.',
    };
  }

  // Compare-and-set check on the live pointer
  if (draft.baseRevision !== liveRevision) {
    return buildPublishConflict(baseDoc, live, candidate, draft.baseRevision, liveRevision);
  }
  if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== liveRevision) {
    return buildPublishConflict(baseDoc, live, candidate, Number(expectedRevision), liveRevision);
  }
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== null) {
    const currentIso = live.updatedAt ? new Date(live.updatedAt).toISOString() : null;
    if (!currentIso || new Date(expectedUpdatedAt).toISOString() !== currentIso) {
      return buildPublishConflict(baseDoc, live, candidate, draft.baseRevision, liveRevision);
    }
  }

  const classification = classifyWithEnvVars(baseDoc, candidate, draft);
  if (classification.changeKind === 'none') {
    throw Object.assign(new Error('Draft has no changes to publish'), { statusCode: 400, code: 'NO_DRAFT_CHANGES' });
  }

  const validation = await validateCandidate(orgId, candidate, { existing: live, user });
  if (!validation.permissions.ok) {
    throw Object.assign(
      new Error(`You do not have permission to publish these changes (${validation.permissions.missing.join(', ')})`),
      { statusCode: 403, code: 'FORBIDDEN' }
    );
  }
  if (!validation.valid) {
    throw Object.assign(new Error(validation.errors[0]?.message || 'Validation failed'), {
      statusCode: 400,
      code: validation.errors[0]?.code || 'VALIDATION_ERROR',
      errors: validation.errors,
    });
  }

  const fingerprint = await drafts.computeDraftFingerprint(orgId, draftFingerprintDoc(candidate, draft));
  const checkStatus = drafts.evaluateCheckStatus(draft, fingerprint, classification);

  if (checkStatus === 'failed') {
    throw Object.assign(new Error(draft.lastCheck?.summary || 'A failing check blocks publishing.'), {
      statusCode: 422,
      code: 'CHECK_FAILED',
    });
  }
  if (classification.requiresSimulation) {
    if (checkStatus === 'untested') {
      throw Object.assign(new Error('Run a simulation on this draft before publishing behaviour changes.'), {
        statusCode: 422,
        code: 'SIMULATION_REQUIRED',
      });
    }
    if (checkStatus === 'stale') {
      throw Object.assign(new Error('The draft or a dependency changed since the last simulation. Run simulation again.'), {
        statusCode: 422,
        code: 'SIMULATION_STALE',
      });
    }
  }

  // Build save payload from candidate snapshot (normal save path reconciles destination IDs and stages).
  const direction = String(live.direction || '').toUpperCase();
  const savePatch = revisions.toSnapshot(candidate);
  const unsetPaths = [
    ...(Array.isArray(draft.clearedPaths) ? draft.clearedPaths : []),
    ...(Array.isArray(draft.clearedSecrets) ? draft.clearedSecrets : []),
  ];

  // For SCRIPT_JOB drafts, apply pending environment variable replacements/removals atomically on publish.
  const draftEnvVars = Array.isArray(draft.draftEnvVars) ? draft.draftEnvVars : [];
  if (direction === 'SCRIPT_JOB' && draftEnvVars.length > 0) {
    const existingRows = Array.isArray(live.environmentVariables) ? live.environmentVariables : [];
    const byKey = new Map(existingRows.map((row) => [String(row.key || '').trim().toUpperCase(), { ...row }]));
    const jobIdStr = String(live._id);
    const now = new Date();
    for (const entry of draftEnvVars) {
      const key = String(entry.key || '').trim().toUpperCase();
      if (!key) continue;
      const draftKey = drafts.draftEnvVarSecretKey(jobIdStr, key);
      const liveKey = byKey.get(key)?.secretKey || `script-job:${jobIdStr}:${key}`;
      if (entry.state === 'replaced') {
        const value = await getSecret(draftKey, orgId);
        if (value !== null) {
          await setSecret(liveKey, value, orgId);
          byKey.set(key, {
            key,
            secretKey: liveKey,
            hasValue: true,
            updatedAt: now,
            createdAt: byKey.get(key)?.createdAt || now,
          });
        }
      } else if (entry.state === 'removed') {
        await deleteSecret(liveKey, orgId).catch(() => null);
        byKey.delete(key);
      }
    }
    savePatch.environmentVariables = [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  }

  const updateResult = await integrations.updateIntegration(orgId, String(live._id), savePatch, {
    atomicCas: true,
    jobTargetsChecked: true, // validateCandidate above
    expectedUpdatedAt: live.updatedAt,
    expectedLiveRevision: live.liveRevision,
    unsetPaths,
    strictRevision: true,
    revisionSource: 'UPDATED',
  });

  if (updateResult?.conflict) {
    const freshLive = await db.collection('integration_configs').findOne({ _id: live._id, orgId });
    const freshRev = await revisions.latestRevision(db, live._id);
    return buildPublishConflict(
      baseDoc,
      freshLive || live,
      candidate,
      draft.baseRevision,
      freshRev ? freshRev.revision : liveRevision + 1
    );
  }

  const updated = updateResult.integration;
  const newRevision = updateResult.revision?.revision || updated?.liveRevision || liveRevision + 1;

  if (SCHEDULED_DIRECTIONS.has(direction)) {
    try {
      const worker = getScheduledJobWorker();
      if (updated?.isActive) worker.scheduleJob(updated);
      else worker.unscheduleJob(String(live._id));
    } catch {
      // Worker may not be initialized in isolated test contexts.
    }
  }

  await drafts.discardDraft(orgId, String(live._id));

  if (req && auditIntegration?.updated) {
    await auditIntegration.updated(
      req,
      String(live._id),
      { before: maskIntegrationSecrets(live), after: maskIntegrationSecrets(updated) },
      { operation: 'publish-draft', baseRevision: draft.baseRevision, newRevision }
    );
  }

  return {
    conflict: false,
    published: true,
    revision: newRevision,
    integration: maskIntegrationSecrets(updated),
  };
}

async function rebaseDraft(orgId, integrationId, { expectedDraftVersion, actor = currentActor() } = {}) {
  const db = await mongodb.getDbSafe();
  const { live, latestRev, liveRevision } = await drafts.resolveBaseForIntegration(db, orgId, integrationId);
  if (!live) throw Object.assign(new Error('Integration not found'), { statusCode: 404, code: 'NOT_FOUND' });

  const baseline = latestRev || (await revisions.ensureBaselineRevision(orgId, live._id));
  const currentLiveRev = baseline ? baseline.revision : liveRevision;
  const existing = await drafts.getDraft(orgId, integrationId);
  if (!existing) throw Object.assign(new Error('No draft found to reload'), { statusCode: 404, code: 'NOT_FOUND' });

  if (expectedDraftVersion !== undefined && expectedDraftVersion !== null && Number(expectedDraftVersion) !== existing.version) {
    return {
      conflict: true,
      code: 'DRAFT_CONFLICT',
      error: 'Another editor updated this draft before rebase.',
    };
  }

  const { patch: safePatch, droppedSensitivePaths } = drafts.stripSensitivePatchFields(existing.patch || {});
  const droppedEnvKeys = (Array.isArray(existing.draftEnvVars) ? existing.draftEnvVars : []).map(
    (entry) => `environmentVariables.${entry.key}`
  );
  if (droppedEnvKeys.length > 0) {
    await drafts.cleanupDraftEnvVarSecrets(orgId, String(live._id), existing.draftEnvVars);
  }
  const rebasedCandidate = drafts.applyDraft(live, { patch: safePatch, clearedPaths: existing.clearedPaths || [], clearedSecrets: [] });
  const classification = drafts.classifyChanges(live, rebasedCandidate);
  const fingerprint = await drafts.computeDraftFingerprint(orgId, rebasedCandidate);

  const nextDoc = {
    baseRevision: currentLiveRev,
    baseUpdatedAt: live.updatedAt || new Date(),
    version: existing.version + 1,
    lastSavedBy: actor || null,
    lastSavedAt: new Date(),
    patch: safePatch,
    clearedSecrets: [],
    draftEnvVars: [],
    changedFields: classification.changedFields,
    lastCheck: null, // invalidated on rebase
  };

  const updated = await db
    .collection(drafts.COLLECTION)
    .findOneAndUpdate(
      { _id: existing._id, version: existing.version },
      { $set: nextDoc },
      { returnDocument: 'after' }
    );
  const saved = updated?.value;
  if (!saved) {
    return {
      conflict: true,
      code: 'DRAFT_CONFLICT',
      error: 'Another editor updated this draft before rebase.',
    };
  }

  return {
    conflict: false,
    droppedSensitivePaths: [...droppedSensitivePaths, ...droppedEnvKeys],
    draft: drafts.maskDraftForResponse(saved, live, { liveRevision: currentLiveRev, fingerprint, classification }),
  };
}

module.exports = {
  getDraftState,
  saveDraft,
  discardDraft,
  validateCandidate,
  simulateDraft,
  reviewDraft,
  publishDraft,
  rebaseDraft,
};
