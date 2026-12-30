const { createMongoChangeWakeup } = require('../services/mongo-change-wakeup');
const mongodb = require('../mongodb');
const { requestAxiosForOrg } = require('../services/destination-http-client');
const { log } = require('../logger');
const dlqData = require('../data/dlq');
const { assertReplayPayloadSafe } = require('../utils/replay-payload-safety');

/**
 * Detect credential/auth errors by code or message — these should never be retried.
 */
function isCredentialError(entry) {
  if (entry.error && entry.error.code === 'AUTH_ERROR') return true;
  const msg = entry.error && entry.error.message ? entry.error.message.toLowerCase() : '';
  return (
    msg.includes('invalid login') ||
    msg.includes('too many login attempts') ||
    msg.includes('username and password not accepted') ||
    msg.includes('authentication failed') ||
    msg.includes('authentication unsuccessful') ||
    msg.includes('535 ') ||
    msg.includes('534 ') ||
    msg.includes('530 ')
  );
}
const { getDbSafe } = require('../mongodb');
const executionLogsData = require('../data/execution-logs');
const data = require('../data');
const { buildAuthHeaders } = require('./auth-helper');
const { resolveCustomHeaders } = require('../utils/custom-headers');
const transformer = require('../services/transformer');
const { mapIntegrationFromMongo } = require('../data/helpers');
const { scheduledIdempotencyKey } = require('../utils/scheduled-idempotency-key');
const { deliverSingleAction, deliverToIntegration } = require('./delivery-engine');
const { maskSensitiveData } = require('../utils/mask');
const { resolveDestination, CHANGED } = require('./resolve-destination');
const {
  markWorkerRunError,
  markWorkerRunStart,
  markWorkerRunSuccess,
  setWorkerState,
  stopWorker,
} = require('../worker-heartbeat');
const { beginRun } = require('../services/self-restart');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DLQ_RETRY_CONCURRENCY = Number(process.env.DLQ_RETRY_CONCURRENCY) || 5;
const DLQ_BATCH_DELAY_MS = Number(process.env.DLQ_BATCH_DELAY_MS) || 500;
const TOKEN_AUTH_TYPES = new Set(['OAUTH2', 'CUSTOM']);
const MAX_LOG_RESPONSE_BODY_CHARS = 250000;
const { applyTransform, applyResponseTransform } = transformer;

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

const resolveHttpMethod = (integration) => String(integration?.httpMethod || 'POST').toUpperCase();

const resolveTimeoutMs = (integration) => {
  const raw = Number(integration?.timeoutMs ?? integration?.timeout);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return 30000;
};

const resolveContentType = (integration) => {
  const raw = integration?.contentType;
  if (!raw || typeof raw !== 'string') return 'application/json';
  return raw;
};

const getByPath = (obj, path) => {
  if (!path || !obj || typeof obj !== 'object') return undefined;
  return path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
};

const resolveTargetUrlTemplate = (template, context = {}) => {
  if (!template || typeof template !== 'string') return template;
  return template.replace(/\{\{\s*([^}]+)\s*\}\}/g, (_match, rawExpr) => {
    const expr = String(rawExpr || '').trim();
    if (!expr) return '';
    const value = getByPath(context, expr);
    return value === undefined || value === null ? '' : String(value);
  });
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

    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', () => resolve('[stream read error]'));
  });

async function recordInboundRetryLog(integration, status, details) {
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

  await data.recordLog(integration.orgId, {
    integrationConfigId: integration._id,
    integrationName: integration.name,
    eventType: details?.eventType || integration.type || integration.eventType || 'INBOUND_RETRY',
    integrationType: details?.eventType || integration.type || integration.eventType || 'INBOUND_RETRY',
    direction: 'INBOUND',
    triggerType: 'REPLAY',
    status,
    responseStatus: details?.upstream?.status || details?.response?.status || null,
    responseTimeMs: details?.upstream?.responseTime || details?.response?.responseTime || null,
    attemptCount: Number(details?.attempts || 1),
    originalPayload: requestBody,
    requestPayload: transformedBody,
    responseBody: responseBodyText || null,
    errorMessage,
    targetUrl: details?.upstream?.url || integration.targetUrl,
    httpMethod: details?.upstream?.method || integration.httpMethod || 'POST',
    deliveredAt: status === 'SUCCESS' ? new Date().toISOString() : null,
    correlationId: details?.correlationId || null,
    traceId: details?.correlationId || null,
    requestHeaders: details?.request?.headers || null,
    requestUrl:
      details?.request?.url ||
      `/api/v1/integrations/${encodeURIComponent(details?.eventType || integration.type || integration.eventType || 'INBOUND_RETRY')}`,
    requestMethod: details?.request?.method || resolveHttpMethod(integration),
    requestQuery,
    shouldRetry: false,
  });
}

async function retryInboundDirectRuntime(dlqEntry, integration) {
  const replayPayload = dlqEntry.payload && typeof dlqEntry.payload === 'object' ? dlqEntry.payload : {};
  const metadata = dlqEntry.metadata || {};
  const requestBody =
    replayPayload.body && typeof replayPayload.body === 'object' && !Array.isArray(replayPayload.body)
      ? replayPayload.body
      : replayPayload.body || {};
  const queryParams =
    replayPayload.query && typeof replayPayload.query === 'object' && !Array.isArray(replayPayload.query)
      ? replayPayload.query
      : replayPayload.query || {};
  const inboundHeaders =
    replayPayload.headers && typeof replayPayload.headers === 'object' && !Array.isArray(replayPayload.headers)
      ? replayPayload.headers
      : {};
  const inboundFile = replayPayload.file || null;
  const eventType = metadata.eventType || integration.type || integration.eventType || 'INBOUND_RETRY';
  const orgId = dlqEntry.orgId || integration.orgId;
  const requestMethod = resolveHttpMethod(integration);
  const timeoutMs = resolveTimeoutMs(integration);
  const contentType = resolveContentType(integration);
  const usesTokenAuth = TOKEN_AUTH_TYPES.has(String(integration.outgoingAuthType || '').toUpperCase());
  const requestContext = {
    body: requestBody,
    query: queryParams,
    headers: inboundHeaders,
    file: inboundFile,
  };
  const resolvedTargetUrl = resolveTargetUrlTemplate(integration.targetUrl, {
    ...requestContext,
    orgId,
    type: eventType,
  });
  const basePayload = requestMethod === 'GET' ? queryParams : requestBody;
  let transformedRequest = basePayload;
  let authHeaders;
  let outboundHeaders;
  let upstreamResponse;
  let lastError = null;
  let attemptsUsed = 0;
  const standardMaxAttempts = Math.max(1, Number(integration.retryCount ?? 1));

  if (!resolvedTargetUrl || typeof resolvedTargetUrl !== 'string') {
    await recordInboundRetryLog(integration, 'FAILED', {
      eventType,
      correlationId: dlqEntry.traceId,
      attempts: 1,
      request: {
        body: requestBody,
        query: queryParams,
        headers: inboundHeaders,
        transformed: transformedRequest,
        url: metadata.requestUrl || null,
        method: metadata.requestMethod || requestMethod,
      },
      error: {
        error: 'INVALID_TARGET_URL',
        message: 'Resolved target URL is invalid',
      },
    });
    return false;
  }

  try {
    if (integration.requestTransformation?.script) {
      transformedRequest = await applyTransform(
        {
          transformation: integration.requestTransformation,
          transformationMode: 'SCRIPT',
          lookups: integration.lookups || null,
        },
        basePayload,
        {
          eventType,
          orgId,
          ...requestContext,
        }
      );
    }

    authHeaders = await buildAuthHeaders(integration, requestMethod, resolvedTargetUrl);
    // Same as the live inbound runtime: {{partnerId}}-style headers come from the original caller's headers.
    outboundHeaders = { ...authHeaders, ...resolveCustomHeaders(integration.customHeaders, inboundHeaders) };
    if (requestMethod !== 'GET' && contentType) {
      outboundHeaders['Content-Type'] = contentType;
    }

    if (integration.streamResponse === true) {
      const httpStart = Date.now();
      const streamResponse = await requestAxiosForOrg({
        method: requestMethod,
        url: resolvedTargetUrl,
        headers: outboundHeaders,
        params: requestMethod === 'GET' ? transformedRequest : undefined,
        data: requestMethod !== 'GET' ? transformedRequest : undefined,
        timeout: timeoutMs,
        responseType: 'stream',
        validateStatus: null,
      }, integration.orgId);

      const responseTime = Date.now() - httpStart;
      if (streamResponse.status >= 400) {
        const errorBody = await readStreamBody(streamResponse.data, 5000);
        await recordInboundRetryLog(integration, 'FAILED', {
          eventType,
          correlationId: dlqEntry.traceId,
          attempts: 1,
          request: {
            body: requestBody,
            query: queryParams,
            headers: maskSensitiveData(outboundHeaders || inboundHeaders),
            transformed: transformedRequest,
            url: metadata.requestUrl || null,
            method: metadata.requestMethod || requestMethod,
          },
          upstream: {
            url: resolvedTargetUrl,
            method: requestMethod,
            status: streamResponse.status,
            responseTime,
            response: errorBody,
          },
          error: {
            error: 'UPSTREAM_ERROR',
            message: 'External API returned error',
          },
        });
        return false;
      }

      if (streamResponse.data && typeof streamResponse.data.destroy === 'function') {
        streamResponse.data.destroy();
      }

      await recordInboundRetryLog(integration, 'SUCCESS', {
        eventType,
        correlationId: dlqEntry.traceId,
        attempts: 1,
        request: {
          body: requestBody,
          query: queryParams,
          headers: maskSensitiveData(outboundHeaders || inboundHeaders),
          transformed: transformedRequest,
          url: metadata.requestUrl || null,
          method: metadata.requestMethod || requestMethod,
        },
        upstream: {
          url: resolvedTargetUrl,
          method: requestMethod,
          status: streamResponse.status,
          responseTime,
          response: '[STREAMED RETRY]',
        },
        response: {
          status: streamResponse.status,
          body: '[STREAMED RETRY]',
        },
      });
      return true;
    }

    let authRefreshRetryRemaining = usesTokenAuth ? 1 : 0;
    let maxLoopAttempts = standardMaxAttempts + authRefreshRetryRemaining;

    for (let attempt = 1; attempt <= maxLoopAttempts; attempt += 1) {
      const httpStart = Date.now();
      attemptsUsed = attempt;
      try {
        upstreamResponse = await requestAxiosForOrg({
          method: requestMethod,
          url: resolvedTargetUrl,
          headers: outboundHeaders,
          params: requestMethod === 'GET' ? transformedRequest : undefined,
          data: requestMethod !== 'GET' ? transformedRequest : undefined,
          timeout: timeoutMs,
          validateStatus: null,
        }, integration.orgId);

        if (upstreamResponse.status === 401 && usesTokenAuth && authRefreshRetryRemaining > 0) {
          authRefreshRetryRemaining -= 1;
          maxLoopAttempts = standardMaxAttempts + authRefreshRetryRemaining;
          if (integration._id) {
            await require('./auth-helper')
              .clearCachedToken(integration)
              .catch(() => {});
          }
          authHeaders = await buildAuthHeaders(integration, requestMethod, resolvedTargetUrl, { freshToken: true });
          outboundHeaders = { ...authHeaders, ...resolveCustomHeaders(integration.customHeaders, inboundHeaders) };
          if (requestMethod !== 'GET' && contentType) {
            outboundHeaders['Content-Type'] = contentType;
          }
          continue;
        }

        if (
          upstreamResponse.status >= 400 &&
          isRetryableStatus(upstreamResponse.status) &&
          attempt < standardMaxAttempts
        ) {
          await sleep(computeRetryDelayMs(attempt));
          continue;
        }

        upstreamResponse.responseTimeMs = Date.now() - httpStart;
        break;
      } catch (error) {
        lastError = error;
        if (isRetryableError(error) && attempt < standardMaxAttempts) {
          await sleep(computeRetryDelayMs(attempt));
          continue;
        }
        throw error;
      }
    }

    if (!upstreamResponse && lastError) {
      throw lastError;
    }

    const responseTime = upstreamResponse?.responseTimeMs || 0;

    if (upstreamResponse.status >= 400) {
      await recordInboundRetryLog(integration, 'FAILED', {
        eventType,
        correlationId: dlqEntry.traceId,
        attempts: attemptsUsed,
        request: {
          body: requestBody,
          query: queryParams,
          headers: maskSensitiveData(outboundHeaders || inboundHeaders),
          transformed: transformedRequest,
          url: metadata.requestUrl || null,
          method: metadata.requestMethod || requestMethod,
        },
        upstream: {
          url: resolvedTargetUrl,
          method: requestMethod,
          status: upstreamResponse.status,
          responseTime,
          response: maskSensitiveData(upstreamResponse.data),
        },
        error: {
          error: 'UPSTREAM_ERROR',
          message: 'External API returned error',
        },
      });
      return false;
    }

    let transformedResponse = upstreamResponse.data;
    if (integration.responseTransformation) {
      transformedResponse = await applyResponseTransform(
        integration,
        {
          data: upstreamResponse.data,
          status: upstreamResponse.status,
          headers: upstreamResponse.headers,
        },
        { orgId }
      );
    }

    await recordInboundRetryLog(integration, 'SUCCESS', {
      eventType,
      correlationId: dlqEntry.traceId,
      attempts: attemptsUsed,
      request: {
        body: requestBody,
        query: queryParams,
        headers: maskSensitiveData(outboundHeaders || inboundHeaders),
        transformed: transformedRequest,
        url: metadata.requestUrl || null,
        method: metadata.requestMethod || requestMethod,
      },
      upstream: {
        url: resolvedTargetUrl,
        method: requestMethod,
        status: upstreamResponse.status,
        responseTime,
        response: maskSensitiveData(upstreamResponse.data),
      },
      response: {
        status: 200,
        body: maskSensitiveData(transformedResponse),
      },
    });
    return true;
  } catch (error) {
    const responseTime = 0;
    const errorCode =
      error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT'
        ? 'UPSTREAM_TIMEOUT'
        : error.code === 'ENOTFOUND' || error.code === 'ECONNREFUSED'
          ? 'UPSTREAM_ERROR'
          : error.code === 'TRANSFORMATION_ERROR'
            ? 'TRANSFORMATION_ERROR'
            : error.code === 'AUTHENTICATION_ERROR'
              ? 'AUTHENTICATION_ERROR'
              : 'INTERNAL_ERROR';

    await recordInboundRetryLog(integration, 'FAILED', {
      eventType,
      correlationId: dlqEntry.traceId,
      attempts: attemptsUsed || 1,
      request: {
        body: requestBody,
        query: queryParams,
        headers: maskSensitiveData(outboundHeaders || inboundHeaders),
        transformed: transformedRequest,
        url: metadata.requestUrl || null,
        method: metadata.requestMethod || requestMethod,
      },
      upstream: resolvedTargetUrl
        ? {
            url: resolvedTargetUrl,
            method: requestMethod,
            responseTime,
          }
        : null,
      error: {
        error: errorCode,
        message: error.message,
      },
    });
    return false;
  }
}

/**
 * DLQ Worker - Automatic retry processing for failed deliveries
 *
 * This worker runs every 1 minute and:
 * 1. Finds DLQ entries where nextRetryAt has passed
 * 2. Attempts to re-execute the integration
 * 3. Updates retry count and status based on result
 * 4. Abandons entries that exceed maxRetries
 */

let workerTask = null;
let dueTimer = null;
let dlqWakeup = null;
let isProcessing = false;

const NEEDS_REVIEW = 'needs_review';

/** Never send automatically: park the entry with a visible reason for a person to review. */
async function parkForReview(dlqEntry, resolutionMethod, reason, extra = null) {
  const at = new Date();
  log('warn', 'DLQ entry parked for review', { dlqId: dlqEntry.dlqId, resolutionMethod, reason });
  await dlqData.updateDLQEntry(dlqEntry.dlqId, dlqEntry.orgId, {
    status: 'abandoned',
    resolutionMethod,
    resolutionNotes: reason,
    resolvedAt: at,
    // Refuses a later Retry with this reason, unless the attempt itself was allowed (extra).
    ...(extra || { destinationReview: { required: true, reason, at } }),
  });
  return NEEDS_REVIEW;
}

/** What the engine's result means for the dead letter: true (done), false (try later) or NEEDS_REVIEW. */
async function settleRetry(dlqEntry, result) {
  const attempted = { retryCount: (dlqEntry.retryCount || 0) + 1 };
  if (result?.status === 'SUCCESS') return true;
  // Skipped because another worker holds the same event: nothing is known to be delivered yet.
  if (result?.status === 'SKIPPED') return !result.inProgress;
  if (result?.outcomeUnknown) {
    return parkForReview(dlqEntry, 'outcome_unknown', 'The request was sent and the answer was lost: check with the partner before sending again', attempted);
  }
  // The partner answered and the engine calls it final (4xx, response rule, reply script).
  if (result?.status === 'FAILED' && Number.isFinite(result.responseStatus)) {
    return parkForReview(dlqEntry, 'permanent_failure', `The partner refused it (HTTP ${result.responseStatus}); see the delivery log`, attempted);
  }
  return false;
}

/** The integration as every live send sees it (mapped defaults such as signing), plus its raw fields. */
const engineIntegration = (doc) => ({ ...doc, ...mapIntegrationFromMongo(doc) });
/** Attempts are numbered on from the original delivery's, so each keeps its own record. */
const priorAttempts = (dlqEntry, executionLog) => Math.max(Number(executionLog?.attemptCount) || 0, dlqEntry.retryCount || 0);
const retryReasonOf = (dlqEntry) => `DLQ retry ${Number(dlqEntry.retryCount || 0) + 1}`;

/** Runs of scheduled jobs were stored with {} or a log object: there is no request to send again. */
const isJobRun = (dlqEntry, integration) =>
  ['SCHEDULED', 'SCRIPT_JOB'].includes(integration.direction) || String(dlqEntry.messageId || '').startsWith('job_');

/** An integration whose own timeout and attempts could outlast the standard lease gets a longer one. */
async function extendLease(dlqEntry, integration) {
  const attempts = Math.max(1, Number(integration.retryCount) || 1) + 1;
  const longest = attempts * (resolveTimeoutMs(integration) + 10000) + 10 * 60 * 1000;
  if (longest <= dlqData.DLQ_RETRY_LEASE_MS) return;
  await dlqData.updateDLQEntry(dlqEntry.dlqId, dlqEntry.orgId, { retryLeaseUntil: new Date(Date.now() + longest) });
}

/**
 * Retry a failed integration delivery
 * @param {Object} dlqEntry - The DLQ entry to retry
 * @returns {Promise<boolean>} Success status
 */
async function retryIntegration(dlqEntry) {
  try {
    assertReplayPayloadSafe(dlqEntry.payload);
  } catch (error) {
    await (await getDbSafe()).collection('failed_deliveries').updateOne(
      { dlqId: dlqEntry.dlqId, orgId: dlqEntry.orgId },
      { $set: { status: 'abandoned', resolutionMethod: 'non_replayable_payload', resolutionNotes: error.message, resolvedAt: new Date(), updatedAt: new Date() } }
    );
    log('warn', 'DLQ entry marked non-replayable because stored payload is redacted or truncated', { dlqId: dlqEntry.dlqId });
    return NEEDS_REVIEW;
  }
  const db = await getDbSafe();

  // Get the integration configuration
  const integration = await db.collection('integration_configs').findOne({
    _id: dlqEntry.integrationConfigId,
  });

  if (integration && isJobRun(dlqEntry, integration)) {
    return parkForReview(dlqEntry, 'non_replayable_payload', 'A scheduled job run has no stored request to send again: run the job again instead');
  }

  if (!integration || !integration.isActive) {
    throw new Error('Integration not found or inactive');
  }
  await extendLease(dlqEntry, integration);

  // Based on direction, use the appropriate delivery mechanism
  switch (dlqEntry.direction) {
    case 'OUTBOUND':
      // Retries set to 0 means never send again by itself (for example, a tax document that must not be issued twice).
      if (integration.retryCount === 0 && !dlqEntry.manualRetryRequestedAt) {
        return parkForReview(dlqEntry, 'retries_disabled', 'Automatic retries are off for this integration: retry it yourself if it is safe to send again', {});
      }
      return await retryOutboundIntegration(dlqEntry, integration);
    case 'INBOUND':
      return await retryInboundIntegration(dlqEntry, integration);
    case 'SCHEDULED':
      return await retryScheduledIntegration(dlqEntry, integration);
    default:
      throw new Error(`Unknown direction: ${dlqEntry.direction}`);
  }
}

/**
 * Retry outbound integration: through the normal delivery engine, to the destination that failed.
 */
async function retryOutboundIntegration(dlqEntry, integrationDoc) {
  const metadata = dlqEntry.metadata || {};
  const logId = dlqEntry.executionLogId || metadata.logId || null;
  const originalLog = logId ? await executionLogsData.getExecutionLogById(logId, dlqEntry.orgId) : null;
  const executionLog = originalLog || (await executionLogsData.getExecutionLog(dlqEntry.traceId, dlqEntry.orgId));

  if (!executionLog) {
    log('error', 'Execution log not found for DLQ retry', {
      dlqId: dlqEntry.dlqId,
      traceId: dlqEntry.traceId,
    });
    return false;
  }

  const integration = engineIntegration(integrationDoc);
  // The destination that failed, by its permanent id; an entry without one may still have it on its own delivery log.
  const destination = resolveDestination(integration, {
    ...dlqEntry,
    actionId: dlqEntry.actionId || metadata.actionId || originalLog?.actionId || null,
  });
  if (destination.ambiguous) return parkForReview(dlqEntry, 'destination_changed', destination.reason);

  const eventId = dlqEntry.messageId || dlqEntry.dlqId;
  const evt = {
    id: eventId,
    eventId,
    demoRunKey: dlqEntry.eventId || eventId,
    event_type: metadata.eventType || executionLog.eventType || 'DLQ_RETRY',
    payload: dlqEntry.payload,
    orgId: dlqEntry.orgId || integration.orgId,
    orgUnitRid: executionLog.orgUnitRid || integration.orgUnitRid,
    attempt_count: priorAttempts(dlqEntry, executionLog),
  };
  const options = { fromDlqRetry: true, triggerType: 'MANUAL', retryReason: retryReasonOf(dlqEntry) };

  const result = destination.action
    ? await deliverSingleAction(integration, destination.action, evt, 0, destination.index, dlqEntry.traceId, null, {
        ...options,
        existingLogId: logId || dlqEntry.traceId,
      })
    : await deliverToIntegration(integration, evt, false, 0, logId || executionLog.id || dlqEntry.traceId, dlqEntry.traceId, true, options);
  return settleRetry(dlqEntry, result);
}

/**
 * Retry inbound integration
 * Inbound integrations receive data from external sources
 */
async function retryInboundIntegration(dlqEntry, _integration) {
  try {
    if (dlqEntry.metadata?.replayMode === 'INBOUND_RUNTIME') {
      return await retryInboundDirectRuntime(dlqEntry, _integration);
    }

    const integration = {
      id: _integration._id?.toString?.() || _integration._id || _integration.id,
      _id: _integration._id?.toString?.() || _integration._id || _integration.id,
      ..._integration,
    };
    const metadata = dlqEntry.metadata || {};
    const actions = Array.isArray(integration.actions) ? integration.actions : [];

    // The destination that failed, by its permanent id; never by where it sits now.
    const destination = resolveDestination(integration, dlqEntry);
    if (destination.ambiguous || !destination.action) {
      const reason = destination.ambiguous ? destination.reason : 'Destination changed since this delivery: review before sending';
      log('warn', 'INBOUND DLQ retry skipped - failed destination could not be identified', {
        dlqId: dlqEntry.dlqId,
        integrationId: integration.id,
        actionId: dlqEntry.actionId || metadata.actionId || null,
        reason,
        actionCount: actions.length,
      });
      // Never send automatically: park the entry with a visible reason for a person to review.
      await dlqData.updateDLQEntry(dlqEntry.dlqId, dlqEntry.orgId, {
        status: 'abandoned',
        resolutionMethod: 'destination_changed',
        resolutionNotes: reason,
        destinationReview: { required: true, reason, at: new Date() },
        resolvedAt: new Date(),
      });
      return NEEDS_REVIEW;
    }
    const actionIndex = destination.index;

    const evt = {
      id: dlqEntry.messageId || dlqEntry.dlqId,
      eventId: dlqEntry.messageId || dlqEntry.dlqId,
      event_type: metadata.eventType || integration.type || integration.eventType || 'INBOUND_RETRY',
      payload: dlqEntry.payload,
      orgId: dlqEntry.orgId || integration.orgId,
      attempt_count: dlqEntry.retryCount || 0,
    };

    log('info', 'Retrying INBOUND integration from DLQ', {
      dlqId: dlqEntry.dlqId,
      integrationId: integration.id,
      actionIndex,
      actionName: destination.action.name || null,
    });

    const result = await deliverSingleAction(
      integration,
      destination.action,
      evt,
      0,
      actionIndex,
      dlqEntry.traceId || null,
      null,
      {
        existingLogId: dlqEntry.executionLogId || metadata.logId || dlqEntry.traceId || null,
        triggerType: 'MANUAL',
        // This delivery IS the DLQ retry. Without this the failure path creates
        // another DLQ entry with a fresh retry budget, so the queue grows
        // without bound instead of the entry being abandoned after maxRetries.
        fromDlqRetry: true,
        retryReason: `DLQ retry ${Number(dlqEntry.retryCount || 0) + 1}`,
      }
    );

    return await settleRetry(dlqEntry, result);
  } catch (error) {
    log('error', 'DLQ retry failed for inbound integration', {
      dlqId: dlqEntry.dlqId,
      integrationId: dlqEntry.integrationConfigId.toString(),
      error: error.message,
    });
    return false;
  }
}

/**
 * Retry a delayed or recurring send. The stored payload is the finished request body, so it is
 * sent as it is, with the target and the idempotency key the scheduler used.
 */
async function retryScheduledIntegration(dlqEntry, integrationDoc) {
  const db = await getDbSafe();
  const scheduledQuery = { _id: mongodb.toObjectId(dlqEntry.messageId), orgId: dlqEntry.orgId };
  const scheduled = await db.collection('scheduled_integrations').findOne(scheduledQuery);
  const integration = engineIntegration(integrationDoc);
  // Only a message that is still failed may be sent: a cancelled one must not go out, and one that
  // was queued or sent again belongs to the scheduler. Protected reminders are never resent here.
  if (!scheduled || scheduled.status !== 'FAILED' || scheduled.reminderRevision !== undefined) {
    return parkForReview(dlqEntry, 'scheduled_message_changed', 'The scheduled message was removed, cancelled or handled again since this failure');
  }
  const destination = resolveDestination(integration, dlqEntry);
  if (destination.ambiguous || destination.action) {
    return parkForReview(dlqEntry, 'destination_changed', destination.reason || CHANGED);
  }

  const executionLog = await executionLogsData.getExecutionLog(dlqEntry.traceId, dlqEntry.orgId);
  const eventId = scheduled.originalEventId || null;
  const result = await deliverToIntegration(
    {
      ...integration,
      targetUrl: scheduled.targetUrl || integration.targetUrl,
      httpMethod: scheduled.httpMethod || integration.httpMethod,
    },
    {
      id: eventId,
      eventId,
      event_type: scheduled.eventType || integration.eventType,
      payload: scheduled.originalPayload || dlqEntry.payload,
      orgId: dlqEntry.orgId,
      attempt_count: priorAttempts(dlqEntry, executionLog),
    },
    false,
    0,
    dlqEntry.executionLogId || executionLog?.id || dlqEntry.traceId,
    dlqEntry.traceId,
    true,
    {
      fromDlqRetry: true,
      preparedPayload: dlqEntry.payload,
      retryReason: retryReasonOf(dlqEntry),
      extraHeaders: {
        'X-Scheduled-Integration-ID': dlqEntry.messageId,
        'Idempotency-Key': scheduledIdempotencyKey({ id: dlqEntry.messageId, sendGeneration: scheduled.sendGeneration }, 0),
      },
    }
  );
  const outcome = await settleRetry(dlqEntry, result);
  if (outcome === true && result.status === 'SUCCESS') {
    // It went out: the Scheduled screen must not offer it as failed.
    const now = new Date();
    await db.collection('scheduled_integrations')
      .updateOne({ ...scheduledQuery, status: 'FAILED' }, { $set: { status: 'SENT', deliveredAt: now, updatedAt: now } })
      .catch((error) => log('warn', 'Could not mark the scheduled message as sent', { dlqId: dlqEntry.dlqId, error: error.message }));
  }
  return outcome;
}

// How long a log can stay RETRYING before the janitor abandons it (2 hours)
const STALE_RETRYING_THRESHOLD_MS = 2 * 60 * 60 * 1000;

/**
 * Janitor: find execution_logs stuck in RETRYING status whose DLQ entry no
 * longer exists (processed, deleted, or lost on a crash) and mark them
 * ABANDONED.  Runs at the end of every DLQ cycle — no manual intervention
 * needed.
 */
async function abandonStaleRetryingLogs() {
  try {
    const db = await getDbSafe();
    const cutoff = new Date(Date.now() - STALE_RETRYING_THRESHOLD_MS);

    // Find stale RETRYING logs
    const staleLogs = await db
      .collection('execution_logs')
      .find(
        { status: 'RETRYING', lastAttemptAt: { $lt: cutoff } },
        { projection: { _id: 1, orgId: 1, integrationName: 1, traceId: 1 } }
      )
      .limit(200)
      .toArray();

    if (staleLogs.length === 0) return;

    // Filter to only those with no live DLQ entry
    const traceIds = staleLogs.map((l) => l.traceId).filter(Boolean);
    const liveDlq = await db
      .collection('failed_deliveries')
      .find({ traceId: { $in: traceIds }, status: { $in: ['pending', 'retrying'] } }, { projection: { traceId: 1 } })
      .toArray();
    const liveSet = new Set(liveDlq.map((d) => d.traceId));

    const toAbandon = staleLogs.filter((l) => !liveSet.has(l.traceId));
    if (toAbandon.length === 0) return;

    const ids = toAbandon.map((l) => l._id);
    const result = await db.collection('execution_logs').updateMany(
      { _id: { $in: ids } },
      {
        $set: {
          status: 'ABANDONED',
          errorMessage: 'Abandoned by janitor: RETRYING with no active DLQ entry',
          updatedAt: new Date(),
        },
      }
    );

    log('info', 'Janitor abandoned stale RETRYING logs', {
      found: staleLogs.length,
      liveSkipped: staleLogs.length - toAbandon.length,
      abandoned: result.modifiedCount,
    });
  } catch (err) {
    log('warn', 'Janitor: failed to abandon stale RETRYING logs', { error: err.message });
    // Non-fatal — DLQ cycle continues regardless
  }
}

/**
 * Process DLQ entries that are ready for retry
 */
async function processDLQRetries() {
  if (isProcessing) {
    log('debug', 'DLQ worker already processing, skipping this cycle');
    return;
  }

  isProcessing = true;
  const endRun = beginRun('dlqWorker');
  markWorkerRunStart('dlqWorker');

  try {
    // Get entries ready for retry (limit to 50 per cycle to avoid overload)
    const entries = await dlqData.getDLQEntriesForRetry(50);

    if (entries.length === 0) {
      log('debug', 'No DLQ entries ready for retry');
      return;
    }

    log('info', 'Processing DLQ retries', {
      count: entries.length,
      concurrency: DLQ_RETRY_CONCURRENCY,
    });

    let successCount = 0;
    let failedCount = 0;
    let abandonedCount = 0;

    /**
     * Process a single DLQ entry and update counters.
     * Returns 'success', 'failed', or 'abandoned' so the caller can tally.
     */
    async function processEntry(dueEntry) {
      let entry = null;
      try {
        // One claim per attempt: another worker, or a change since the list was read, means it is not ours.
        entry = await dlqData.claimDLQEntry(dueEntry.dlqId, dueEntry.orgId);
        if (!entry) return 'not_claimed';

        // Credential errors (wrong password, auth rejected) will never succeed on retry.
        // Abandon immediately so we don't hammer the provider and worsen rate-limits.
        // A person asking for one more attempt has had the chance to fix the credential.
        if (isCredentialError(entry) && !entry.manualRetryRequestedAt) {
          await dlqData.recordRetryAttempt(entry.dlqId, entry.orgId, 'abandoned');
          log('warn', 'DLQ entry abandoned — credential error, no retry', {
            dlqId: entry.dlqId,
            integrationId: entry.integrationConfigId,
          });
          return 'abandoned';
        }

        const success = await retryIntegration(entry);

        // The entry is parked for a person to review, not retried.
        if (success === NEEDS_REVIEW) return 'abandoned';

        if (success) {
          await dlqData.recordRetryAttempt(entry.dlqId, entry.orgId, 'success');
          log('info', 'DLQ entry resolved via auto-retry', {
            dlqId: entry.dlqId,
            retryCount: entry.retryCount + 1,
          });
          return 'success';
        }

        await dlqData.recordRetryAttempt(entry.dlqId, entry.orgId, 'failed');
        return entry.retryCount + 1 >= entry.maxRetries ? 'abandoned' : 'failed';
      } catch (error) {
        log('error', 'DLQ retry processing error', {
          dlqId: dueEntry.dlqId,
          error: error.message,
        });
        if (!entry) return 'failed'; // the claim itself failed: nothing was sent

        try {
          await dlqData.recordRetryAttempt(entry.dlqId, entry.orgId, 'failed');
        } catch (recordError) {
          log('error', 'Failed to record retry attempt', {
            dlqId: entry.dlqId,
            error: recordError.message,
          });
        }
        return 'failed';
      }
    }

    // Process entries in bounded-concurrency batches to avoid thundering herd
    for (let i = 0; i < entries.length; i += DLQ_RETRY_CONCURRENCY) {
      const batch = entries.slice(i, i + DLQ_RETRY_CONCURRENCY);
      const results = await Promise.allSettled(batch.map((entry) => processEntry(entry)));

      for (const settled of results) {
        const outcome = settled.status === 'fulfilled' ? settled.value : 'failed';
        if (outcome === 'success') successCount++;
        else if (outcome === 'abandoned') abandonedCount++;
        else if (outcome === 'failed') failedCount++;
      }

      // Delay between batches to let the target API breathe
      if (i + DLQ_RETRY_CONCURRENCY < entries.length) {
        await sleep(DLQ_BATCH_DELAY_MS);
      }
    }

    log('info', 'DLQ retry cycle completed', {
      processed: entries.length,
      succeeded: successCount,
      failed: failedCount,
      abandoned: abandonedCount,
    });

    // Janitor: abandon RETRYING logs whose DLQ entry has already been processed or lost.
    // A log stuck in RETRYING for >2 hours with no live DLQ entry will never self-resolve.
    await abandonStaleRetryingLogs();

    markWorkerRunSuccess('dlqWorker', {
      meta: {
        processed: entries.length,
        succeeded: successCount,
        failed: failedCount,
        abandoned: abandonedCount,
      },
    });
  } catch (error) {
    markWorkerRunError('dlqWorker', error);
    log('error', 'DLQ worker error', {
      error: error.message,
      stack: error.stack,
    });
  } finally {
    endRun();
    isProcessing = false;
  }
}

/**
 * Start the DLQ worker
 */
function startDLQWorker() {
  if (workerTask) {
    log('warn', 'DLQ worker already running');
    return;
  }

  setWorkerState('dlqWorker', {
    enabled: true,
    eventDriven: true,
    running: true,
    startedAt: new Date(),
    thresholdMs: 180000,
    meta: {
      cron: '*/1 * * * *',
    },
  });

  // Run every 1 minute
  const armDueTimer = async () => {
    if (dueTimer) clearTimeout(dueTimer);
    dueTimer = null;
    const wakeAt = await dlqData.getNextDLQWakeAt();
    if (!wakeAt) return;
    dueTimer = setTimeout(() => { dueTimer = null; void run(); }, Math.max(0, wakeAt.getTime() - Date.now()));
    dueTimer.unref?.();
  };
  const run = async () => {
    // The pass that is running arms the timer when it ends, so anything due meanwhile is picked up then.
    if (isProcessing) return;
    try {
      await processDLQRetries();
    } finally {
      await armDueTimer().catch((error) => log('warn', 'Could not arm DLQ due-time timer', { error: error.message }));
    }
  };
  dlqWakeup = createMongoChangeWakeup({
    collection: 'failed_deliveries', checkpointId: 'dlq-retry-worker', workerName: 'dlqWorker',
    pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] }, 'fullDocument.status': 'pending' } }],
    onChange: run,
  });
  workerTask = dlqWakeup;
  dlqWakeup.start();
  // First pass at startup arms the due-time timer even if the change stream is slow to open.
  run().catch((error) => log('warn', 'DLQ startup pass failed', { error: error.message }));
  log('info', 'DLQ worker started (change-stream driven)');
}

/**
 * Stop the DLQ worker
 */
function stopDLQWorker() {
  if (workerTask) {
    if (dueTimer) clearTimeout(dueTimer);
    dueTimer = null;
    void workerTask.stop();
    dlqWakeup = null;
    workerTask = null;
    stopWorker('dlqWorker');
    log('info', 'DLQ worker stopped');
  }
}

/**
 * Get worker status
 */
function getDLQWorkerStatus() {
  return {
    running: !!workerTask,
    processing: isProcessing,
  };
}

module.exports = {
  startDLQWorker,
  stopDLQWorker,
  getDLQWorkerStatus,
  processDLQRetries,
};
