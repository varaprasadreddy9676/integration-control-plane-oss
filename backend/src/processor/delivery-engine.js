const { retryCountOrDefault } = require('../utils/retry-config');
const { fetch, AbortController, uuidv4 } = require('../utils/runtime');
const config = require('../config');
const { resolveActionDelay } = require('../utils/action-delay');
const data = require('../data');
const _mongodb = require('../mongodb');
const { log } = require('../logger');
const transformer = require('../services/transformer');
const { validateTargetUrl } = require('../utils/url-check');
const { requestFetchForOrg } = require('../services/destination-http-client');
const { buildAuthHeaders } = require('./auth-helper');
const { sendWithTokenRetry } = require('./token-cache');
const { resolveReplayCustomHeaders } = require('../utils/custom-headers');
const { generateSignatureHeaders } = require('../services/integration-signing');
const { withTimeout } = require('../utils/timeout');
const { createExecutionLogger } = require('../utils/execution-logger');
const { classifySendError } = require('./replay-outcome');
const { recordAttemptLog } = require('../utils/accepted-log');
const { normaliseLogRow, HL7_LOST_ACK_CODES } = require('../utils/delivery-outcome');
const { checkRateLimit } = require('../middleware/rate-limiter');
const dlqData = require('../data/dlq');
const { evaluateCondition } = require('./condition-evaluator');
const { generateCorrelationId, sleep, isTestEvent, safeRead } = require('../utils/event-utils');
const { applyTransform, applyResponseTransform } = transformer;
const getTransformationSkipReason = transformer.getTransformationSkipReason || (() => null);
const isTransformationSkipped = transformer.isTransformationSkipped || (() => false);
const hl7 = require('../services/hl7/codec');
const { sendMllpMessage } = require('../services/hl7/mllp-client');
const { checkBeforeDelivery } = require('../services/pre-delivery-checks');
const { scheduleFollowUp } = require('../services/delivery-follow-up');
const { createAttemptStages, NOOP: NO_STAGES } = require('../stages/attempt');
const { effectiveRedaction } = require('../stages/redaction');
const { headersObject, withQuery, afterHttpResponse } = require('../stages/send-helpers');
const { deliveryResponse } = require('../stages/delivery-shape');
const { preDeliveryDecision, responseDecision } = require('../stages/migration/legacy-decisions');

// Move dynamic require to top-level (was inside deliverSingleAction)
const adapterRegistry = require('../services/communication/adapter-registry');
const deliveryKeys = require('../data/delivery-keys');
const { evaluateResponseRules } = require('../services/response-rules');
const { isSenderRoutingEnabled, resolveSenderRoute } = require('../services/communication/sender-routing');
const { applyProviderRef } = require('../services/operation-templates');
const { enqueueActionsAsSteps } = require('../stages/action-steps');

/**
 * Returns true for SMTP/communication credential errors that will never
 * succeed on retry (wrong password, account locked, auth rejected).
 * These should be failed immediately — no DLQ, no retry.
 */
function isCredentialError(errMsg) {
  if (!errMsg) return false;
  const msg = errMsg.toLowerCase();
  return (
    msg.includes('invalid login') ||
    msg.includes('too many login attempts') ||
    msg.includes('username and password not accepted') ||
    msg.includes('authentication failed') ||
    msg.includes('authentication unsuccessful') ||
    msg.includes('authentication credentials invalid') ||
    msg.includes('535 ') || // SMTP 535: auth failed
    msg.includes('534 ') || // SMTP 534: auth required
    msg.includes('530 ') // SMTP 530: auth required
  );
}

// Where an action's message goes, and the method its log records, by kind of
// action: one definition for the send, its logs, its DLQ entries and its stages.
const hl7ConfigOf = (action, integration) =>
  action.hl7Config || action.mllpConfig || integration.hl7Config || integration.mllpConfig || {};

function linkAbortSignal(controller, signal) {
  if (!signal) return;
  if (signal.aborted) controller.abort();
  else signal.addEventListener('abort', () => controller.abort(), { once: true });
}

function mllpTargetOf(action, integration) {
  const hl7Config = hl7ConfigOf(action, integration);
  const host = String(hl7Config.host || '').trim();
  const port = Number(hl7Config.port);
  return host && Number.isInteger(port) ? `mllp://${host}:${port}` : 'mllp://unconfigured';
}

const communicationTargetOf = (action, provider = (action.communicationConfig || {}).provider) =>
  action.communicationConfig ? `${action.communicationConfig.channel}:${provider}` : 'unknown';

function authHeaderNames(integration, action = null) {
  const auth = integration?.outgoingAuthConfig || integration?.authConfig || {};
  const names = [...Object.keys(auth.headers || {}), ...Object.keys(action?.customHeaders || {})];
  for (const [key, value] of Object.entries(auth)) {
    if (/^(?:headerName|signatureHeader|signatureHeaderName|apiKeyHeader|apiKeyHeaderName|tokenHeader|tokenHeaderName|customHeader|customHeaderName)$/i.test(key) && typeof value === 'string') names.push(value);
  }
  return [...new Set(names)];
}

function loggedMethodOf(action, integration) {
  if (action.kind === 'COMMUNICATION' || action.kind === 'HL7_MLLP') return action.kind;
  return action.httpMethod || integration.httpMethod || 'POST';
}

function setDeliveryIdempotencyKey(headers, evt, traceId, actionIndex, isMultiAction = false) {
  const suppliedName = Object.keys(headers).find((name) => name.toLowerCase() === 'idempotency-key');
  if (suppliedName) return;
  const identity = evt.eventId || evt.id || traceId;
  headers['Idempotency-Key'] = String(isMultiAction && Number.isFinite(actionIndex) ? `${identity}:action:${actionIndex}` : identity);
}

function setDemoRunKey(headers, integration, evt) {
  if (!integration?.galleryExampleId) return;
  let target;
  try { target = new URL(integration.targetUrl); } catch (_error) { return; }
  if (target.hostname !== 'demo.invalid' || !/^\/demo-target\/(echo|flaky|slow)$/.test(target.pathname)) return;
  const key = evt.demoRunKey || evt.eventId || evt.id;
  if (key) headers['X-Demo-Run-Key'] = String(key);
}

async function resolveMultiActionDelayMs(orgId) {
  const defaultDelay = config.worker?.multiActionDelayMs ?? 0;

  if (!orgId) {
    return defaultDelay;
  }

  try {
    const uiConfig = await data.getUiConfigForEntity(orgId);
    const overrideDelay = uiConfig?.worker?.multiActionDelayMs;
    if (Number.isFinite(overrideDelay)) {
      return overrideDelay;
    }
  } catch (err) {
    log('warn', 'Failed to read ui_config for multi-action delay; using config.json value', {
      orgId,
      error: err.message,
    });
  }

  return defaultDelay;
}

// A dead-letter retry is scheduled by its dead letter only: what it logs is a finished
// attempt (never one the ordinary retry picks up), and a failure adds no second dead letter.
const dlqRetryLogRow = (row) => ({ ...row, status: row.status === 'RETRYING' ? 'FAILED' : row.status, shouldRetry: false });

function dlqRetryLogger(logger) {
  return Object.assign(Object.create(logger), {
    fail(error, details = {}) {
      return logger.fail.call(this, error, { ...details, createDLQ: false });
    },
    updateStatus(status) {
      return logger.updateStatus.call(this, status === 'retrying' ? 'failed' : status);
    },
  });
}

async function deliverSingleActionUnguarded(
  integration,
  action,
  evt,
  pollCount = 0,
  actionIndex = 0,
  correlationId = null,
  executionLogger = null,
  options = {}
) {
  const prefix = pollCount > 0 ? `[POLL #${pollCount}] ` : '';
  const traceId = correlationId || generateCorrelationId();
  const actionName = action.name || `Action ${actionIndex + 1}`;
  // The destination's permanent id: the action's own, or the integration's for a single send.
  const actionId = action.id || (!Array.isArray(integration.actions) || integration.actions.length === 0 ? integration.primaryActionId : null) || null;
  const start = Date.now();
  const attemptCount = (evt.attempt_count || 0) + 1;
  const isTest = isTestEvent(evt);
  const triggerType = options.triggerType || 'EVENT';
  let existingLogId = options.existingLogId || null;
  const manualReason = options.retryReason || options.reason || null;
  const orgId = evt.orgId || integration.orgId;

  let actionLeaseLogger = null;
  if (!existingLogId && String(integration.direction || 'OUTBOUND').toUpperCase() === 'OUTBOUND') {
    actionLeaseLogger = createExecutionLogger({
      traceId, direction: 'OUTBOUND', triggerType, integrationConfigId: integration.id,
      integrationName: `${integration.name} - ${actionName}`, eventType: evt.event_type,
      eventId: evt.eventId || evt.id || null, orgId, messageId: evt.eventId || evt.id || null,
      request: { url: action.targetUrl || integration.targetUrl, method: action.httpMethod || integration.httpMethod || 'POST', headers: {}, body: evt.payload },
      deliveryLeaseMs: Math.max(Number(config.worker?.inFlightRecoveryAfterMs) || 120_000, (Number(integration.timeoutMs) || Number(config.worker?.timeoutMs) || 10_000) + 30_000),
    });
    await actionLeaseLogger.start();
    existingLogId = actionLeaseLogger.executionLogId || null;
  }

  try {
  // Pipeline stages of this action (src/stages): the same hooks as a single
  // delivery, whatever the action sends. A no-op for actions without stages.
  // The redaction policy (organisation default + integration) applies to every
  // stage, cached per org so a delivery never waits on configuration.
  const redaction = await effectiveRedaction(orgId, integration);
  const stages = createAttemptStages({
    integration,
    actionIndex,
    evt,
    orgId,
    attempt: attemptCount,
    isTest,
    deliveryId: existingLogId,
    traceId,
    redaction,
  });
  const recordAttempt = async (attemptRow) => {
    const payload = options.fromDlqRetry ? dlqRetryLogRow(attemptRow) : attemptRow;
    const recordedId = await recordAttemptLog(orgId, await stages.decorate(normaliseLogRow(payload)));
    await stages.drain(recordedId);
    // Callers that run the action for someone else (the scheduler) read what was logged.
    if (options.onRecorded) options.onRecorded(payload);
    return recordedId;
  };

  // What every log of this action carries; each exit adds what is its own (status, answer, target...).
  const baseLog = {
    id: existingLogId,
    integrationConfigId: integration.id,
    integrationName: `${integration.name} - ${actionName}`,
    eventId: evt.eventId || evt.id || null,
    eventType: evt.event_type,
    direction: integration.direction || 'OUTBOUND',
    triggerType,
    actionName,
    actionIndex,
    actionId,
    _redactionAuthHeaders: authHeaderNames(integration, action),
    attemptCount,
    originalPayload: evt.payload,
    correlationId: traceId,
    traceId,
    ...(options.parentDeliveryId ? { parentDeliveryId: String(options.parentDeliveryId) } : {}),
    ...(options.parentTraceId ? { parentTraceId: String(options.parentTraceId) } : {}),
  };

  /** The partner has the message and something after that failed: never report it as failed, the caller would send it again. */
  const acceptedDespite = async (error, loggedId, row) => {
    log('error', 'Post-accept action processing failed; preserving accepted delivery outcome', {
      integrationId: integration.id,
      actionName,
      traceId,
      error: error.message,
    });
    const logId = loggedId || (await data.recordLog(orgId, { ...baseLog, status: 'SUCCESS', shouldRetry: false, errorMessage: null, ...row }).catch(() => existingLogId));
    return { status: 'SUCCESS', logId };
  };

  const maybeCreateActionDLQ = async ({ logId, errorMessage, errorCode, responseStatus, responseBody, outcomeUnknown = false }) => {
    if (isTest) return;
    if (!errorMessage && !errorCode) return;
    // A delivery that is itself a DLQ retry must not create a second DLQ entry.
    // The worker already tracks the original via recordRetryAttempt, which
    // increments retryCount and can abandon it once maxRetries is reached.
    // Creating a new entry here instead reset retryCount to 0 every time, so
    // maxRetries never terminated anything: one misconfigured Communication
    // integration produced ~6,000 fresh DLQ rows an hour on production, each
    // with a full retry budget, and the disk pressure that came with it.
    if (options.fromDlqRetry) return;
    // The caller owns retries and the DLQ (the scheduler, for scheduled actions).
    if (options.noDlq) return;

    try {
      await dlqData.createDLQEntry({
        traceId: traceId,
        messageId: evt.eventId || evt.id || null,
        integrationConfigId: integration.id,
        orgId,
        direction: integration.direction || 'OUTBOUND', // FIX: Use integration's direction
        payload: evt.payload,
        error: {
          message: errorMessage || 'Action delivery failed',
          code: errorCode || 'ACTION_FAILURE',
          statusCode: responseStatus || null,
        },
        ...(outcomeUnknown ? { outcomeUnknown } : {}),
        actionId,
        metadata: {
          logId,
          actionName,
          actionIndex,
          actionId,
          eventType: evt.event_type,
          integrationName: integration.name,
          targetUrl: action.targetUrl || integration.targetUrl,
          httpMethod: loggedMethodOf(action, integration),
          responseBody,
        },
      });
    } catch (err) {
      log('warn', 'Failed to create DLQ entry for action failure', {
        integrationId: integration.id,
        actionName,
        error: err.message,
      });
    }
  };

  // ============================================
  // PROVIDER REF: Resolve operation template if action references one.
  // e.g. action.providerRef = { providerKey: 'partnerhub', operationKey: 'fetch-profile',
  //                              placeholders: { partnerId: '...' } }
  // Resolved fields (targetUrl, auth, headers) are merged under the action;
  // explicit action-level fields still take precedence.
  // ============================================
  let resolvedAction = action;
  try {
    resolvedAction = await applyProviderRef(orgId, action);
  } catch (err) {
    log('warn', 'Failed to resolve providerRef on action, using raw action config', {
      integrationId: integration.id,
      actionName,
      error: err.message,
    });
  }

  // ============================================
  // EARLY CHECK: Handle COMMUNICATION actions first (skip URL validation)
  // ============================================
  const isCommunicationAction = resolvedAction.kind === 'COMMUNICATION';
  const isHl7MllpAction = resolvedAction.kind === 'HL7_MLLP';
  const isProtocolAction = isCommunicationAction || isHl7MllpAction;
  const targetUrl = resolvedAction.targetUrl || integration.targetUrl;

  // Validate target URL for HTTP actions only
  if (!isProtocolAction) {
    // This is only a synchronous URL-shape check. The actual request goes
    // through requestFetchForOrg below, which applies the org allowlist and
    // resolves/pins DNS. Let that transport decide whether this private host is
    // allowed; rejecting here would prevent explicitly allowlisted destinations.
    const urlCheck = validateTargetUrl(targetUrl, { ...config.security, allowPrivate: true });
    if (!urlCheck.valid) {
      if (executionLogger) {
        await executionLogger
          .addStep('action_url_validation', {
            status: 'failed',
            durationMs: 0,
            metadata: { actionName, actionIndex, url: targetUrl },
            error: { message: urlCheck.reason },
          })
          .catch((err) => log('warn', 'Failed to record action URL validation step', { error: err.message }));
      }

      const logId = await recordAttempt({
        ...baseLog,
        status: 'FAILED',
        responseStatus: null,
        gatewayOutcome: 'failed_before_send',
        partnerOutcome: 'not_applicable',
        responseTimeMs: 0,
        requestPayload: evt.payload,
        errorMessage: `${prefix}${urlCheck.reason}`,
        targetUrl,
        httpMethod: action.httpMethod || integration.httpMethod || 'POST',
        // Request details (not available yet at URL validation stage)
        requestHeaders: null,
      });
      await maybeCreateActionDLQ({
        logId,
        errorMessage: `${prefix}${urlCheck.reason}`,
        errorCode: 'INVALID_URL',
        responseStatus: 400,
      });
      return { status: 'FAILED', logId };
    }
  }

  // Apply action-specific or integration-level transformation
  let transformed = evt.payload;
  const transformStart = Date.now();
  try {
    const hasActionTransformation = action.transformation && typeof action.transformation === 'object';
    const hasActionScript =
      typeof action.transformation?.script === 'string' && action.transformation.script.trim().length > 0;
    const actionTransformationMode =
      action.transformationMode || (hasActionTransformation ? (hasActionScript ? 'SCRIPT' : usesFieldMappings(action.transformation) ? 'SIMPLE' : 'NONE') : null);

    if (hasActionTransformation || actionTransformationMode) {
      // Action has its own transformation
      const actionAsIntegration = {
        ...integration,
        transformation: hasActionTransformation ? action.transformation : integration.transformation,
        transformationMode: actionTransformationMode || integration.transformationMode,
      };
      transformed = await applyTransform(actionAsIntegration, evt.payload, {
        eventType: evt.event_type,
        orgId,
      });
    } else {
      // Use integration-level transformation
      transformed = await applyTransform(integration, evt.payload, {
        eventType: evt.event_type,
        orgId,
      });
    }

    const transformedIsNull = transformed === null || isTransformationSkipped(transformed);
    const transformationSkipReason = getTransformationSkipReason(transformed);
    if (executionLogger) {
      await executionLogger
        .addStep('action_transformation', {
          status: transformedIsNull ? 'warning' : 'success',
          durationMs: Date.now() - transformStart,
          metadata: { actionName, actionIndex, result: transformedIsNull ? 'skipped' : 'transformed' },
        })
        .catch(() => {});
    }

    if (transformedIsNull) {
      const skipMessage = `${prefix}Skipping delivery for ${actionName}: ${transformationSkipReason || 'transformation returned null'}`;
      log('info', skipMessage, {
        integrationId: integration.id,
        actionName,
      });

      const logId = await recordAttempt({
        ...baseLog,
        status: 'SKIPPED',
        responseStatus: 204,
        responseTimeMs: Date.now() - start,
        requestPayload: null,
        errorMessage: skipMessage,
        targetUrl,
        httpMethod: action.httpMethod || integration.httpMethod || 'POST',
        requestHeaders: null,
      });

      await data.recordDeliverySuccess(integration.id, { trackOutcome: false });
      if (executionLogger) {
        await executionLogger.updateStatus('skipped').catch(() => {});
      }

      return {
        status: 'SKIPPED',
        logId,
        skipReason: transformationSkipReason || 'transformation returned null',
      };
    }
  } catch (err) {
    const errorMessage = `${prefix}Transform failed for ${actionName}: ${err.message}`;
    log('error', errorMessage, {
      integrationId: integration.id,
      actionName,
      stack: err.stack,
    });

    if (executionLogger) {
      await executionLogger
        .addStep('action_transformation', {
          status: 'failed',
          durationMs: Date.now() - transformStart,
          metadata: { actionName, actionIndex },
          error: { message: err.message, stack: err.stack },
        })
        .catch(() => {});
    }
    const logId = await recordAttempt({
      ...baseLog,
      status: 'FAILED',
      responseStatus: null,
      gatewayOutcome: 'failed_before_send',
      partnerOutcome: 'not_applicable',
      responseTimeMs: Date.now() - start,
      requestPayload: transformed,
      errorMessage,
      targetUrl,
      httpMethod: action.httpMethod || integration.httpMethod || 'POST',
      // Request details (not available yet at transformation stage)
      requestHeaders: null,
    });
    await maybeCreateActionDLQ({
      logId,
      errorMessage,
      errorCode: 'TRANSFORMATION_ERROR',
      responseStatus: 500,
    });
    return { status: 'FAILED', logId };
  }

  // Pre-delivery checks: an action's own checks, else the integration's
  let checkFailure = await checkBeforeDelivery(action.preDeliveryChecks || integration.preDeliveryChecks, {
    requestPayload: transformed,
    eventPayload: evt.payload,
    urlOptions: config.security,
    orgId: evt.orgId || integration.orgId,
    executionLogger,
    stepMetadata: { actionName, actionIndex },
  });

  // before_send stages see the message about to go out, as for a single delivery.
  const sendTarget = isHl7MllpAction
    ? mllpTargetOf(action, integration)
    : isCommunicationAction
      ? communicationTargetOf(action)
      : targetUrl;
  let gate = { proceed: true, headers: {}, query: {}, body: transformed };
  if (!checkFailure) {
    gate = await stages.beforeSend({
      target: sendTarget,
      method: isProtocolAction ? null : resolvedAction.httpMethod || action.httpMethod || integration.httpMethod || 'POST',
      body: transformed,
    });
    if (!gate.proceed && gate.status === 'SKIPPED') {
      const skipMessage = `${prefix}Skipping delivery for ${actionName}: ${gate.message}`;
      const logId = await recordAttempt({
        ...baseLog,
        status: 'SKIPPED',
        responseStatus: 204,
        responseTimeMs: Date.now() - start,
        requestPayload: transformed,
        errorMessage: skipMessage,
        targetUrl: sendTarget,
        httpMethod: loggedMethodOf(action, integration),
        requestHeaders: null,
      });
      await data.recordDeliverySuccess(integration.id, { trackOutcome: false });
      if (executionLogger) await executionLogger.updateStatus('skipped').catch(() => {});
      return { status: 'SKIPPED', logId, skipReason: gate.message };
    }
    if (!gate.proceed) {
      checkFailure = { errorMessage: gate.message, retryable: gate.status === 'RETRYING', responseStatus: null, code: 'STAGE_GATE_FAILED' };
    }
  }
  if (checkFailure) {
    const maxRetries = retryCountOrDefault(integration);
    const retryable = checkFailure.retryable && !isTest;
    const finalStatus = !retryable ? 'FAILED' : attemptCount > maxRetries ? 'ABANDONED' : 'RETRYING';
    let errorMessage = `${prefix}${actionName}: ${checkFailure.errorMessage}`;
    if (finalStatus === 'ABANDONED') {
      errorMessage = `${errorMessage} - Max retries (${maxRetries}) reached`;
    }
    log('warn', errorMessage, { integrationId: integration.id, actionName, finalStatus });

    const logId = await recordAttempt({
      ...baseLog,
      status: finalStatus,
      responseStatus: checkFailure.responseStatus,
      responseTimeMs: Date.now() - start,
      requestPayload: transformed,
      errorMessage,
      shouldRetry: finalStatus === 'RETRYING',
      targetUrl,
      httpMethod: action.httpMethod || integration.httpMethod || 'POST',
      requestHeaders: null,
    });

    await data.recordDeliveryFailure(integration.id, { shouldTripCircuit: false, lastErrorMessage: errorMessage, trackOutcome: options.trackOutcome });
    if (finalStatus === 'RETRYING') {
      if (executionLogger) await executionLogger.updateStatus('retrying').catch(() => {});
    } else if (finalStatus === 'ABANDONED') {
      // A permanent failure fails the same way again; only exhausted retries reach the DLQ.
      await maybeCreateActionDLQ({
        logId,
        errorMessage,
        errorCode: 'PRE_DELIVERY_CHECK_FAILED',
        responseStatus: checkFailure.responseStatus,
      });
    }
    return { status: finalStatus, logId };
  }
  // The message as the Send step completed it (its message fields set).
  transformed = gate.body;

  // Rate limit check (per integration)
  if (integration.rateLimits?.enabled) {
    const rateStart = Date.now();
    try {
      const rateResult = await checkRateLimit(integration.id, orgId, integration.rateLimits);
      const durationMs = Date.now() - rateStart;
      const maxRequests = integration.rateLimits.maxRequests || 100;
      const windowSeconds = integration.rateLimits.windowSeconds || 60;

      if (executionLogger) {
        await executionLogger
          .addStep('rate_limit', {
            status: rateResult.allowed ? 'success' : 'failed',
            durationMs,
            metadata: {
              actionName,
              actionIndex,
              remaining: rateResult.remaining,
              resetAt: rateResult.resetAt,
              maxRequests,
              windowSeconds,
            },
            error: rateResult.allowed ? null : { message: 'Rate limit exceeded' },
          })
          .catch((err) => log('warn', 'Failed to record rate limit step', { error: err.message }));
      }

      if (!rateResult.allowed) {
        const retryAfter = rateResult.retryAfter ? `, retry after ${rateResult.retryAfter}s` : '';
        const errorMessage = `${prefix}Rate limit exceeded${retryAfter}`;

        const logId = await recordAttempt({
          ...baseLog,
          status: 'RETRYING',
          responseStatus: null,
          gatewayOutcome: 'failed_before_send',
          partnerOutcome: 'not_applicable',
          responseTimeMs: 0,
          requestPayload: transformed,
          errorMessage,
          shouldRetry: true,
          targetUrl,
          httpMethod: action.httpMethod || integration.httpMethod || 'POST',
          requestHeaders: null,
        });

        if (executionLogger) {
          await executionLogger.updateStatus('retrying').catch(() => {});
        }

        return { status: 'RETRYING', logId };
      }
    } catch (error) {
      log('warn', 'Rate limit check failed', {
        integrationId: integration.id,
        actionName,
        error: error.message,
      });
    }
  }

  if (isHl7MllpAction) {
    const hl7Start = Date.now();
    const hl7Config = hl7ConfigOf(action, integration);
    const mllpTarget = sendTarget;
    let accepted = false;
    let loggedId = null;

    try {
      const hl7Message = hl7.toMessageString(transformed);
      const parsedMessage = hl7.parseMessage(hl7Message);

      if (executionLogger) {
        await executionLogger
          .addStep('hl7_message_validation', {
            status: 'success',
            durationMs: Date.now() - hl7Start,
            metadata: {
              actionName,
              actionIndex,
              messageType: parsedMessage.messageType,
              messageControlId: parsedMessage.messageControlId,
            },
          })
          .catch((err) => log('warn', 'Failed to record HL7 validation step', { error: err.message }));
      }

      const sendStart = Date.now();
      const result = await sendMllpMessage(hl7Message, hl7Config);
      accepted = result.accepted;
      const responseTimeMs = Date.now() - hl7Start;
      const ackCode = result.ack?.code || null;
      const ackReason = result.ack?.errorMessage || null;
      const messageControlId = result.ack?.messageControlId || parsedMessage.messageControlId || null;
      // The ACK is already accepted; stage failures are recorded separately.
      await stages.afterResponse(
        deliveryResponse({ ok: result.accepted, code: ackCode, message: ackReason, providerMessageId: messageControlId, body: result.rawAck || null })
      );
      const rejectionMessage = `${prefix}HL7 ACK rejected message: ${ackReason || ackCode || 'Unknown reason'}`;

      if (executionLogger) {
        await executionLogger
          .addStep('hl7_mllp_delivery', {
            status: result.accepted ? 'success' : 'failed',
            durationMs: Date.now() - sendStart,
            metadata: {
              actionName,
              actionIndex,
              target: mllpTarget,
              ackCode,
              messageControlId,
            },
            error: result.accepted ? null : { message: ackReason || `HL7 ACK ${ackCode || 'rejected'}` },
          })
          .catch((err) => log('warn', 'Failed to record HL7 delivery step', { error: err.message }));
      }

      const metadata = {
        hl7: {
          messageType: parsedMessage.messageType,
          messageControlId: parsedMessage.messageControlId,
          ackCode,
          ackMessageControlId: messageControlId,
          accepted: result.accepted,
          requestBytes: result.requestBytes || Buffer.byteLength(hl7Message),
          responseBytes: result.responseBytes || (result.rawAck ? Buffer.byteLength(result.rawAck) : 0),
        },
      };

      const logId = await recordAttempt({
        ...baseLog,
        status: accepted ? 'SUCCESS' : 'FAILED',
        responseStatus: result.accepted ? 200 : 422,
        responseTimeMs,
        requestPayload: hl7Message,
        responseBody: result.rawAck || null,
        errorMessage: accepted ? null : rejectionMessage,
        ...(!accepted ? { errorCode: 'HL7_ACK_REJECTED' } : {}),
        targetUrl: mllpTarget,
        httpMethod: 'HL7_MLLP',
        requestHeaders: null,
        metadata,
      });
      loggedId = logId;

      if (accepted) {
        await data.recordDeliverySuccess(integration.id, { trackOutcome: options.trackOutcome });
        if (executionLogger) {
          await executionLogger
            .updateStatus('success')
            .catch((err) => log('warn', 'Failed to update HL7 execution status', { error: err.message }));
        }
        return { status: 'SUCCESS', logId, protocol: 'hl7' };
      }

      await data.recordDeliveryFailure(integration.id, { shouldTripCircuit: false, trackOutcome: options.trackOutcome });
      await maybeCreateActionDLQ({ logId, errorMessage: rejectionMessage, errorCode: 'HL7_ACK_REJECTED', responseStatus: 422, responseBody: result.rawAck || null });
      if (executionLogger) {
        await executionLogger
          .updateStatus('failed')
          .catch((err) => log('warn', 'Failed to update HL7 execution status', { error: err.message }));
      }
      return { status: 'FAILED', logId, protocol: 'hl7' };
    } catch (error) {
      if (accepted) {
        return { ...(await acceptedDespite(error, loggedId, { targetUrl: mllpTarget, httpMethod: 'HL7_MLLP', requestPayload: transformed })), protocol: 'hl7' };
      }
      const responseTimeMs = Date.now() - hl7Start;
      // The message was written and no readable acknowledgement came back: the receiver may have it.
      const outcomeUnknown = HL7_LOST_ACK_CODES.has(error.code);
      const isConfigOrMessageError =
        error.code === 'HL7_CONFIG_ERROR' ||
        error.code === 'HL7_ACK_PARSE_ERROR' ||
        /HL7 message|MSH/i.test(error.message);
      const responseStatus = error.code === 'HL7_ACK_TIMEOUT' ? 504 : isConfigOrMessageError ? 400 : 502;
      const errorMessage = `${prefix}HL7 MLLP delivery failed for ${actionName}: ${error.message}`;

      log('error', errorMessage, {
        integrationId: integration.id,
        actionName,
        error: error.message,
        code: error.code,
      });

      if (executionLogger) {
        await executionLogger
          .addStep('hl7_mllp_delivery', {
            status: 'failed',
            durationMs: responseTimeMs,
            metadata: { actionName, actionIndex, target: mllpTarget },
            error: { message: error.message, code: error.code },
          })
          .catch((err) => log('warn', 'Failed to record HL7 delivery failure step', { error: err.message }));
      }

      const logId = await recordAttempt({
        ...baseLog,
        status: 'FAILED',
        responseStatus,
        responseTimeMs,
        requestPayload: transformed,
        errorMessage,
        errorCode: error.code || 'HL7_MLLP_ERROR',
        targetUrl: mllpTarget,
        httpMethod: 'HL7_MLLP',
        requestHeaders: null,
      });

      await data.recordDeliveryFailure(integration.id, { shouldTripCircuit: !isConfigOrMessageError, trackOutcome: options.trackOutcome });
      await maybeCreateActionDLQ({
        logId,
        errorMessage,
        errorCode: error.code || 'HL7_MLLP_ERROR',
        responseStatus,
        outcomeUnknown,
      });
      if (executionLogger) {
        await executionLogger
          .updateStatus('failed')
          .catch((err) => log('warn', 'Failed to update HL7 execution status', { error: err.message }));
      }
      return { status: 'FAILED', logId, ...(outcomeUnknown ? { outcomeUnknown } : {}) };
    }
  }

  // ============================================
  // NEW: Handle COMMUNICATION actions
  // ============================================
  if (action.kind === 'COMMUNICATION') {
    const communicationStart = Date.now();
    let senderRoutingMetadata = null;
    const { channel, provider, ...providerConfig } = action.communicationConfig || {};
    let effectiveProvider = provider;
    let effectivePayload = transformed;
    let acceptedResult = null;
    let loggedId = null;
    try {
      log('info', `${prefix}Delivering COMMUNICATION action via ${channel}:${provider}`, {
        integrationId: integration.id,
        actionName,
        channel,
        provider,
      });

      if (executionLogger) {
        await executionLogger
          .addStep('communication_delivery', {
            status: 'running',
            durationMs: 0,
            metadata: { actionName, actionIndex, channel, provider },
          })
          .catch(() => {});
      }

      // Normalize provider name to config key
      // SMTP → smtp, GMAIL_OAUTH → gmail, OUTLOOK_OAUTH → outlook, TWILIO → twilio
      const normalizeProviderKey = (providerName) => {
        const normalized = providerName.split('_')[0].toLowerCase(); // Take first part before underscore
        return normalized;
      };

      const providerKey = normalizeProviderKey(provider);

      // Send via communication adapter
      // Try provider-specific config first (e.g., "smtp", "gmail"), then fall back to entire config
      let adapterConfig = providerConfig[providerKey] || providerConfig;

      if (isSenderRoutingEnabled(action.communicationConfig)) {
        const senderRoute = await resolveSenderRoute({
          orgId,
          communicationConfig: action.communicationConfig,
          payload: transformed,
        });
        effectiveProvider = senderRoute.provider;
        effectivePayload = senderRoute.payload;
        adapterConfig = senderRoute.adapterConfig;
        senderRoutingMetadata = {
          enabled: true,
          requestedFrom: senderRoute.requestedFrom,
          routingDecision: senderRoute.routingDecision,
          senderProfile: senderRoute.senderProfile
            ? {
                id: senderRoute.senderProfile.id,
                key: senderRoute.senderProfile.key,
                name: senderRoute.senderProfile.name,
                fromEmail: senderRoute.senderProfile.fromEmail,
                provider: senderRoute.senderProfile.provider,
                isDefault: senderRoute.senderProfile.isDefault,
              }
            : null,
        };
      }

      const result = await adapterRegistry.send(channel, effectiveProvider, effectivePayload, adapterConfig);
      acceptedResult = result || {};

      const communicationTimeMs = Date.now() - communicationStart;
      // The provider accepted the send; after_response results are stage records.
      await stages.afterResponse(deliveryResponse({ ok: true, code: 'SENT', providerMessageId: result.messageId, body: result }));

      if (executionLogger) {
        await executionLogger
          .addStep('communication_delivery', {
            status: 'success',
            durationMs: communicationTimeMs,
            metadata: {
              actionName,
              actionIndex,
              channel,
              provider: effectiveProvider,
              messageId: result.messageId,
            },
          })
          .catch(() => {});
      }

      // Record successful delivery log
      const logId = await recordAttempt({
        ...baseLog,
        direction: 'COMMUNICATION', // Use COMMUNICATION direction for filtering
        status: 'SUCCESS',
        responseStatus: 200,
        responseTimeMs: communicationTimeMs,
        requestPayload: effectivePayload,
        responseBody: JSON.stringify(result, null, 2),
        targetUrl: communicationTargetOf(action, effectiveProvider),
        httpMethod: 'COMMUNICATION',
        messageId: result.messageId,
        requestHeaders: { channel, provider: effectiveProvider, requestedProvider: provider },
        metadata: senderRoutingMetadata ? { senderRouting: senderRoutingMetadata } : {},
      });
      loggedId = logId;

      await data.recordDeliverySuccess(integration.id, { trackOutcome: options.trackOutcome });

      if (executionLogger) {
        await executionLogger.updateStatus('success').catch(() => {});
      }

      log('info', `${prefix}COMMUNICATION action delivered successfully`, {
        integrationId: integration.id,
        actionName,
        messageId: result.messageId,
        responseTimeMs: communicationTimeMs,
        provider: effectiveProvider,
      });

      return { status: 'SUCCESS', logId };
    } catch (error) {
      if (acceptedResult) {
        return acceptedDespite(error, loggedId, {
          direction: 'COMMUNICATION',
          targetUrl: communicationTargetOf(action, effectiveProvider),
          httpMethod: 'COMMUNICATION',
          requestPayload: effectivePayload,
          messageId: acceptedResult.messageId,
        });
      }
      const errorMessage = `${prefix}COMMUNICATION delivery failed for ${actionName}: ${error.message}`;
      log('error', errorMessage, {
        integrationId: integration.id,
        actionName,
        error: error.message,
        stack: error.stack,
      });

      if (executionLogger) {
        await executionLogger
          .addStep('communication_delivery', {
            status: 'failed',
            durationMs: Date.now() - communicationStart,
            metadata: { actionName, actionIndex },
            error: { message: error.message, stack: error.stack },
          })
          .catch(() => {});
      }

      const credentialFailure = isCredentialError(error.message);
      const errorCode = credentialFailure ? 'AUTH_ERROR' : 'COMMUNICATION_ERROR';

      if (credentialFailure) {
        log('warn', `${prefix}COMMUNICATION credential error — skipping DLQ (no retry)`, {
          integrationId: integration.id,
          actionName,
          error: error.message,
        });
      }

      const logId = await recordAttempt({
        ...baseLog,
        direction: 'COMMUNICATION', // Use COMMUNICATION direction for filtering
        status: 'FAILED',
        responseStatus: credentialFailure ? 401 : 500,
        responseTimeMs: Date.now() - communicationStart,
        requestPayload: effectivePayload,
        errorMessage,
        errorCode,
        targetUrl: communicationTargetOf(action, effectiveProvider),
        httpMethod: 'COMMUNICATION',
        requestHeaders: { channel, provider: effectiveProvider, requestedProvider: provider },
        metadata: senderRoutingMetadata ? { senderRouting: senderRoutingMetadata } : {},
      });

      // Do NOT create a DLQ entry for credential errors — retrying won't help
      // and will only worsen rate-limiting / account lockouts.
      if (!credentialFailure) {
        await maybeCreateActionDLQ({
          logId,
          errorMessage,
          errorCode: 'COMMUNICATION_ERROR',
          responseStatus: 500,
        });
      }

      if (executionLogger) {
        await executionLogger.updateStatus('failed').catch(() => {});
      }

      return { status: 'FAILED', logId };
    }
  }

  // ============================================
  // Existing: Handle HTTP actions
  // ============================================
  let headers = null;
  let messageId = null;
  let timestamp = null;
  let signatureHeaders = null;
  let acceptedResponseStatus = null;
  // True from the moment the request is handed to the network: after that a lost answer means the partner may have it.
  let requestDispatched = false;
  try {
    const controller = new AbortController();
    linkAbortSignal(controller, options.signal || evt.signal);
    executionLogger?.attachDeliveryAbortController?.(controller);
    actionLeaseLogger?.attachDeliveryAbortController?.(controller);
    const timeout = integration.timeoutMs ?? config.worker?.timeoutMs ?? 10000;
    const timer = setTimeout(() => controller.abort(), timeout);

    const httpMethod = resolvedAction.httpMethod || action.httpMethod || integration.httpMethod || 'POST';
    // If the action resolved a provider template with its own auth config, use that.
    // Otherwise fall back to the integration-level auth config.
    const authSource =
      resolvedAction.outgoingAuthType && resolvedAction.outgoingAuthType !== 'NONE'
        ? {
            ...integration,
            id: undefined, // its own auth: never the integration's cached token
            _id: undefined,
            outgoingAuthType: resolvedAction.outgoingAuthType,
            outgoingAuthConfig: {
              ...resolvedAction.outgoingAuthConfig,
            },
          }
        : integration;
    headers = await buildAuthHeaders(authSource, httpMethod, targetUrl);
    headers['Content-Type'] = 'application/json';
    // Merge extra headers from resolved operation template (e.g. x-partner-id, x-partner-name for PartnerHub)
    if (resolvedAction.customHeaders && typeof resolvedAction.customHeaders === 'object') {
      Object.assign(headers, resolvedAction.customHeaders);
    }
    // The Send step's bindings: values from before_send stages (a token, for example).
    Object.assign(headers, gate.headers);
    if (options.extraHeaders) Object.assign(headers, options.extraHeaders);
    // DISTRIBUTED TRACING: Add correlation ID header
    headers['X-Correlation-ID'] = traceId;
    headers['X-Trace-ID'] = traceId;
    setDeliveryIdempotencyKey(headers, evt, traceId, actionIndex, Array.isArray(integration.actions) && integration.actions.length > 0);
    setDemoRunKey(headers, integration, evt);

    // TOKEN QUERY PARAM: If auth config specifies tokenLocation=query, move token from header to URL
    let requestUrl = withQuery(targetUrl, gate.query);
    const authCfg = integration.outgoingAuthConfig || integration.authConfig;
    if (authCfg?.tokenLocation === 'query' && authCfg?.tokenQueryParamName) {
      const paramName = authCfg.tokenQueryParamName;
      const headerName = authCfg.tokenHeaderName || 'Authorization';
      const headerValue = headers[headerName] || '';
      const token = headerValue.replace(/^Bearer\s+/i, '').trim();
      if (token) {
        const sep = requestUrl.includes('?') ? '&' : '?';
        requestUrl = `${requestUrl}${sep}${paramName}=${encodeURIComponent(token)}`;
        delete headers[headerName];
      }
    }

    // WEBHOOK SIGNING: Generate signature for payload authentication
    if (integration.enableSigning && integration.signingSecrets && integration.signingSecrets.length > 0) {
      try {
        messageId = uuidv4(); // Unique message identifier
        timestamp = Math.floor(Date.now() / 1000); // Unix timestamp in seconds
        const payloadString = JSON.stringify(transformed); // Payload as string

        // Generate signature headers (supports multiple secrets for rotation)
        signatureHeaders = generateSignatureHeaders(integration.signingSecrets, messageId, timestamp, payloadString);

        // Add signature headers to request
        Object.assign(headers, signatureHeaders);

        log('debug', `${pollCount > 0 ? `[POLL #${pollCount}] ` : ''}Integration signature generated`, {
          messageId,
          timestamp,
          integrationId: integration.id,
          actionName,
          secretCount: integration.signingSecrets.length,
        });
      } catch (signError) {
        log('error', `${pollCount > 0 ? `[POLL #${pollCount}] ` : ''}Failed to generate integration signature`, {
          error: signError.message,
          integrationId: integration.id,
          actionName,
        });
        const error = new Error(`Signing is enabled but signature generation failed: ${signError.message}`);
        error.code = 'SIGNING_FAILED';
        throw error;
      }
    }

    requestDispatched = true;
    const resp = await sendWithTokenRetry({ headers, url: requestUrl }, (url) => requestFetchForOrg(url, {
      method: httpMethod,
      headers,
      body: JSON.stringify(transformed),
      signal: controller.signal,
    }, evt.orgId || integration.orgId));
    if (resp.status >= 200 && resp.status < 300) acceptedResponseStatus = resp.status;

    clearTimeout(timer);
    const responseTimeMs = Date.now() - start;
    let statusOk = resp.status >= 200 && resp.status < 300;

    // RESPONSE TRANSFORMATION: run after 2xx to normalize body and detect business-level failures.
    // Works for any API regardless of how it signals errors (body field, envelope, etc.).
    // Script can call skip(reason) to mark the delivery failed. It is not resent automatically.
    let responseTransformSkip = null;
    if (statusOk && integration.responseTransformation) {
      try {
        const bodyText = await resp
          .clone()
          .text()
          .catch(() => '');
        let parsedBody;
        try {
          parsedBody = JSON.parse(bodyText);
        } catch {
          parsedBody = bodyText;
        }
        const transformedResponse = await applyResponseTransform(integration, parsedBody, {
          orgId: evt.orgId || integration.orgId,
          orgUnitRid: evt.orgUnitRid || integration.orgUnitRid,
          eventType: evt.event_type,
        });
        if (isTransformationSkipped(transformedResponse)) {
          const skipReason = getTransformationSkipReason(transformedResponse);
          responseTransformSkip = { message: skipReason, shouldRetry: false };
          log('warn', `${prefix}Reply script says the receiver rejected the request`, {
            correlationId: traceId,
            integrationId: integration.id,
            actionName,
            reason: skipReason,
          });
        }
      } catch (err) {
        log('warn', `${prefix}Response transformation error`, { error: err.message });
      }
    }

    // The request is accepted already; stage outcomes live in stageRecords.
    await afterHttpResponse(stages, resp);

    if (executionLogger) {
      await executionLogger
        .addStep('action_http_request', {
          status: statusOk ? 'success' : 'failed',
          durationMs: responseTimeMs,
          metadata: {
            actionName,
            actionIndex,
            statusCode: resp.status,
            method: httpMethod,
            url: targetUrl,
          },
          error: statusOk ? null : { message: responseTransformSkip?.message || `HTTP ${resp.status}` },
        })
        .catch(() => {});
    }

    // Check for token expiration in 200 OK responses (for multi-action)
    let tokenExpiredInBody = false;
    if (statusOk && integration.outgoingAuthConfig?.tokenExpirationDetection?.enabled) {
      try {
        const { extractValueByPath } = require('./auth-helper');
        const responseBody = await safeRead(resp);
        const detection = integration.outgoingAuthConfig.tokenExpirationDetection;

        const extractedValue = extractValueByPath(responseBody, detection.responseBodyPath || 'error');
        if (extractedValue && detection.expirationValues && detection.expirationValues.length > 0) {
          const valueStr = String(extractedValue).toLowerCase();
          const isExpired = detection.expirationValues.some((expVal) =>
            valueStr.includes(String(expVal).toLowerCase())
          );

          if (isExpired) {
            tokenExpiredInBody = true;
            log('info', 'Token expiration detected in 200 OK response (action)', {
              integrationId: integration._id?.toString(),
              actionName,
              extractedValue,
            });
          }
        }
      } catch (err) {
        log('warn', 'Failed to check token expiration in response body (action)', {
          error: err.message,
        });
      }
    }

    let shouldRetry = false;
    let errorMessage = statusOk ? null : 'Non-2xx response';

    // Handle token expiration detected in 200 OK response body
    if (tokenExpiredInBody) {
      shouldRetry = false;
      errorMessage = null;

      if (integration.outgoingAuthType === 'OAUTH2' || integration.outgoingAuthType === 'CUSTOM') {
        const { clearCachedToken } = require('./auth-helper');
        clearCachedToken(authSource).catch((err) => {
          log('warn', 'Failed to clear cached token after body expiration (action)', {
            integrationId: integration._id?.toString(),
            error: err.message,
          });
        });
        log('info', 'Cleared cached token after detecting expiration in response body (action)', {
          integrationId: integration._id?.toString(),
          actionName,
        });
      }
    } else if (responseTransformSkip) {
      // The receiver answered 2xx, but its reply says it rejected the request. Never
      // resend by itself: the request did arrive, so a person decides.
      statusOk = false;
      shouldRetry = false;
      errorMessage = `${prefix}${responseTransformSkip.message}`;
    } else if (!statusOk) {
      if (resp.status >= 500) {
        shouldRetry = true;
        errorMessage = `${prefix}Server error: ${resp.status}`;
      } else if (resp.status === 429) {
        shouldRetry = true;
        errorMessage = `${prefix}Rate limited`;
      } else if (resp.status === 401 || resp.status === 403) {
        // Authentication/authorization errors - clear cached token and retry
        shouldRetry = true;
        errorMessage = `${prefix}Auth error: ${resp.status} - Token may be expired`;

        // Clear cached token for OAuth2/Custom auth (async, don't wait)
        if (integration.outgoingAuthType === 'OAUTH2' || integration.outgoingAuthType === 'CUSTOM') {
          const { clearCachedToken } = require('./auth-helper');
          clearCachedToken(authSource).catch((err) => {
            log('warn', 'Failed to clear cached token after auth error (action)', {
              integrationId: integration._id?.toString(),
              status: resp.status,
              error: err.message,
            });
          });
          log('info', 'Cleared cached token after auth error (action)', {
            integrationId: integration._id?.toString(),
            status: resp.status,
            authType: integration.outgoingAuthType,
            actionName,
          });
        }
      } else if (resp.status >= 400 && resp.status < 500) {
        shouldRetry = false;
        errorMessage = `${prefix}Client error: ${resp.status}`;
      }
    }
    // Response rules (optional, per action or integration) decide when the
    // status alone is not the truth, e.g. a 200 whose body says it failed.
    let responseRuleVerdict = responseTransformSkip && !statusOk ? { outcome: 'PERMANENT', reason: responseTransformSkip.message } : null;
    const responseRules = (action && action.responseRules) || integration.responseRules;
    if (Array.isArray(responseRules) && responseRules.length > 0) {
      const ruleBody = await resp.clone().text().catch(() => '');
      const matchedRule = evaluateResponseRules(responseRules, { status: resp.status, bodyText: ruleBody });
      if (matchedRule) {
        responseRuleVerdict = matchedRule;
        statusOk = responseRuleVerdict.outcome === 'SUCCESS';
        shouldRetry = responseRuleVerdict.outcome === 'RETRY';
        errorMessage = statusOk ? null : `${prefix}${responseRuleVerdict.reason} (HTTP ${resp.status})`;
      }
    }
    if (isTest && !statusOk) {
      shouldRetry = false;
      errorMessage = `${prefix}Test event - not retrying`;
    }

    // Check if we've reached max retries and mark as ABANDONED
    // Note: attemptCount is already incremented (current attempt)
    // maxRetries is the TOTAL number of attempts allowed
    // So if maxRetries=3, we allow attempts 1, 2, 3 (stop at 4)
    const maxRetries = retryCountOrDefault(integration);
    let finalStatus = statusOk ? 'SUCCESS' : shouldRetry ? 'RETRYING' : 'FAILED';
    if (shouldRetry && attemptCount > maxRetries) {
      finalStatus = 'ABANDONED';
      errorMessage = `${errorMessage} - Max retries (${maxRetries}) reached`;
    }

    const responseBody = await safeRead(resp);
    const attemptDetails =
      attemptCount > 1
        ? {
            attemptNumber: attemptCount,
            requestHeaders: headers,
            targetUrl,
            httpMethod,
            retryReason: manualReason || (shouldRetry ? errorMessage : null),
          }
        : null;

    const logId = await recordAttempt({
      ...baseLog,
      direction: 'OUTBOUND',
      status: finalStatus,
      responseStatus: resp.status,
      responseTimeMs,
      originalPayload: evt.payload, // Store original payload from notification_queue
      requestPayload: transformed, // Store transformed payload actually sent
      responseBody,
      errorMessage,
      shouldRetry: shouldRetry && attemptCount <= maxRetries, // Don't retry if exceeded max
      targetUrl,
      httpMethod,
      // Request details for debugging
      requestHeaders: headers,
      attemptDetails,
      // Integration signing audit trail
      messageId,
      timestamp,
      signature: signatureHeaders ? signatureHeaders['X-Integration-Signature'] : null,
      signatureHeaders,
    });

    // CIRCUIT BREAKER: Record success or failure
    if (finalStatus === 'SUCCESS') {
      await data.recordDeliverySuccess(integration.id, { trackOutcome: options.trackOutcome });
    } else {
      // Only trip circuit breaker on infrastructure failures (5xx errors), not business logic failures (4xx errors)
      const shouldTripCircuit = resp.status >= 500 || resp.status === 429; // 5xx or rate limit
      await data.recordDeliveryFailure(integration.id, { shouldTripCircuit, lastErrorMessage: errorMessage, trackOutcome: options.trackOutcome });
    }

    if (finalStatus === 'FAILED' || finalStatus === 'ABANDONED') {
      const ruleCode = responseRuleVerdict && responseRuleVerdict.outcome !== 'SUCCESS' ? `RESPONSE_RULE_${responseRuleVerdict.outcome}` : null;
      const errorCode = ruleCode ||
        (resp.status === 429
          ? 'RATE_LIMIT'
          : resp.status >= 500
            ? 'SERVER_ERROR'
            : resp.status >= 400
              ? 'CLIENT_ERROR'
              : 'HTTP_ERROR');
      await maybeCreateActionDLQ({
        logId,
        errorMessage,
        errorCode,
        responseStatus: resp.status,
        responseBody,
      });
    }

    return { status: finalStatus, logId, responseStatus: resp.status };
  } catch (err) {
    if (acceptedResponseStatus !== null) {
      log('error', 'Post-accept action processing failed; preserving accepted delivery outcome', {
        integrationId: integration.id,
        actionName,
        responseStatus: acceptedResponseStatus,
        error: err.message,
      });
      const logId = await data.recordLog(orgId, {
        ...baseLog,
        direction: 'OUTBOUND',
        status: 'SUCCESS',
        responseStatus: acceptedResponseStatus,
        attemptCount: (evt.attempt_count || 0) + 1,
        shouldRetry: false,
        errorMessage: null,
      }).catch(() => null);
      return { status: 'SUCCESS', logId, responseStatus: acceptedResponseStatus };
    }
    const catchErrorMessage = `${prefix}${actionName} delivery failed: ${err.message}`;
    log('error', catchErrorMessage, {
      integrationId: integration.id,
      actionName,
      stack: err.stack,
    });

    if (executionLogger) {
      await executionLogger
        .addStep('action_http_request', {
          status: 'failed',
          durationMs: Date.now() - start,
          metadata: { actionName, actionIndex },
          error: { message: err.message, stack: err.stack, code: err.code },
        })
        .catch(() => {});
    }

    // Network/connection errors should be retried (timeout, DNS, connection refused, etc.)
    const maxRetries = retryCountOrDefault(integration);
    // attemptCount > maxRetries means we've exceeded the limit
    const isSigningFailure = err.code === 'SIGNING_FAILED';
    const finalStatus = isTest || isSigningFailure ? 'FAILED' : attemptCount > maxRetries ? 'ABANDONED' : 'RETRYING';
    const finalErrorMessage = isTest
      ? `${catchErrorMessage} - Test event (no retry)`
      : isSigningFailure
        ? `${catchErrorMessage} - Signing configuration error (no retry)`
        : attemptCount > maxRetries
          ? `${catchErrorMessage} - Max retries (${maxRetries}) reached`
          : catchErrorMessage;

    // No answer came back, so there is no HTTP status to record: say what we know instead (issue #19).
    const lostAnswer = isSigningFailure || !requestDispatched ? 'before_send' : classifySendError(err);
    const logId = await recordAttempt({
      ...baseLog,
      direction: 'OUTBOUND',
      status: finalStatus,
      responseStatus: null,
      ...(lostAnswer === 'before_send'
        ? { gatewayOutcome: 'failed_before_send', partnerOutcome: 'not_applicable' }
        : { gatewayOutcome: 'sent', partnerOutcome: lostAnswer === 'outcome_unknown' ? 'unknown' : 'no_answer', partnerEvidence: { kind: 'http' } }),
      shouldRetry: finalStatus === 'RETRYING',
      responseTimeMs: Date.now() - start,
      requestPayload: transformed,
      errorMessage: finalErrorMessage,
      targetUrl,
      httpMethod: action.httpMethod || integration.httpMethod || 'POST',
      // Request details for debugging
      requestHeaders: headers || null,
      attemptDetails:
        attemptCount > 1
          ? {
              attemptNumber: attemptCount,
              requestHeaders: headers || null,
              targetUrl,
              httpMethod: action.httpMethod || integration.httpMethod || 'POST',
              retryReason: manualReason || (finalStatus === 'RETRYING' ? finalErrorMessage : null),
            }
          : null,
      // Integration signing audit trail
      messageId,
      timestamp,
      signature: signatureHeaders ? signatureHeaders['X-Integration-Signature'] : null,
      signatureHeaders,
    });

    // CIRCUIT BREAKER: Always record failure on exceptions
    await data.recordDeliveryFailure(integration.id, { lastErrorMessage: finalErrorMessage || err?.message, trackOutcome: options.trackOutcome });

    if (finalStatus === 'FAILED' || finalStatus === 'ABANDONED') {
      const errorCode =
        err.code === 'SIGNING_FAILED'
          ? 'SIGNING_FAILED'
          : err.code === 'ETIMEDOUT' || err.code === 'ECONNABORTED'
            ? 'TIMEOUT'
            : err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND'
              ? 'NETWORK_ERROR'
              : 'NETWORK_ERROR';
      await maybeCreateActionDLQ({
        logId,
        errorMessage: finalErrorMessage,
        errorCode,
        responseStatus: 500,
        // With automatic retries switched off, a dead letter must not resend what may have arrived.
        outcomeUnknown: maxRetries === 0 && lostAnswer === 'outcome_unknown',
      });
    }

    // Whether the request may have reached the partner (timeout, reset) or never left (refused, DNS).
    const sendFailure = isSigningFailure || !requestDispatched ? 'no_answer' : classifySendError(err);
    return { status: finalStatus, logId, ...(sendFailure === 'outcome_unknown' ? { outcomeUnknown: true } : { noAnswer: true }) };
  }
  } finally {
    if (actionLeaseLogger) await Promise.resolve(actionLeaseLogger.releaseDeliveryLease?.()).catch(() => {});
  }
}

/**
 * Process multi-action integration - execute multiple actions sequentially
 */

async function deliverMultiActionIntegration(
  integration,
  evt,
  pollCount = 0,
  correlationId = null,
  executionLogger = null
) {
  const prefix = pollCount > 0 ? `[POLL #${pollCount}] ` : '';
  const traceId = correlationId || generateCorrelationId();
  const actions = integration.actions || [];
  const orgId = evt.orgId || integration.orgId;
  const multiActionDelayMs = resolveActionDelay(integration, await resolveMultiActionDelayMs(orgId));

  if (integration.useStepsForActions === true) {
    try {
      const queued = await enqueueActionsAsSteps({ integration, evt, executionLogger, traceId, delayMs: multiActionDelayMs, triggerType: 'EVENT' });
      if (executionLogger) await executionLogger.updateStatus('pending');
      return { status: queued ? 'SUCCESS' : 'SKIPPED', logIds: [], queued: Boolean(queued) };
    } catch (error) {
      log('error', 'Could not queue actions-as-steps', { integrationId: integration.id, error: error.message });
      if (executionLogger) await executionLogger.updateStatus('failed');
      return { status: 'FAILED', logIds: [], errorMessage: error.message };
    }
  }

  log('info', `${prefix}Processing multi-action integration`, {
    correlationId: traceId,
    integrationId: integration.id,
    integrationName: integration.name,
    actionCount: actions.length,
  });

  const results = [];
  const logIds = [];
  let successCount = 0;
  let failureCount = 0;
  let skippedCount = 0;

  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    if (!action || typeof action !== 'object' || Array.isArray(action)) {
      const actionName = `Action ${i + 1}`;
      log('error', `${prefix}Skipping invalid multi-action entry`, { integrationId: integration.id, actionIndex: i });
      results.push({ action: actionName, status: 'FAILED', errorMessage: 'Action must be an object' });
      failureCount++;
      continue;
    }
    const actionName = action.name || `Action ${i + 1}`;

    // Evaluate condition if present
    const conditionContext = {
      eventType: evt.event_type,
      orgId,
      payload: evt.payload,
    };

    const shouldExecute = evaluateCondition(action.condition, conditionContext);

    if (!shouldExecute) {
      if (executionLogger) {
        await executionLogger
          .addStep('action_condition', {
            status: 'warning',
            durationMs: 0,
            metadata: {
              actionName,
              actionIndex: i,
              result: 'skipped',
            },
          })
          .catch(() => {});
      }

      log('info', `${prefix}Skipping action due to condition`, {
        actionName,
        condition: action.condition,
      });
      results.push({ action: actionName, status: 'SKIPPED' });
      continue;
    }

    if (executionLogger) {
      await executionLogger
        .addStep('action_condition', {
          status: 'success',
          durationMs: 0,
          metadata: {
            actionName,
            actionIndex: i,
            result: 'executed',
          },
        })
        .catch(() => {});
    }

    log('info', `${prefix}Executing action`, {
      actionName,
      targetUrl: action.targetUrl || integration.targetUrl,
    });

    let result;
    try {
      // eslint-disable-next-line no-await-in-loop
      result = await deliverSingleAction(integration, action, evt, pollCount, i, traceId, executionLogger, {
        triggerType: 'EVENT',
        trackOutcome: false, // the integration's outcome is recorded once, below, for all actions together
      });
    } catch (error) {
      log('error', `${prefix}Unexpected error in one destination; going on with the others`, {
        integrationId: integration.id, actionName, traceId, error: error.message, stack: error.stack,
      });
      // Whether this one went out is not known, so a person decides. If even this cannot be stored, the source has to hold the event.
      // eslint-disable-next-line no-await-in-loop
      await dlqData.createDLQEntry({
        traceId,
        messageId: evt.eventId || evt.id || null,
        integrationConfigId: integration.id,
        orgId: evt.orgId || integration.orgId,
        direction: integration.direction || 'OUTBOUND',
        payload: evt.payload,
        error: { message: error.message, code: 'UNEXPECTED_ERROR', statusCode: null },
        actionId: action.id || null,
        outcomeUnknown: true,
        metadata: { actionName, actionIndex: i, actionId: action.id || null, eventType: evt.event_type },
      });
      result = { status: 'FAILED' };
    }
    const actionStatus = result?.status || 'FAILED';
    results.push({ action: actionName, status: actionStatus });
    if (result?.logId) {
      logIds.push(result.logId);
    }

    if (actionStatus === 'SUCCESS') {
      successCount++;
    } else if (actionStatus === 'SKIPPED') {
      skippedCount++;
    } else {
      failureCount++;
    }

    if (multiActionDelayMs > 0 && i < actions.length - 1) {
      // eslint-disable-next-line no-await-in-loop
      await sleep(multiActionDelayMs);
    }
  }

  log('info', `${prefix}Multi-action integration completed`, {
    integrationId: integration.id,
    successCount,
    failureCount,
    skippedCount,
    results,
  });

  // Return overall status and record circuit breaker state
  let overallStatus;
  if (failureCount === 0 && successCount > 0) {
    overallStatus = 'SUCCESS';
    // CIRCUIT BREAKER: All actions succeeded - reset circuit
    await data.recordDeliverySuccess(integration.id);
  } else if (successCount > 0 && failureCount > 0) {
    overallStatus = 'PARTIAL_SUCCESS';
    // CIRCUIT BREAKER: Partial failure - treat as failure
    await data.recordDeliveryFailure(integration.id);
  } else if (failureCount === 0 && successCount === 0 && skippedCount > 0) {
    overallStatus = 'SKIPPED';
    // CIRCUIT BREAKER: Skipped actions should not count as failure
    await data.recordDeliverySuccess(integration.id, { trackOutcome: false });
  } else {
    overallStatus = 'FAILED';
    // CIRCUIT BREAKER: All actions failed - record failure
    await data.recordDeliveryFailure(integration.id);
  }

  return { status: overallStatus, logIds };
}

async function deliverToIntegrationUnguarded(
  integration,
  evt,
  isReplay = false,
  pollCount = 0,
  existingLogId = null,
  correlationId = null,
  returnLogId = false,
  options = {}
) {
  const prefix = pollCount > 0 ? `[POLL #${pollCount}] ` : '';
  const traceId = correlationId || generateCorrelationId();
  const buildResult = (status, logId = null, logIds = null, meta = null) =>
    returnLogId ? { status, logId, logIds, ...(meta && typeof meta === 'object' ? meta : {}) } : status;
  const forceDelivery = Boolean(options.forceDelivery || options.force || options.ignoreCircuit || evt?.forceDelivery);
  const allowBypassCircuit = forceDelivery && isReplay;
  const retryReason = options.retryReason || options.reason || null;
  const orgId = evt.orgId || integration.orgId;
  const buildAttemptDetails = (requestHeaders, targetUrl, httpMethod) => {
    if (!existingLogId) return null;
    return {
      attemptNumber: (evt.attempt_count || 0) + 1,
      requestHeaders: requestHeaders || null,
      targetUrl,
      httpMethod: httpMethod || 'POST',
      retryReason,
    };
  };

  // Create execution logger for new DLQ + trace viewer system
  const attemptLogger = createExecutionLogger({
    traceId,
    direction: 'OUTBOUND',
    triggerType: isReplay ? 'REPLAY' : 'EVENT',
    integrationConfigId: integration.id,
    integrationName: integration.name,
    eventType: evt.event_type,
    eventId: evt.eventId || evt.id || null,
    orgId,
    messageId: evt.eventId || evt.id || null,
    request: {
      url: integration.targetUrl,
      method: integration.httpMethod || 'POST',
      headers: {},
      body: evt.payload,
    },
    deliveryLeaseMs: Math.max(Number(config.worker?.inFlightRecoveryAfterMs) || 120_000, Number(integration.timeoutMs ?? config.worker?.timeoutMs ?? 10_000) + 30_000),
    // Retries must reuse the original execution log. Starting a fresh logger
    // here leaves the original RETRYING record eligible for another retry.
    executionLogId: existingLogId || null,
  });
  const executionLogger = options.fromDlqRetry ? dlqRetryLogger(attemptLogger) : attemptLogger;

  // Check if this is a multi-action integration (check early to avoid creating parent log)
  const isMultiAction = Array.isArray(integration.actions) && integration.actions.some((action) => action && typeof action === 'object' && !Array.isArray(action));

  // Start execution logging (non-blocking - failures won't stop delivery)
  // Skip creating parent log for multi-action integrations - each action will create its own log
  try {
  await (!isMultiAction
    ? executionLogger.start().catch((err) => {
        log('warn', 'Failed to start execution logger', { error: err.message, traceId });
        return null;
      })
    : Promise.resolve(null));

  // Use execution log ID for updates instead of creating new logs
  const logIdForUpdates = existingLogId || executionLogger.executionLogId;

  // Pipeline stages (src/stages): inline hooks around the send, and deferred work
  // written with each log update. A no-op for integrations without stages.
  const stages = isMultiAction
    ? NO_STAGES
    : createAttemptStages({
        integration,
        evt,
        orgId,
        attempt: (evt.attempt_count || 0) + 1,
        isTest: isTestEvent(evt),
        deliveryId: logIdForUpdates,
        traceId,
      });
  const recordAttempt = async (attemptRow) => {
    const payload = options.fromDlqRetry ? dlqRetryLogRow(attemptRow) : attemptRow;
    const recordedId = await recordAttemptLog(orgId, await stages.decorate(normaliseLogRow(payload)));
    await stages.drain(recordedId);
    return recordedId;
  };

  // What every log of this delivery carries; each exit adds what is its own.
  const baseLog = {
    id: logIdForUpdates,
    integrationConfigId: integration.id,
    integrationName: integration.name,
    eventId: evt.id || evt.eventId || null,
    eventType: evt.event_type,
    originalPayload: evt.payload,
    httpMethod: integration.httpMethod || 'POST',
    // A single send has one destination: the integration's implicit id (multi-action sends log per action).
    actionId: isMultiAction ? null : integration.primaryActionId || null,
    correlationId: traceId,
    traceId,
    _redactionAuthHeaders: authHeaderNames(integration),
  };

  // CIRCUIT BREAKER: Check if circuit is open before attempting delivery
  const circuitStatus = await data.checkCircuitState(integration.id);
  if (circuitStatus.isOpen && !allowBypassCircuit) {
    log('warn', `${prefix}Circuit breaker is OPEN - queuing for retry after recovery`, {
      correlationId: traceId,
      integrationId: integration.id,
      integrationName: integration.name,
      circuitState: circuitStatus.state,
      reason: circuitStatus.reason,
    });

    const circuitRecoveryMs = integration.circuitRecoveryTimeMs ?? 5 * 60 * 1000;
    const nextRetryAt = new Date(Date.now() + circuitRecoveryMs);
    const errorMessage = `${prefix}Circuit breaker OPEN: ${circuitStatus.reason}`;
    const circuitAttemptCount = (evt.attempt_count || 0) + 1;
    const circuitMaxRetries = retryCountOrDefault(integration);
    const circuitFinalStatus = circuitAttemptCount > circuitMaxRetries ? 'ABANDONED' : 'RETRYING';

    const logId = await recordAttempt({
      ...baseLog,
      status: circuitFinalStatus,
      responseStatus: null,
      gatewayOutcome: 'failed_before_send',
      partnerOutcome: 'not_applicable',
      responseTimeMs: 0,
      attemptCount: circuitAttemptCount,
      requestPayload: evt.payload,
      errorMessage,
      // Circuit-open retries are queued in failed_deliveries with nextRetryAt;
      // keep them out of the execution-log retry worker to avoid two senders.
      shouldRetry: false,
      targetUrl: integration.targetUrl || integration.actions?.[0]?.targetUrl,
      attemptDetails: buildAttemptDetails(
        null,
        integration.targetUrl || integration.actions?.[0]?.targetUrl,
        integration.httpMethod || 'POST'
      ),
      requestHeaders: null,
    });

    // Only queue in DLQ if still within retry budget (a DLQ retry already has its entry)
    if (circuitFinalStatus === 'RETRYING' && !options.fromDlqRetry) {
      const circuitError = new Error(errorMessage);
      circuitError.code = 'CIRCUIT_OPEN';
      circuitError.statusCode = 503;
      await dlqData
        .createDLQEntry({
          traceId,
          messageId: evt.id || evt.eventId || null,
          executionLogId: logId,
          integrationConfigId: integration.id,
          actionId: isMultiAction ? null : integration.primaryActionId || null,
          orgId,
          direction: 'OUTBOUND',
          payload: evt.payload,
          error: circuitError,
          maxRetries: retryCountOrDefault(integration),
          nextRetryAt, // pin retry to circuit recovery time
          retryStrategy: 'exponential',
          metadata: {
            circuitOpenedAt: integration.circuitOpenedAt,
            circuitRecoveryMs,
            eventType: evt.event_type,
          },
        })
        .catch((err) => log('warn', 'Failed to create DLQ entry for circuit-open event', { error: err.message }));
    }

    return buildResult(circuitFinalStatus, logId);
  }

  if (circuitStatus.isOpen && allowBypassCircuit) {
    log('warn', `${prefix}Force retry requested - bypassing OPEN circuit`, {
      correlationId: traceId,
      integrationId: integration.id,
      integrationName: integration.name,
      circuitState: circuitStatus.state,
      reason: circuitStatus.reason,
    });
  }

  log('debug', `${prefix}Circuit breaker check passed`, {
    correlationId: traceId,
    integrationId: integration.id,
    circuitState: circuitStatus.state,
  });

  // Handle multi-action integration (each action creates its own log, no parent log needed)
  if (isMultiAction) {
    const result = await deliverMultiActionIntegration(integration, evt, pollCount, traceId, executionLogger);
    if (typeof result === 'string') {
      return buildResult(result, null, null);
    }
    return buildResult(result.status, null, result.logIds || null);
  }

  // Legacy single-action integration delivery
  // Private-address authorization is enforced by requestFetchForOrg using the
  // organization allowlist; this preliminary check validates URL shape only.
  const urlCheck = validateTargetUrl(integration.targetUrl, { ...config.security, allowPrivate: true });
  if (!urlCheck.valid) {
    // Log validation step failure
    await executionLogger
      .addStep('url_validation', {
        status: 'failed',
        durationMs: 0,
        error: { message: urlCheck.reason },
      })
      .catch(() => {});

    const logId = await recordAttempt({
      ...baseLog,
      status: 'FAILED',
      responseStatus: null,
      gatewayOutcome: 'failed_before_send',
      partnerOutcome: 'not_applicable',
      responseTimeMs: 0,
      attemptCount: (evt.attempt_count || 0) + 1,
      requestPayload: evt.payload,
      errorMessage: `${prefix}${urlCheck.reason}`,
      targetUrl: integration.targetUrl,
      attemptDetails: buildAttemptDetails(logIdForUpdates, integration.targetUrl, integration.httpMethod || 'POST'),
      // Request details (not available yet at URL validation stage)
      requestHeaders: null,
    });
    // CIRCUIT BREAKER: Don't trip circuit for URL validation errors (business logic failure)
    await data.recordDeliveryFailure(integration.id, { shouldTripCircuit: false });

    // Mark execution as failed with DLQ entry
    const error = new Error(urlCheck.reason);
    error.code = 'INVALID_URL';
    await executionLogger
      .fail(error, {
        payload: evt.payload,
        statusCode: 400,
      })
      .catch(() => {});

    return buildResult('FAILED', logId);
  }

  // Log successful URL validation
  await executionLogger
    .addStep('url_validation', {
      status: 'success',
      durationMs: 0,
    })
    .catch(() => {});

  const start = Date.now();
  let transformed = evt.payload;
  let errorMessage;
  let transformationSkipReason = null;
  const transformStart = Date.now();
  try {
    if (Object.prototype.hasOwnProperty.call(options, 'preparedPayload')) {
      transformed = options.preparedPayload;
    } else {
      transformed = await applyTransform(integration, evt.payload, {
        eventType: evt.event_type,
        orgId,
      });
    }
    const transformedIsNull = transformed === null || isTransformationSkipped(transformed);
    transformationSkipReason = getTransformationSkipReason(transformed);
    // Log transformation (success or skipped)
    await executionLogger
      .addStep('transformation', {
        status: transformedIsNull ? 'warning' : 'success',
        durationMs: Date.now() - transformStart,
        metadata: { result: transformedIsNull ? 'skipped' : 'transformed' },
      })
      .catch(() => {});
  } catch (err) {
    errorMessage = `${prefix}Transform failed: ${err.message}`;
    log('error', errorMessage, {
      integrationId: integration.id,
      integrationName: integration.name,
      eventType: evt.event_type,
      pollCount,
      stack: err.stack,
    });

    // Log transformation failure
    await executionLogger
      .addStep('transformation', {
        status: 'failed',
        durationMs: Date.now() - transformStart,
        error: { message: err.message, stack: err.stack },
      })
      .catch(() => {});
  }

  if (errorMessage) {
    const logId = await recordAttempt({
      ...baseLog,
      status: 'FAILED',
      responseStatus: null,
      gatewayOutcome: 'failed_before_send',
      partnerOutcome: 'not_applicable',
      responseTimeMs: Date.now() - start,
      attemptCount: (evt.attempt_count || 0) + 1,
      requestPayload: transformed,
      errorMessage,
      targetUrl: integration.targetUrl,
      attemptDetails: buildAttemptDetails(logIdForUpdates, integration.targetUrl, integration.httpMethod || 'POST'),
      // Request details (not available yet at transformation stage)
      requestHeaders: null,
    });
    // CIRCUIT BREAKER: Don't trip circuit for transformation errors (business logic failure)
    await data.recordDeliveryFailure(integration.id, { shouldTripCircuit: false });

    // Mark execution as failed with DLQ entry
    const error = new Error(errorMessage);
    error.code = 'TRANSFORMATION_ERROR';
    await executionLogger
      .fail(error, {
        payload: evt.payload,
        statusCode: 500,
      })
      .catch(() => {});

    return buildResult('FAILED', logId);
  }

  if (transformed === null || isTransformationSkipped(transformed)) {
    const skipMessage = `${prefix}Skipping delivery: ${transformationSkipReason || 'transformation returned null'}`;
    log('info', skipMessage, {
      integrationId: integration.id,
      integrationName: integration.name,
      eventType: evt.event_type,
    });

    const logId = await recordAttempt({
      ...baseLog,
      status: 'SKIPPED',
      responseStatus: 204,
      responseTimeMs: Date.now() - start,
      attemptCount: (evt.attempt_count || 0) + 1,
      requestPayload: null,
      errorMessage: skipMessage,
      targetUrl: integration.targetUrl,
      attemptDetails: buildAttemptDetails(logIdForUpdates, integration.targetUrl, integration.httpMethod || 'POST'),
      requestHeaders: null,
    });

    await data.recordDeliverySuccess(integration.id, { trackOutcome: false });
    await executionLogger.updateStatus('skipped').catch(() => {});

    return buildResult('SKIPPED', logId, null, {
      skipReason: transformationSkipReason || 'transformation returned null',
    });
  }

  // Pre-delivery checks: URLs the target will fetch itself must be reachable first
  const legacyChecks = checkBeforeDelivery(integration.preDeliveryChecks, {
    requestPayload: transformed,
    eventPayload: evt.payload,
    urlOptions: config.security,
    orgId: evt.orgId || integration.orgId,
    executionLogger,
  });
  // While migrating, the stage that takes them over runs alongside and is compared.
  const shadowChecks = stages.shadow('preDeliveryChecks', {
    request: { target: integration.targetUrl, method: integration.httpMethod || 'POST', body: transformed },
    legacy: legacyChecks.then(preDeliveryDecision),
  });
  let checkFailure = await legacyChecks;
  await shadowChecks;

  // before_send stages see the transformed request; a gate can skip, fail or
  // (when the stage allows it) retry the delivery. Nothing has been sent yet.
  let gate = { proceed: true, headers: {}, query: {}, body: transformed };
  if (!checkFailure) {
    gate = await stages.beforeSend({ target: integration.targetUrl, method: integration.httpMethod || 'POST', body: transformed });
    if (!gate.proceed && gate.status === 'SKIPPED') {
      const skipMessage = `${prefix}Skipping delivery: ${gate.message}`;
      const logId = await recordAttempt({
        ...baseLog,
        status: 'SKIPPED',
        responseStatus: 204,
        responseTimeMs: Date.now() - start,
        attemptCount: (evt.attempt_count || 0) + 1,
        requestPayload: transformed,
        errorMessage: skipMessage,
        targetUrl: integration.targetUrl,
        attemptDetails: buildAttemptDetails(logIdForUpdates, integration.targetUrl, integration.httpMethod || 'POST'),
        requestHeaders: null,
      });
      await data.recordDeliverySuccess(integration.id, { trackOutcome: false });
      await executionLogger.updateStatus('skipped').catch(() => {});
      return buildResult('SKIPPED', logId, null, { skipReason: gate.message });
    }
    if (!gate.proceed) {
      checkFailure = { errorMessage: gate.message, retryable: gate.status === 'RETRYING', responseStatus: null, code: 'STAGE_GATE_FAILED' };
    }
  }
  if (checkFailure) {
    const attemptCount = (evt.attempt_count || 0) + 1;
    const maxRetries = retryCountOrDefault(integration);
    const retryable = checkFailure.retryable && !isTestEvent(evt);
    const finalStatus = !retryable ? 'FAILED' : attemptCount > maxRetries ? 'ABANDONED' : 'RETRYING';
    let errorMessage = `${prefix}${checkFailure.errorMessage}`;
    if (finalStatus === 'ABANDONED') {
      errorMessage = `${errorMessage} - Max retries (${maxRetries}) reached`;
    }
    log('warn', errorMessage, { integrationId: integration.id, integrationName: integration.name, finalStatus });

    const logId = await recordAttempt({
      ...baseLog,
      status: finalStatus,
      responseStatus: checkFailure.responseStatus,
      responseTimeMs: Date.now() - start,
      attemptCount,
      requestPayload: transformed,
      errorMessage,
      shouldRetry: finalStatus === 'RETRYING',
      targetUrl: integration.targetUrl,
      attemptDetails: buildAttemptDetails(logIdForUpdates, integration.targetUrl, integration.httpMethod || 'POST'),
      requestHeaders: null,
    });

    // The check or gate failed, not the target: never trip the target's circuit.
    await data.recordDeliveryFailure(integration.id, { shouldTripCircuit: false, lastErrorMessage: errorMessage });

    if (finalStatus === 'RETRYING') {
      await executionLogger.updateStatus('retrying').catch(() => {});
    } else {
      const error = new Error(errorMessage);
      error.code = checkFailure.code || 'PRE_DELIVERY_CHECK_FAILED';
      error.statusCode = checkFailure.responseStatus || null;
      await executionLogger
        .fail(error, {
          payload: evt.payload,
          statusCode: checkFailure.responseStatus || null,
          // A permanent failure (e.g. the linked document cannot be produced)
          // fails the same way again, so only abandoned retries reach the DLQ.
          createDLQ: finalStatus === 'ABANDONED',
        })
        .catch(() => {});
    }

    return buildResult(finalStatus, logId);
  }
  // The message as the Send step completed it (its message fields set).
  transformed = gate.body;

  // Rate limit check (per integration)
  if (integration.rateLimits?.enabled) {
    const rateStart = Date.now();
    try {
      const rateResult = await checkRateLimit(integration.id, orgId, integration.rateLimits);
      const durationMs = Date.now() - rateStart;
      const maxRequests = integration.rateLimits.maxRequests || 100;
      const windowSeconds = integration.rateLimits.windowSeconds || 60;

      await executionLogger
        .addStep('rate_limit', {
          status: rateResult.allowed ? 'success' : 'failed',
          durationMs,
          metadata: {
            remaining: rateResult.remaining,
            resetAt: rateResult.resetAt,
            maxRequests,
            windowSeconds,
          },
          error: rateResult.allowed ? null : { message: 'Rate limit exceeded' },
        })
        .catch(() => {});

      if (!rateResult.allowed) {
        const attemptCount = (evt.attempt_count || 0) + 1;
        const retryAfter = rateResult.retryAfter ? `, retry after ${rateResult.retryAfter}s` : '';
        const errorMessage = `${prefix}Rate limit exceeded${retryAfter}`;

        const logId = await recordAttempt({
          ...baseLog,
          status: 'RETRYING',
          responseStatus: null,
          gatewayOutcome: 'failed_before_send',
          partnerOutcome: 'not_applicable',
          responseTimeMs: 0,
          attemptCount,
          requestPayload: transformed,
          errorMessage,
          shouldRetry: true,
          targetUrl: integration.targetUrl,
          attemptDetails: buildAttemptDetails(null, integration.targetUrl, integration.httpMethod || 'POST'),
          requestHeaders: null,
        });

        await executionLogger.updateStatus('retrying').catch(() => {});
        return buildResult('RETRYING', logId);
      }
    } catch (error) {
      log('warn', 'Rate limit check failed', {
        integrationId: integration.id,
        error: error.message,
      });
    }
  }

  // Declare variables before try block for catch block access
  let headers = null;
  let messageId = null;
  let timestamp = null;
  let signatureHeaders = null;
  let acceptedResponseStatus = null;
  // True from the moment the request is handed to the network (see deliverSingleAction).
  let requestDispatched = false;
  const isTest = isTestEvent(evt);

  try {
    const controller = new AbortController();
    linkAbortSignal(controller, options.signal || evt.signal);
    executionLogger.attachDeliveryAbortController?.(controller);
    const timeout = integration.timeoutMs ?? config.worker?.timeoutMs ?? 10000;
    const timer = setTimeout(() => controller.abort(), timeout);

    // Build headers with authentication
    const httpMethod = integration.httpMethod || 'POST';
    headers = await buildAuthHeaders(integration, httpMethod, integration.targetUrl);
    headers['Content-Type'] = 'application/json';
    // The Send step's bindings: values from before_send stages (a token, for example).
    Object.assign(headers, gate.headers);
    // Replaying an inbound call: send its {{partnerId}}-style customHeaders again, as the live call did.
    if (integration.direction === 'INBOUND' && evt.isReplay) {
      Object.assign(
        headers,
        resolveReplayCustomHeaders(integration.customHeaders, evt.inboundHeaders, evt.priorUpstreamHeaders)
      );
    }
    if (options.extraHeaders) Object.assign(headers, options.extraHeaders);
    // DISTRIBUTED TRACING: Add correlation ID header
    headers['X-Correlation-ID'] = traceId;
    headers['X-Trace-ID'] = traceId;
    setDeliveryIdempotencyKey(headers, evt, traceId);
    setDemoRunKey(headers, integration, evt);

    // TOKEN QUERY PARAM: If auth config specifies tokenLocation=query, move token from header to URL
    const legacyAuthCfg = integration.outgoingAuthConfig || integration.authConfig;
    let legacyRequestUrl = withQuery(integration.targetUrl, gate.query);
    if (legacyAuthCfg?.tokenLocation === 'query' && legacyAuthCfg?.tokenQueryParamName) {
      const paramName = legacyAuthCfg.tokenQueryParamName;
      const headerName = legacyAuthCfg.tokenHeaderName || 'Authorization';
      const headerValue = headers[headerName] || '';
      const token = headerValue.replace(/^Bearer\s+/i, '').trim();
      if (token) {
        const sep = legacyRequestUrl.includes('?') ? '&' : '?';
        legacyRequestUrl = `${legacyRequestUrl}${sep}${paramName}=${encodeURIComponent(token)}`;
        delete headers[headerName];
      }
    }

    // WEBHOOK SIGNING: Generate signature for payload authentication

    if (integration.enableSigning && integration.signingSecrets && integration.signingSecrets.length > 0) {
      try {
        messageId = uuidv4(); // Unique message identifier
        timestamp = Math.floor(Date.now() / 1000); // Unix timestamp in seconds
        const payloadString = JSON.stringify(transformed); // Payload as string

        // Generate signature headers (supports multiple secrets for rotation)
        signatureHeaders = generateSignatureHeaders(integration.signingSecrets, messageId, timestamp, payloadString);

        // Add signature headers to request
        Object.assign(headers, signatureHeaders);

        log('debug', `${prefix}Integration signature generated`, {
          messageId,
          timestamp,
          integrationId: integration.id,
          integrationName: integration.name,
          secretCount: integration.signingSecrets.length,
        });
      } catch (signError) {
        log('error', `${prefix}Failed to generate integration signature`, {
          error: signError.message,
          integrationId: integration.id,
          integrationName: integration.name,
        });
        const error = new Error(`Signing is enabled but signature generation failed: ${signError.message}`);
        error.code = 'SIGNING_FAILED';
        throw error;
      }
    }

    const httpStart = Date.now();
    requestDispatched = true;
    const resp = await sendWithTokenRetry({ headers, url: legacyRequestUrl }, (url) => requestFetchForOrg(url, {
      method: httpMethod,
      headers,
      body: JSON.stringify(transformed),
      signal: controller.signal,
    }, evt.orgId || integration.orgId));
    if (resp.status >= 200 && resp.status < 300) acceptedResponseStatus = resp.status;
    clearTimeout(timer);
    const responseTimeMs = Date.now() - start;
    const httpDuration = Date.now() - httpStart;
    let statusOk = resp.status >= 200 && resp.status < 300;
    const attemptCount = (evt.attempt_count || 0) + 1;

    // RESPONSE TRANSFORMATION: run after 2xx to normalize body and detect business-level failures.
    // Works for any API regardless of how it signals errors (body field, envelope, etc.).
    // Script can call skip(reason) to mark the delivery failed. It is not resent automatically.
    let responseTransformSkip = null;
    if (statusOk && integration.responseTransformation) {
      try {
        const bodyText = await resp
          .clone()
          .text()
          .catch(() => '');
        let parsedBody;
        try {
          parsedBody = JSON.parse(bodyText);
        } catch {
          parsedBody = bodyText;
        }
        const transformedResponse = await applyResponseTransform(integration, parsedBody, {
          orgId: evt.orgId || integration.orgId,
          orgUnitRid: evt.orgUnitRid || integration.orgUnitRid,
          eventType: evt.event_type,
        });
        if (isTransformationSkipped(transformedResponse)) {
          const skipReason = getTransformationSkipReason(transformedResponse);
          responseTransformSkip = { message: skipReason, shouldRetry: false };
          log('warn', `${prefix}Reply script says the receiver rejected the request`, {
            correlationId: traceId,
            integrationId: integration.id,
            reason: skipReason,
          });
        }
      } catch (err) {
        log('warn', `${prefix}Response transformation error`, { error: err.message });
      }
    }

    // While migrating, the stage that takes over the response transform runs alongside.
    if (stages.hasShadow('responseTransformation')) {
      const answer = await resp
        .clone()
        .text()
        .catch(() => '');
      await stages.shadow('responseTransformation', {
        response: deliveryResponse({ status: resp.status, headers: headersObject(resp), body: answer }),
        legacy: responseDecision(responseTransformSkip),
      });
    }

    // The request is accepted already; stage outcomes live in stageRecords.
    await afterHttpResponse(stages, resp);

    // Log HTTP request step
    await executionLogger
      .addStep('http_request', {
        status: statusOk ? 'success' : 'failed',
        durationMs: httpDuration,
        metadata: {
          statusCode: resp.status,
          method: httpMethod,
          url: integration.targetUrl,
        },
        error: statusOk ? null : { message: responseTransformSkip?.message || `HTTP ${resp.status}` },
      })
      .catch(() => {});

    // Check for token expiration in 200 OK responses (some APIs return errors in response body)
    let tokenExpiredInBody = false;
    if (statusOk && integration.outgoingAuthConfig?.tokenExpirationDetection?.enabled) {
      try {
        const { extractValueByPath } = require('./auth-helper');
        const responseBody = await safeRead(resp);
        const detection = integration.outgoingAuthConfig.tokenExpirationDetection;

        // Extract value from response using configured path
        const extractedValue = extractValueByPath(responseBody, detection.responseBodyPath || 'error');

        // Check if extracted value matches any configured expiration values
        if (extractedValue && detection.expirationValues && detection.expirationValues.length > 0) {
          const valueStr = String(extractedValue).toLowerCase();
          const isExpired = detection.expirationValues.some((expVal) =>
            valueStr.includes(String(expVal).toLowerCase())
          );

          if (isExpired) {
            tokenExpiredInBody = true;
            log('info', 'Token expiration detected in 200 OK response body', {
              integrationId: integration._id?.toString(),
              extractedValue,
              bodyPath: detection.responseBodyPath,
              expirationValues: detection.expirationValues,
            });
          }
        }
      } catch (err) {
        log('warn', 'Failed to check token expiration in response body', {
          integrationId: integration._id?.toString(),
          error: err.message,
        });
      }
    }

    // Industry-standard status code intelligence
    let shouldRetry = false;
    let errorMessage = statusOk ? null : 'Non-2xx response';

    // Handle token expiration detected in 200 OK response body
    if (tokenExpiredInBody) {
      // The receiver has already accepted this request with 2xx. Refreshing
      // credentials is useful for the next event, but replaying this one can
      // duplicate the accepted side effect.
      shouldRetry = false;
      errorMessage = null;

      // Clear cached token for OAuth2/Custom auth (async, don't wait)
      if (integration.outgoingAuthType === 'OAUTH2' || integration.outgoingAuthType === 'CUSTOM') {
        const { clearCachedToken } = require('./auth-helper');
        clearCachedToken(integration).catch((err) => {
          log('warn', 'Failed to clear cached token after body expiration detection', {
            integrationId: integration._id?.toString(),
            error: err.message,
          });
        });
        log('info', 'Cleared cached token after detecting expiration in response body', {
          integrationId: integration._id?.toString(),
          authType: integration.outgoingAuthType,
        });
      }
    } else if (responseTransformSkip) {
      // The receiver answered 2xx, but its reply says it rejected the request. Never
      // resend by itself: the request did arrive, so a person decides.
      statusOk = false;
      shouldRetry = false;
      errorMessage = `${prefix}${responseTransformSkip.message}`;
    } else if (!statusOk) {
      if (resp.status >= 500) {
        shouldRetry = true; // Server errors - retry
        errorMessage = `${prefix}Server error: ${resp.status}`;
      } else if (resp.status === 429) {
        shouldRetry = true; // Rate limit - retry with longer delay
        errorMessage = `${prefix}Rate limited`;
      } else if (resp.status === 401 || resp.status === 403) {
        // Authentication/authorization errors - clear cached token and retry
        shouldRetry = true;
        errorMessage = `${prefix}Auth error: ${resp.status} - Token may be expired`;

        // Clear cached token for OAuth2/Custom auth (async, don't wait)
        if (integration.outgoingAuthType === 'OAUTH2' || integration.outgoingAuthType === 'CUSTOM') {
          const { clearCachedToken } = require('./auth-helper');
          clearCachedToken(integration).catch((err) => {
            log('warn', 'Failed to clear cached token after auth error', {
              integrationId: integration._id?.toString(),
              status: resp.status,
              error: err.message,
            });
          });
          log('info', 'Cleared cached token after auth error', {
            integrationId: integration._id?.toString(),
            status: resp.status,
            authType: integration.outgoingAuthType,
          });
        }
      } else if (resp.status >= 400 && resp.status < 500) {
        shouldRetry = false; // Client errors - don't retry
        errorMessage = `${prefix}Client error: ${resp.status}`;
      }
    }
    // Response rules (optional, per action or integration) decide when the
    // status alone is not the truth, e.g. a 200 whose body says it failed.
    let responseRuleVerdict = responseTransformSkip && !statusOk ? { outcome: 'PERMANENT', reason: responseTransformSkip.message } : null;
    const responseRules = integration.responseRules;
    if (Array.isArray(responseRules) && responseRules.length > 0) {
      const ruleBody = await resp.clone().text().catch(() => '');
      const matchedRule = evaluateResponseRules(responseRules, { status: resp.status, bodyText: ruleBody });
      if (matchedRule) {
        responseRuleVerdict = matchedRule;
        statusOk = responseRuleVerdict.outcome === 'SUCCESS';
        shouldRetry = responseRuleVerdict.outcome === 'RETRY';
        errorMessage = statusOk ? null : `${prefix}${responseRuleVerdict.reason} (HTTP ${resp.status})`;
      }
    }
    if (isTest && !statusOk) {
      shouldRetry = false;
      errorMessage = `${prefix}Test event - not retrying`;
    }

    // Check if we've reached max retries and mark as ABANDONED
    // Note: attemptCount is already incremented (current attempt)
    // maxRetries is the TOTAL number of attempts allowed
    // So if maxRetries=3, we allow attempts 1, 2, 3 (stop at 4)
    const maxRetries = retryCountOrDefault(integration);
    let finalStatus = statusOk ? 'SUCCESS' : shouldRetry ? 'RETRYING' : 'FAILED';
    if (shouldRetry && attemptCount > maxRetries) {
      finalStatus = 'ABANDONED';
      errorMessage = `${errorMessage} - Max retries (${maxRetries}) reached`;
    }

    // A response body can be read once: read it here and reuse the text.
    const responseBodyText = await safeRead(resp);

    const logId = await recordAttempt({
      ...baseLog,
      status: finalStatus,
      responseStatus: resp.status,
      responseTimeMs,
      attemptCount,
      requestPayload: transformed,
      responseBody: responseBodyText,
      errorMessage: errorMessage,
      shouldRetry: shouldRetry && attemptCount <= maxRetries, // Don't retry if exceeded max
      targetUrl: integration.targetUrl,
      attemptDetails: buildAttemptDetails(logIdForUpdates, integration.targetUrl, httpMethod),
      // Request details for debugging
      requestHeaders: headers,
      // Integration signing audit trail
      messageId,
      timestamp,
      signature: signatureHeaders ? signatureHeaders['X-Integration-Signature'] : null,
      signatureHeaders,
    });

    // CIRCUIT BREAKER: Record success or failure based on final status
    if (statusOk) {
      await data.recordDeliverySuccess(integration.id);

      // Mark execution as successful
      await executionLogger
        .success({
          response: {
            statusCode: resp.status,
            body: await safeRead(resp),
          },
        })
        .catch(() => {});

      // Accepted is not delivered: queue the provider status check if this integration has one.
      if (integration.deliveryFollowUp?.enabled && !isTest) {
        await scheduleFollowUp({
          orgId,
          logId,
          integration,
          statusCode: resp.status,
          responseBody: responseBodyText,
        });
      }

      return buildResult('SUCCESS', logId, null, { responseStatus: resp.status });
    } else {
      // Only trip circuit breaker on infrastructure failures (5xx errors), not business logic failures (4xx errors)
      const shouldTripCircuit = resp.status >= 500 || resp.status === 429; // 5xx or rate limit
      await data.recordDeliveryFailure(integration.id, { shouldTripCircuit, lastErrorMessage: errorMessage });

      // Mark execution as failed with DLQ entry (only if not retrying or already at max retries)
      if (!shouldRetry || attemptCount > maxRetries) {
        const error = new Error(errorMessage || `HTTP ${resp.status}`);
        error.code = responseRuleVerdict && responseRuleVerdict.outcome !== 'SUCCESS' ? `RESPONSE_RULE_${responseRuleVerdict.outcome}` : resp.status === 429 ? 'RATE_LIMIT' : resp.status >= 500 ? 'SERVER_ERROR' : 'CLIENT_ERROR';
        error.statusCode = resp.status;
        await executionLogger
          .fail(error, {
            payload: evt.payload,
            statusCode: resp.status,
            response: { statusCode: resp.status, body: await safeRead(resp) },
          })
          .catch(() => {});
      } else {
        // For retrying status, update execution log but don't create DLQ yet
        await executionLogger.updateStatus('retrying').catch(() => {});
      }

      if (shouldRetry) {
        return buildResult('RETRYING', logId, null, { responseStatus: resp.status });
      } else {
        return buildResult('FAILED', logId, null, { responseStatus: resp.status });
      }
    }
  } catch (err) {
    if (acceptedResponseStatus !== null) {
      log('error', 'Post-accept processing failed; preserving accepted delivery outcome', {
        integrationId: integration.id,
        eventType: evt.event_type,
        responseStatus: acceptedResponseStatus,
        error: err.message,
      });
      await executionLogger.success({ response: { statusCode: acceptedResponseStatus } }).catch(() => {});
      return buildResult('SUCCESS', logIdForUpdates, null, { responseStatus: acceptedResponseStatus });
    }
    const catchErrorMessage = `${prefix}${err.message}`;
    log('error', catchErrorMessage, {
      integrationId: integration.id,
      integrationName: integration.name,
      eventType: evt.event_type,
      pollCount,
      stack: err.stack,
    });

    // Log HTTP request failure
    await executionLogger
      .addStep('http_request', {
        status: 'failed',
        durationMs: Date.now() - start,
        error: { message: err.message, stack: err.stack, code: err.code },
      })
      .catch(() => {});

    // Network/connection errors should be retried (timeout, DNS, connection refused, etc.)
    // These are transient errors, not permanent failures like 4xx client errors
    const attemptCount = (evt.attempt_count || 0) + 1;
    const maxRetries = retryCountOrDefault(integration);
    // isTest is already defined earlier in the try block
    const isSigningFailure = err.code === 'SIGNING_FAILED';
    const finalStatus = isTest || isSigningFailure ? 'FAILED' : attemptCount > maxRetries ? 'ABANDONED' : 'RETRYING';
    const finalErrorMessage = isTest
      ? `${catchErrorMessage} - Test event (no retry)`
      : isSigningFailure
        ? `${catchErrorMessage} - Signing configuration error (no retry)`
        : attemptCount > maxRetries
          ? `${catchErrorMessage} - Max retries (${maxRetries}) reached`
          : catchErrorMessage;

    const lostAnswer = isSigningFailure || !requestDispatched ? 'before_send' : classifySendError(err);
    const logId = await recordAttempt({
      ...baseLog,
      status: finalStatus,
      responseStatus: null,
      ...(lostAnswer === 'before_send'
        ? { gatewayOutcome: 'failed_before_send', partnerOutcome: 'not_applicable' }
        : { gatewayOutcome: 'sent', partnerOutcome: lostAnswer === 'outcome_unknown' ? 'unknown' : 'no_answer', partnerEvidence: { kind: 'http' } }),
      shouldRetry: finalStatus === 'RETRYING',
      responseTimeMs: Date.now() - start,
      attemptCount,
      requestPayload: transformed,
      errorMessage: finalErrorMessage,
      targetUrl: integration.targetUrl,
      attemptDetails: buildAttemptDetails(logIdForUpdates, integration.targetUrl, integration.httpMethod || 'POST'),
      // Request details
      requestHeaders: headers || null,
      // Integration signing audit trail
      messageId,
      timestamp,
      signature: signatureHeaders ? signatureHeaders['X-Integration-Signature'] : null,
      signatureHeaders,
    });

    // CIRCUIT BREAKER: Always record failure on exceptions
    await data.recordDeliveryFailure(integration.id, { lastErrorMessage: err?.message });

    // Mark execution as failed with DLQ entry (only if not retrying or already at max retries)
    if (finalStatus !== 'RETRYING') {
      const error = new Error(err.message);
      error.code = err.code || (err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR');
      error.stack = err.stack;
      error.statusCode = 500;
      await executionLogger
        .fail(error, {
          payload: evt.payload,
          statusCode: 500,
          // With automatic retries switched off, a dead letter must not resend what may have arrived.
          ...(maxRetries === 0 && lostAnswer === 'outcome_unknown' ? { outcomeUnknown: true } : {}),
        })
        .catch(() => {});
    } else {
      // For retrying status, update execution log but don't create DLQ yet
      await executionLogger.updateStatus('retrying').catch(() => {});
    }

    const sendFailure = isSigningFailure || !requestDispatched ? 'no_answer' : classifySendError(err);
    return buildResult(finalStatus, logId, null, sendFailure === 'outcome_unknown' ? { outcomeUnknown: true } : { noAnswer: true });
  }
  } finally {
    await Promise.resolve(executionLogger.releaseDeliveryLease?.()).catch(() => {});
  }
}

// --- Duplicate protection owned by the gateway (data/delivery-keys) ---------
// The key is the same Idempotency-Key the destination receives, scoped to the
// org, integration and action. Skipped: operator replays (deliberate resends),
// test events, and events with no stable id (logged as unprotected).
function duplicateGuardKey(integration, evt, actionIndex, options = {}) {
  if (config.delivery?.duplicateGuard === false || options.skipDuplicateGuard) return null;
  if (isTestEvent(evt)) return null;
  const supplied = options.extraHeaders && Object.entries(options.extraHeaders)
    .find(([name]) => name.toLowerCase() === 'idempotency-key');
  const identity = supplied ? supplied[1] : (evt.eventId || evt.id);
  if (!identity) {
    log('warn', 'Delivery has no stable event id: duplicate protection does not apply', { integrationId: integration.id });
    return null;
  }
  return deliveryKeys.buildDeliveryKey({
    orgId: evt.orgId || integration.orgId, integrationId: integration.id, actionIndex, idempotencyKey: identity,
  });
}

// The guard never holds a delivery hostage: a slow or unreachable store gives up quickly.
const DUPLICATE_GUARD_TIMEOUT_MS = 3000;
function guardStep(promise, step) {
  return withTimeout(promise, config.delivery?.duplicateGuardTimeoutMs || DUPLICATE_GUARD_TIMEOUT_MS, `duplicate guard ${step}`);
}

async function withDuplicateGuard(key, send, skippedResult) {
  if (!key) return send();
  let claim;
  try {
    claim = await guardStep(deliveryKeys.claimDelivery(key, { leaseMs: config.delivery?.duplicateGuardLeaseMs || undefined }), 'claim');
  } catch (error) {
    // Never block a delivery because the guard store is unreachable; say so.
    log('error', 'Duplicate protection unavailable; sending without it', { key, error: error.message });
    return send();
  }
  if (!claim.claimed) {
    const reason = claim.reason === 'ALREADY_SENT'
      ? `Already delivered for this event${claim.logId ? ` (log ${claim.logId})` : ''}`
      : 'Another worker is sending this event now';
    log('info', 'Duplicate send prevented', { key, reason });
    return skippedResult(reason, claim.logId || null, claim.reason === 'IN_PROGRESS');
  }
  let result;
  try {
    result = await send();
  } catch (error) {
    await guardStep(deliveryKeys.releaseDelivery(key, claim.token), 'release').catch(() => {});
    throw error;
  }
  const status = typeof result === 'string' ? result : result && result.status;
  const logId = result && typeof result === 'object' ? (result.logId || (result.logIds || [])[0] || null) : null;
  if (status === 'SUCCESS') await guardStep(deliveryKeys.markDeliverySent(key, claim.token, { logId }), 'markSent').catch((e) => log('error', 'Could not record a sent delivery', { key, error: e.message }));
  else await guardStep(deliveryKeys.releaseDelivery(key, claim.token), 'release').catch(() => {});
  return result;
}

// A replay is an operator's deliberate resend, so it is never blocked.
function isOperatorReplay(isReplay, options = {}, evt = {}) {
  return Boolean(isReplay || options.triggerType === 'REPLAY' || options.forceDelivery || evt.forceDelivery);
}

async function deliverSingleAction(integration, action, evt, pollCount = 0, actionIndex = 0, correlationId = null, executionLogger = null, options = {}) {
  const key = isOperatorReplay(false, options, evt) ? null : duplicateGuardKey(integration, evt, actionIndex, options);
  return withDuplicateGuard(
    key,
    () => deliverSingleActionUnguarded(integration, action, evt, pollCount, actionIndex, correlationId, executionLogger, options),
    (reason, logId, inProgress) => ({ status: 'SKIPPED', logId, skipReason: reason, duplicate: true, ...(inProgress ? { inProgress } : {}) })
  );
}

async function deliverToIntegration(integration, evt, isReplay = false, pollCount = 0, existingLogId = null, correlationId = null, returnLogId = false, options = {}) {
  const isMultiAction = Array.isArray(integration.actions) && integration.actions.some((a) => a && typeof a === 'object' && !Array.isArray(a));
  const run = () => deliverToIntegrationUnguarded(integration, evt, isReplay, pollCount, existingLogId, correlationId, returnLogId, options);
  if (isMultiAction || isOperatorReplay(isReplay, options, evt)) return run(); // multi-action: guarded per action
  return withDuplicateGuard(
    duplicateGuardKey(integration, evt, null, options),
    run,
    (reason, logId, inProgress) => (returnLogId ? { status: 'SKIPPED', logId, logIds: null, skipReason: reason, duplicate: true, ...(inProgress ? { inProgress } : {}) } : 'SKIPPED')
  );
}

module.exports = {
  resolveMultiActionDelayMs,
  deliverSingleAction,
  deliverMultiActionIntegration,
  deliverToIntegration,
};
