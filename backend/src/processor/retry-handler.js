const { retryCountOrDefault } = require('../utils/retry-config');
const config = require('../config');
const data = require('../data');
const { log } = require('../logger');
const { assertSendingAllowed } = require('../services/sending-guard');
const { withTimeout } = require('../utils/timeout');
const dlqData = require('../data/dlq');
const { NotFoundError } = require('../utils/errors');
const { generateCorrelationId } = require('../utils/event-utils');
const { deliverSingleAction, deliverToIntegration } = require('./delivery-engine');
const { checkCircuitState } = require('../data/delivery');
const { assertReplayPayloadSafe } = require('../utils/replay-payload-safety');
const { resolveDestination, DestinationChangedError } = require('./resolve-destination');
const { replayOutcome } = require('./replay-outcome');

/** { id, name, target }: which destination a replay went to, with the host only (never the full URL). */
function describeDestination(integration, action) {
  const owner = action || integration;
  let target = null;
  try {
    target = owner.targetUrl ? new URL(owner.targetUrl).host : null;
  } catch (_error) {
    target = null;
  }
  return { id: (action ? action.id : integration.primaryActionId) || null, name: owner.name || integration.name || null, target };
}

async function abandonAndQueueDlq(logEntry, integration, reason) {
  await data.markLogAsAbandoned(logEntry.id, reason);
  await dlqData.createDLQEntry({
    traceId: logEntry.correlationId || generateCorrelationId(),
    messageId: logEntry.eventId || logEntry.id,
    executionLogId: logEntry.id,
    integrationConfigId: integration?.id || logEntry.integrationConfigId,
    orgId: integration?.orgId || logEntry.orgId,
    direction: 'OUTBOUND',
    payload: logEntry.originalPayload || logEntry.requestPayload || {},
    error: { message: reason, code: 'RETRY_ABANDONED', statusCode: logEntry.responseStatus || null },
    actionId: logEntry.actionId || null,
    metadata: { logId: logEntry.id, actionIndex: logEntry.actionIndex ?? null, eventType: logEntry.eventType, integrationName: integration?.name || null },
  });
}

async function processRetries(pollCount = 0, dbTimeout = 30000) {
  const retryBatchSize = config.worker?.retryBatchSize || 3;
  const maxRetryProcessingTime = config.worker?.maxRetryProcessingTimeMs || 120000;
  const startTime = Date.now();

  try {
    const retryLogs = await withTimeout(data.getFailedLogsForRetry(retryBatchSize), dbTimeout, 'getFailedLogsForRetry');
    let retryCount = 0;

    if (!retryLogs || !Array.isArray(retryLogs) || retryLogs.length === 0) {
      return 0; // No retries to process
    }

    for (const logEntry of retryLogs) {
      // Safety check: Don't process retries for too long
      if (Date.now() - startTime > maxRetryProcessingTime) {
        const prefix = pollCount > 0 ? `[POLL #${pollCount}] ` : '';
        log('warn', `${prefix}Retry processing timeout reached, stopping early`, {
          processedCount: retryCount,
          totalRetries: retryLogs.length,
          timeSpentMs: Date.now() - startTime,
        });
        break; // Exit loop gracefully
      }

      const retryLeaseOwner = logEntry?.deliveryLeaseOwner;
      const leaseMs = Number(logEntry?.deliveryLeaseMs) || Number(config.worker?.inFlightRecoveryAfterMs) || 120_000;
      const retryAbortController = retryLeaseOwner ? new AbortController() : null;
      const retryLeaseTimer = retryLeaseOwner ? setInterval(() => {
        data.renewRetryLease(logEntry.id, retryLeaseOwner, leaseMs)
          .then((renewed) => { if (renewed === false) retryAbortController.abort(); })
          .catch((error) => {
            retryAbortController.abort();
            clearInterval(retryLeaseTimer);
            log('warn', 'Could not renew retry delivery lease', { logId: logEntry.id, error: error.message });
          });
      }, Math.max(1000, Math.floor(leaseMs / 3))) : null;
      if (retryLeaseTimer?.unref) retryLeaseTimer.unref();
      try {
        // Validate logEntry has required fields
        if (!logEntry || !logEntry.id || !logEntry.integrationConfigId) {
          log('warn', 'Invalid retry log entry, skipping', { logEntry });
          continue;
        }

        const integration = await withTimeout(
          data.getIntegrationById(logEntry.integrationConfigId),
          dbTimeout,
          'getIntegrationById'
        );

        if (!integration || !integration.isActive) {
          await withTimeout(abandonAndQueueDlq(logEntry, integration, 'Integration is inactive or missing'), dbTimeout, 'markLogAsAbandoned').catch((err) => {
            log('warn', `Failed to mark log as abandoned: ${err.message}`, { logId: logEntry.id });
          });
          continue;
        }

        try {
          assertReplayPayloadSafe(logEntry.originalPayload || logEntry.requestPayload);
        } catch (_error) {
          await data.markLogAsAbandoned(logEntry.id, 'Stored payload is redacted or truncated and cannot be replayed');
          continue;
        }

        const maxRetries = retryCountOrDefault(integration);
        // The claim increments attemptCount before dispatch. Compare the last
        // completed attempt (claimed count minus one) to preserve the existing
        // retryCount semantics and allow this already-authorized retry to run.
        if (logEntry.attemptCount - 1 > maxRetries) {
          await withTimeout(abandonAndQueueDlq(logEntry, integration, `Max attempts (${maxRetries}) exceeded`), dbTimeout, 'markLogAsAbandoned').catch((err) => {
            log('warn', `Failed to mark log as abandoned: ${err.message}`, { logId: logEntry.id });
          });
          const prefix = pollCount > 0 ? `[POLL #${pollCount}] ` : '';
          log('info', `${prefix}Integration delivery abandoned after max retries`, {
            integrationId: integration.id,
            attemptCount: logEntry.attemptCount,
            maxRetries,
            pollCount,
          });
          continue;
        }

        // Retry the delivery
        const orgId = logEntry.orgId || integration.orgId;
        const orgUnitRid = logEntry.orgUnitRid || integration.orgUnitRid || orgId;
        const retryEvent = {
          id: logEntry.eventId || null,
          eventId: logEntry.eventId || null,
          event_type: logEntry.eventType,
          payload: logEntry.originalPayload || logEntry.requestPayload,
          // The claim has already persisted the next attempt number.
          attempt_count: Math.max(0, logEntry.attemptCount - 1),
          orgId,
          orgUnitRid,
        };

        const prefix = pollCount > 0 ? `[POLL #${pollCount}] ` : '';
        const traceId = logEntry.correlationId || generateCorrelationId();
        // Which destination failed: by its permanent id, never by where it sits now.
        const destination = resolveDestination(integration, logEntry);

        if (destination.ambiguous) {
          log('warn', `${prefix}Retry skipped - destination cannot be identified`, {
            logId: logEntry.id,
            integrationId: integration.id,
            actionId: logEntry.actionId || null,
            reason: destination.reason,
          });
          // Never send automatically: stop retrying and leave a visible reason on the delivery.
          await withTimeout(data.markDestinationNeedsReview(logEntry.id, destination.reason), dbTimeout, 'markDestinationNeedsReview').catch((err) => {
            log('warn', `Failed to mark delivery for review: ${err.message}`, { logId: logEntry.id });
          });
          continue;
        }
        const action = destination.action;
        const actionIndex = destination.index;

        // Skip retry if circuit breaker is open
        const circuit = await checkCircuitState(integration.id);
        if (circuit.isOpen) {
          log('info', `${prefix}Retry skipped — circuit open`, {
            logId: logEntry.id,
            integrationId: integration.id,
            reason: circuit.reason,
          });
          if (retryLeaseOwner) {
            const retryAt = new Date(Date.now() + (Number(integration.circuitRecoveryTimeMs) || 5 * 60 * 1000));
            await dlqData.createDLQEntry({
              traceId,
              messageId: logEntry.eventId || logEntry.id,
              executionLogId: logEntry.id,
              integrationConfigId: integration.id,
              orgId: integration.orgId || orgId,
              direction: 'OUTBOUND',
              payload: logEntry.originalPayload || logEntry.requestPayload || {},
              error: { message: `Circuit open: ${circuit.reason || 'delivery deferred'}`, code: 'CIRCUIT_OPEN', statusCode: 503 },
              maxRetries,
              nextRetryAt: retryAt,
              retryStrategy: 'exponential',
              metadata: { logId: logEntry.id, eventType: logEntry.eventType, integrationName: integration.name || null },
            });
            // Persist the DLQ handoff before disabling the execution-log retry.
            // If the DLQ write fails, finally{} releases the still-owned claim
            // back to RETRYING instead of stranding a shouldRetry:false row.
            await data.deferRetryLease(logEntry.id, retryLeaseOwner, `Circuit open: ${circuit.reason || 'delivery deferred'}`);
          }
          continue;
        }

        log('info', `${prefix}Retrying integration delivery`, {
          logId: logEntry.id,
          integrationId: integration.id,
          attemptCount: logEntry.attemptCount,
          actionIndex: actionIndex === null ? undefined : actionIndex,
          actionId: logEntry.actionId || undefined,
          pollCount,
        });

        if (action) {
          // eslint-disable-next-line no-await-in-loop
          await deliverSingleAction(integration, action, retryEvent, pollCount, actionIndex, traceId, null, {
            existingLogId: logEntry.id,
            triggerType: logEntry.triggerType || 'EVENT',
            signal: retryAbortController?.signal,
          });
        } else {
          // eslint-disable-next-line no-await-in-loop
          await deliverToIntegration(integration, retryEvent, false, pollCount, logEntry.id, traceId, false, { signal: retryAbortController?.signal });
        }
        retryCount++;
      } catch (err) {
        const prefix = pollCount > 0 ? `[POLL #${pollCount}] ` : '';
        log('error', `${prefix}Failed to process retry`, {
          logId: logEntry.id,
          error: err.message,
          stack: err.stack,
          pollCount,
        });
      } finally {
        if (retryLeaseTimer) clearInterval(retryLeaseTimer);
        if (retryLeaseOwner) {
          await data.releaseRetryLease(logEntry.id, retryLeaseOwner).catch((error) => {
            log('warn', 'Could not release retry delivery lease', { logId: logEntry.id, error: error.message });
          });
        }
      }
    }

    return retryCount;
  } catch (err) {
    const prefix = pollCount > 0 ? `[POLL #${pollCount}] ` : '';
    log('error', `${prefix}processRetries failed completely`, {
      error: err.message,
      stack: err.stack,
      pollCount,
    });
    return 0; // Return 0 on failure, don't crash the worker
  }
}

// Replay a specific event or events from logs
async function replayEvent(logId, orgId, options = {}) {
  assertSendingAllowed('delivery replay');
  try {
    log('info', 'Starting event replay', { logId, orgId, options });

    // Get original log entry
    const originalLog = await data.getLogById(orgId, logId);
    if (!originalLog) {
      throw new NotFoundError(`Log entry not found: ${logId}`, 'log');
    }

    // Get integration configuration
    const integration = await data.getIntegrationById(originalLog.integrationConfigId);
    if (!integration) {
      throw new Error(`Integration configuration not found: ${originalLog.integrationConfigId}`);
    }

    if (!integration.isActive) {
      throw new Error(`Integration is not active: ${integration.name}`);
    }

    // Prepare replay event
    const resolvedOrgId = originalLog.orgId || orgId;
    const resolvedOrgUnitRid = originalLog.orgUnitRid || integration.orgUnitRid || resolvedOrgId;
    const stableEventId = originalLog.eventId || originalLog.messageId || originalLog.id;
    const replayEvent = {
      id: options.replayEventId || stableEventId,
      // Gallery demo retries use this stable event id to keep the isolated flaky
      // receiver's attempt counter attached to the original delivery.
      eventId: stableEventId,
      demoRunKey: originalLog.requestHeaders?.['X-Demo-Run-Key'] || originalLog.requestHeaders?.['x-demo-run-key'] || originalLog.eventId || null,
      event_type: originalLog.eventType,
      payload: originalLog.originalPayload || originalLog.requestPayload,
      attempt_count: originalLog.attemptCount || 0,
      isReplay: true,
      originalLogId: logId,
      inboundHeaders: originalLog.inboundRequestHeaders || null,
      priorUpstreamHeaders: originalLog.requestHeaders || null,
      orgId: resolvedOrgId,
      orgUnitRid: resolvedOrgUnitRid,
    };

    // Override options if provided
    if (options.payload) {
      replayEvent.payload = options.payload;
    }

    if (options.eventType) {
      replayEvent.event_type = options.eventType;
    }

    assertReplayPayloadSafe(replayEvent.payload);

    if (options.targetUrl) {
      // Temporarily override integration target URL
      integration.targetUrl = options.targetUrl;
    }

    const forceDelivery = Boolean(
      options.force || options.forceDelivery || options.ignoreCircuit || options.bypassCircuit
    );

    // Deliver replayed event (replays are outside poll context, pollCount = 0)
    const replayCorrelationId = generateCorrelationId();
    const destination = resolveDestination(integration, originalLog);
    if (destination.ambiguous) throw new DestinationChangedError(destination.reason);
    const action = destination.action;
    const actionIndex = destination.index;

    const manualReason = options.reason || options.retryReason || 'Manual replay';
    let result;
    if (action) {
      result = await deliverSingleAction(integration, action, replayEvent, 0, actionIndex, replayCorrelationId, null, {
        existingLogId: logId,
        triggerType: 'REPLAY',
        retryReason: manualReason,
      });
    } else {
      result = await deliverToIntegration(integration, replayEvent, true, 0, logId, replayCorrelationId, true, {
        forceDelivery,
        retryReason: manualReason,
      });
    }

    log('info', 'Event replay completed', {
      logId,
      integrationId: integration.id,
      integrationName: integration.name,
      eventType: replayEvent.event_type,
      result: typeof result === 'string' ? result : result?.status,
      actionIndex,
    });

    const raw = typeof result === 'string' ? { status: result } : result || {};
    const outcome = replayOutcome(raw);
    if (outcome.state === 'outcome_unknown') {
      // The request may have reached the partner: no automatic re-send until someone has checked.
      await data.markOutcomeUnknown(logId, outcome.reason).catch((err) => {
        log('warn', 'Could not mark the delivery as outcome unknown', { logId, error: err.message });
      });
    }

    return {
      success: raw.status === 'SUCCESS',
      logId,
      integrationId: integration.id,
      integrationName: integration.name,
      eventType: replayEvent.event_type,
      result: raw.status,
      outcome,
      destination: describeDestination(integration, action),
      revision: integration.updatedAt ? new Date(integration.updatedAt).toISOString() : null,
    };
  } catch (error) {
    // A refusal is an answer, not a failed delivery: nothing was sent, so nothing is logged as failed.
    if (error instanceof DestinationChangedError) {
      log('warn', 'Event replay refused: destination cannot be identified', { logId, reason: error.message });
      throw error;
    }
    log('error', 'Event replay failed', {
      logId,
      error: error.message,
      stack: error.stack,
    });

    // Record failed replay
    try {
      const failureCorrelationId = generateCorrelationId();
      await data.recordLog(options.orgId || 1, {
        integrationConfigId: options.integrationId || 'unknown',
        integrationName: options.integrationName || 'unknown',
        eventType: options.eventType || 'REPLAY_FAILED',
        status: 'FAILED',
        responseStatus: 500,
        responseTimeMs: 0,
        attemptCount: 1,
        originalPayload: options.payload || {},
        requestPayload: options.payload || {},
        responseBody: null,
        errorMessage: error.message,
        targetUrl: options.targetUrl || null,
        httpMethod: options.httpMethod || 'POST',
        // Distributed tracing
        correlationId: failureCorrelationId,
        traceId: failureCorrelationId,
        // Request details (not available for failed replay)
        requestHeaders: null,
        // Replay metadata
        isReplay: true,
        originalLogId: logId,
      });
    } catch (logError) {
      log('error', 'Failed to record replay error log', {
        logId,
        logError: logError.message,
      });
    }

    throw error;
  }
}

module.exports = {
  processRetries,
  replayEvent,
};
