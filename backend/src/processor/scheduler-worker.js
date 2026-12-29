const { normalizeRetryDelay } = require('../utils/retry-config');
const { retryCountOrDefault } = require('../utils/retry-config');
const { AbortController, uuidv4 } = require('../utils/runtime');
const { requestFetchForOrg } = require('../services/destination-http-client');
const config = require('../config');
const { createMongoChangeWakeup } = require('../services/mongo-change-wakeup');
const { resolveActionDelay } = require('../utils/action-delay');
const data = require('../data');
const { log, logError } = require('../logger');
const { buildAuthHeaders } = require('./auth-helper');
const { sendWithTokenRetry } = require('./token-cache');
const { generateSignatureHeaders } = require('../services/integration-signing');
const { calculateNextOccurrence } = require('../services/scheduler');
const { evaluateReminderResponse } = require('../services/appointment-reminders');
const { evaluateResponseRules } = require('../services/response-rules');
const transformer = require('../services/transformer');
const { validateTargetUrl } = require('../utils/url-check');
const { withTimeout } = require('../utils/timeout');
const {
  markWorkerRunError,
  markWorkerRunStart,
  markWorkerRunSuccess,
  setWorkerState,
  stopWorker,
} = require('../worker-heartbeat');
const { beginRun } = require('../services/self-restart');
const { createExecutionLogger } = require('../utils/execution-logger');
const { checkRateLimit } = require('../middleware/rate-limiter');
const { checkBeforeDelivery } = require('../services/pre-delivery-checks');
const { createAttemptStages } = require('../stages/attempt');
const { effectiveRedaction } = require('../stages/redaction');
const { deliverSingleAction } = require('./delivery-engine');
const { enqueueActionsAsSteps } = require('../stages/action-steps');
const { headersObject, withQuery } = require('../stages/send-helpers');
const { deliveryResponse } = require('../stages/delivery-shape');
const { preDeliveryDecision } = require('../stages/migration/legacy-decisions');
const { scheduledIdempotencyKey } = require('../utils/scheduled-idempotency-key');
const mongodb = require('../mongodb');
const { successfulDestinations } = require('./resolve-destination');
const { classifySendError } = require('./replay-outcome');
const { recordAttemptLog } = require('../utils/accepted-log');
const { applyTransform } = transformer;
const getTransformationSkipReason = transformer.getTransformationSkipReason || (() => null);
const isTransformationSkipped = transformer.isTransformationSkipped || (() => false);

function updateScheduledStatus(scheduled, status, details = {}) {
  return data.updateScheduledIntegrationStatus(scheduled.id, status, {
    ...details,
    processingLeaseToken: scheduled.processingLeaseToken,
  });
}

/**
 * Generate a correlation ID (trace ID) for distributed tracing
 */
function generateCorrelationId() {
  return uuidv4();
}

// Node fires a longer timer at once.
const MAX_TIMER_MS = 2 ** 31 - 1;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mapWithConcurrencyInOrder(items, concurrency, worker) {
  const limit = Math.max(1, Math.min(items.length || 1, Math.floor(Number(concurrency) || 1)));
  let nextIndex = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      // Concurrent workers claim in order and take another row only when ready.
      // eslint-disable-next-line no-await-in-loop
      await worker(items[index], index);
    }
  }));
}

function parseAppointmentTimeValue(value) {
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw) return null;

  const meridiemMatch = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])$/);
  if (meridiemMatch) {
    const [, hoursRaw, minutes, seconds = '00', meridiem] = meridiemMatch;
    let hours = Number.parseInt(hoursRaw, 10);
    if (Number.isNaN(hours)) return null;
    if (meridiem.toUpperCase() === 'PM' && hours !== 12) hours += 12;
    if (meridiem.toUpperCase() === 'AM' && hours === 12) hours = 0;
    return `${String(hours).padStart(2, '0')}:${minutes}:${seconds}`;
  }

  if (/^\d{1,2}:\d{2}$/.test(raw)) {
    return `${raw}:00`;
  }

  if (/^\d{1,2}:\d{2}:\d{2}$/.test(raw)) {
    return raw;
  }

  return null;
}

function parseScheduledAppointmentDateTime(scheduled, integration = {}) {
  const explicitDateTime =
    scheduled?.payload?.metadata?.appointmentDateTime ||
    scheduled?.payload?.appointmentDateTime ||
    scheduled?.originalPayload?.appointmentDateTime ||
    scheduled?.originalPayload?.appt?.appointmentDateTime ||
    scheduled?.originalPayload?.visit?.dateTime ||
    null;

  if (explicitDateTime) {
    const parsedExplicit = new Date(explicitDateTime);
    if (!Number.isNaN(parsedExplicit.getTime())) {
      return parsedExplicit;
    }
  }

  const appointmentDate =
    scheduled?.payload?.metadata?.appointmentDate ||
    scheduled?.payload?.appointmentDate ||
    scheduled?.originalPayload?.appt?.apptDate ||
    scheduled?.originalPayload?.appt?.fromDate ||
    scheduled?.originalPayload?.visit?.date ||
    null;

  const appointmentTime =
    scheduled?.payload?.metadata?.appointmentTime ||
    scheduled?.payload?.appointmentTime ||
    scheduled?.originalPayload?.appt?.apptTime ||
    scheduled?.originalPayload?.appt?.fromTime ||
    scheduled?.originalPayload?.visit?.time ||
    null;

  if (!appointmentDate || !appointmentTime) {
    return null;
  }

  let normalizedDate = String(appointmentDate).trim();
  if (!normalizedDate) return null;

  if (/^\d{2}\/\d{2}\/\d{4}$/.test(normalizedDate)) {
    const [day, month, year] = normalizedDate.split('/');
    normalizedDate = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  }

  const normalizedTime = parseAppointmentTimeValue(appointmentTime);
  if (!normalizedTime) {
    return null;
  }

  const zone = scheduled?.timezone || integration?.timezone || integration?.defaultTimezone || '+05:30';
  const seconds = require('../services/script-utilities').getGlobalUtilities().datetime(normalizedDate, normalizedTime, zone);
  return Number.isFinite(seconds) ? new Date(seconds * 1000) : null;
}

function getReminderExpirationDetails(scheduled, integration, now = new Date()) {
  const name = scheduled?.integrationName || integration?.name || '';
  const messageType = scheduled?.payload?.metadata?.messageType || '';
  const scheduledFor = new Date(scheduled.reminderDueAt || scheduled.scheduledFor);
  if (Number.isNaN(scheduledFor.getTime())) {
    return { expired: false };
  }

  const appointmentAt = scheduled.reminderAppointmentAt
    ? new Date(scheduled.reminderAppointmentAt) : parseScheduledAppointmentDateTime(scheduled, integration);
  const looksLikePreAppointmentReminder = Boolean(
    appointmentAt && scheduledFor.getTime() <= appointmentAt.getTime()
  );
  const isReminder =
    /reminder/i.test(name) ||
    /reminder/i.test(messageType) ||
    looksLikePreAppointmentReminder;

  if (!isReminder) {
    return { expired: false };
  }

  if (appointmentAt && now.getTime() >= appointmentAt.getTime()) {
    const pastAppointmentMinutes = Math.round((now.getTime() - appointmentAt.getTime()) / 60000);
    return {
      expired: true,
      overdueMinutes: pastAppointmentMinutes,
      reason: `Expired reminder skipped because appointment time passed ${pastAppointmentMinutes} minutes ago`,
    };
  }

  const overdueMs = now.getTime() - scheduledFor.getTime();
  const maxOverdueMs = config.scheduler?.maxReminderOverdueMs || 60 * 60 * 1000;

  if (overdueMs <= maxOverdueMs) {
    return { expired: false };
  }

  const overdueMinutes = Math.round(overdueMs / 60000);
  return {
    expired: true,
    overdueMinutes,
    reason: `Expired reminder skipped after being overdue by ${overdueMinutes} minutes`,
  };
}

async function resolveMultiActionDelayMs(orgId) {
  const defaultDelay = config.scheduler?.multiActionDelayMs ?? config.worker?.multiActionDelayMs ?? 0;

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

/**
 * Start the scheduler worker that processes scheduled integrations
 */
function startSchedulerWorker() {
  const intervalMs = config.scheduler?.intervalMs || 60000;
  const batchSize = config.scheduler?.batchSize || 10;
  const concurrency = config.scheduler?.concurrency || 4;
  const enabled = config.scheduler?.enabled ?? true;
  const dbTimeout = config.scheduler?.dbOperationTimeoutMs || 30000;

  if (!enabled) {
    log('info', 'Scheduler worker disabled via config');
    setWorkerState('schedulerWorker', {
      enabled: false,
      running: false,
      intervalMs: null,
      meta: {
        batchSize: null,
      },
    });
    return () => {};
  }

  let running = false;
  let pollCount = 0;
  let dueTimer = null;
  let stopped = false;
  let repairPending = false; // a next occurrence could not be created: try again soon

  const armDueTimer = async () => {
    if (dueTimer) clearTimeout(dueTimer);
    dueTimer = null;
    const db = await mongodb.getDbSafe();
    const next = await db.collection('scheduled_integrations').find({ status: { $in: ['PENDING', 'OVERDUE'] } })
      .sort({ scheduledFor: 1 }).limit(1).next();
    // scheduledFor is what the claim query reads; a deferred reminder's original due time would fire at once, forever.
    const dueInMs = Math.min(
      next?.scheduledFor ? new Date(next.scheduledFor).getTime() - Date.now() : Infinity,
      repairPending ? intervalMs : Infinity
    );
    if (dueInMs === Infinity || stopped) return; // a cycle can end after stop()
    dueTimer = setTimeout(() => { dueTimer = null; void runCycle(); }, Math.min(MAX_TIMER_MS, Math.max(0, dueInMs)));
    dueTimer.unref?.();
  };

  setWorkerState('schedulerWorker', {
    enabled: true,
    eventDriven: true,
    running: true,
    startedAt: new Date(),
    intervalMs,
    meta: {
      batchSize,
      concurrency,
      dbTimeout,
    },
  });

  // Never throws: the finished row stays flagged, so the repair scan of a later cycle tries again.
  const ensureNextOccurrence = async (scheduled, correlationId) => {
    try {
      return await ensureNextRecurringOccurrence(scheduled, pollCount, correlationId);
    } catch (error) {
      repairPending = true;
      log('error', `[SCHEDULER #${pollCount}] Next recurring occurrence not confirmed; will retry`, {
        scheduledId: scheduled.id, error: error.message,
      });
      return false;
    }
  };

  const runCycle = async () => {
    if (running) {
      log('debug', 'Scheduler still processing previous cycle, skipping this poll');
      return;
    }

    running = true;
    pollCount++;
    const endRun = beginRun('schedulerWorker');
    const cycleStart = Date.now();

    try {
      // Update heartbeat at start of cycle
      markWorkerRunStart('schedulerWorker', {
        meta: {
          pollCount,
        },
      });

      log('info', `[SCHEDULER #${pollCount}] Cycle started`, {
        intervalMs,
        batchSize,
        concurrency,
      });

      // CRITICAL: Reset any integrations stuck in PROCESSING state (e.g., from worker crashes)
      // This prevents integrations from being stuck forever if processing failed
      try {
        const resetCount = await withTimeout(
          data.resetStuckProcessingIntegrations(10), // Reset integrations processing for > 10 minutes
          dbTimeout,
          'resetStuckProcessingIntegrations'
        );
        if (resetCount > 0) {
          log('warn', `[SCHEDULER #${pollCount}] Reset ${resetCount} stuck integrations from PROCESSING to PENDING`);
        }
      } catch (err) {
        log('error', `[SCHEDULER #${pollCount}] Failed to reset stuck integrations: ${err.message}`);
      }

      // A finished recurring occurrence without a confirmed successor: repair the
      // finish/next-create crash window by idempotently ensuring it.
      const sentRecurring = typeof data.getSentRecurringIntegrations === 'function'
        ? await withTimeout(data.getSentRecurringIntegrations(500), dbTimeout, 'getSentRecurringIntegrations')
        : [];
      repairPending = false;
      for (const recurring of sentRecurring) {
        // eslint-disable-next-line no-await-in-loop
        await ensureNextOccurrence(recurring);
      }

      // Fetch pending scheduled integrations (now with atomic claiming)
      const scheduledIntegrations = await withTimeout(
        data.getPendingScheduledIntegrations(batchSize),
        dbTimeout,
        'getPendingScheduledIntegrations'
      );

      log('info', `[SCHEDULER #${pollCount}] Fetched ${scheduledIntegrations.length} pending scheduled integrations`, {
        count: scheduledIntegrations.length,
      });

      let sentCount = 0;
      let failedCount = 0;
      let recurringCreatedCount = 0;

      await mapWithConcurrencyInOrder(scheduledIntegrations, concurrency, async (scheduled) => {
        const correlationId = generateCorrelationId();
        const orgId = scheduled.orgId;
        const protectedReminder = scheduled.reminderRevision !== undefined;
        const updateStatus = (status, details = {}) => updateScheduledStatus(scheduled, status,
          protectedReminder ? { ...details, reminderClaim: scheduled } : details);
        // A final outcome that is not a deliberate cancellation: a recurring series goes on.
        const seriesContinues = Boolean(scheduled.recurringConfig && !scheduled.recurringConfig.nextEnsuredAt);
        const finish = async (status, details = {}) => {
          const updated = await updateStatus(status, seriesContinues ? { ...details, nextOccurrenceDue: true } : details);
          if (updated && seriesContinues && await ensureNextOccurrence(scheduled, correlationId)) recurringCreatedCount++;
          return updated;
        };

        try {
          log('info', `[SCHEDULER #${pollCount}] Processing scheduled integration`, {
            correlationId,
            id: scheduled.id,
            orgId,
            integrationName: scheduled.integrationName,
            scheduledFor: scheduled.scheduledFor,
            eventType: scheduled.eventType,
            status: scheduled.status,
            attemptCount: scheduled.attemptCount || 0,
            isRecurring: !!scheduled.recurringConfig,
            occurrenceNumber: scheduled.recurringConfig?.occurrenceNumber,
          });

          // Fetch integration configuration for auth and circuit breaker
          // eslint-disable-next-line no-await-in-loop
          const integration = await withTimeout(
            data.getIntegration(scheduled.integrationConfigId),
            dbTimeout,
            'getIntegration'
          );

          if (!integration) {
            log('warn', `[SCHEDULER #${pollCount}] Integration config not found`, {
              correlationId,
              scheduledId: scheduled.id,
              integrationConfigId: scheduled.integrationConfigId,
            });
            // eslint-disable-next-line no-await-in-loop
            await withTimeout(
              updateStatus('FAILED', {
                errorMessage: 'Integration configuration not found',
              }),
              dbTimeout,
              'updateScheduledIntegrationStatus'
            ).catch((err) => {
              log('warn', `Failed to update scheduled integration status: ${err.message}`, {
                scheduledId: scheduled.id,
              });
            });
            failedCount++;
            return;
          }

          const successfulExecutions = await withTimeout(
            data.getSuccessfulScheduledExecutions(scheduled.id, orgId),
            dbTimeout,
            'getSuccessfulScheduledExecutions'
          );
          // Which destinations already succeeded: matched by permanent id, not by stored position.
          const done = successfulDestinations(integration, successfulExecutions.executions);
          if (done.held && !successfulExecutions.rowSucceeded) {
            // An older record cannot be matched to a destination safely: send nothing, say why.
            await withTimeout(
              finish('FAILED', { errorMessage: done.held }),
              dbTimeout,
              'updateScheduledIntegrationStatus'
            ).catch((err) => {
              log('warn', `Failed to update scheduled integration status: ${err.message}`, { scheduledId: scheduled.id });
            });
            failedCount++;
            return;
          }
          const actionCount = Array.isArray(integration.actions) ? integration.actions.length : 0;
          const allActionsSucceeded = actionCount > 0 && Array.from({ length: actionCount }, (_unused, index) => index)
            .every((index) => done.indexes.includes(index));
          if (successfulExecutions.rowSucceeded || allActionsSucceeded) {
            const statusUpdated = await finish('SENT', {
              deliveredAt: new Date().toISOString(),
              deliveryLogId: successfulExecutions.logId,
              attemptCount: scheduled.attemptCount || 1,
            });
            if (statusUpdated) {
              await data.recordDeliverySuccess(integration.id);
              sentCount++;
            }
            log('info', `[SCHEDULER #${pollCount}] Recovered accepted scheduled integration without resending`, {
              scheduledId: scheduled.id,
              orgId,
              statusUpdated,
            });
            return;
          }
          // Positions in the integration as it is now, found through the destinations' ids.
          scheduled.successfulActionIndexes = done.indexes;
          scheduled.successfulActionIds = successfulExecutions.actionIds || [];

          // Check if integration is still active
          if (!integration.isActive) {
            log('info', `[SCHEDULER #${pollCount}] Integration is inactive, skipping`, {
              correlationId,
              scheduledId: scheduled.id,
              integrationId: integration.id,
            });
            // eslint-disable-next-line no-await-in-loop
            await withTimeout(
              updateStatus('CANCELLED', {
                errorMessage: 'Integration configuration is inactive',
              }),
              dbTimeout,
              'updateScheduledIntegrationStatus'
            ).catch((err) => {
              log('warn', `Failed to update scheduled integration status: ${err.message}`, {
                scheduledId: scheduled.id,
              });
            });
            return;
          }

          // Check circuit breaker
          // eslint-disable-next-line no-await-in-loop
          const circuitStatus = await withTimeout(
            data.checkCircuitState(integration.id),
            dbTimeout,
            'checkCircuitState'
          );
          if (circuitStatus.isOpen && !protectedReminder) {
            // Same wait-and-try-again as a reminder below; no attempt is used up.
            const reopensAt = new Date(circuitStatus.retryAt || Date.now() + intervalMs).getTime() + 1000;
            log('warn', `[SCHEDULER #${pollCount}] Circuit breaker is OPEN, deferring`, {
              correlationId,
              scheduledId: scheduled.id,
              integrationId: integration.id,
              circuitState: circuitStatus.state,
            });
            // eslint-disable-next-line no-await-in-loop
            await withTimeout(
              updateStatus('PENDING', {
                scheduledFor: new Date(Math.max(reopensAt, Date.now() + 1000)).toISOString(),
                errorMessage: `Waiting for the circuit breaker: ${circuitStatus.reason}`,
              }),
              dbTimeout,
              'updateScheduledIntegrationStatus'
            ).catch((err) => {
              log('warn', `Failed to update scheduled integration status: ${err.message}`, {
                scheduledId: scheduled.id,
              });
            });
            return;
          }

          if (circuitStatus.isOpen && protectedReminder) {
            await updateStatus('PENDING', { scheduledFor: new Date(Date.now() + intervalMs).toISOString(),
              errorMessage: 'Circuit is open; defer until it recovers or reminder expires' });
            return;
          }

          const reminderExpiration = getReminderExpirationDetails(scheduled, integration);
          if (reminderExpiration.expired) {
            log('warn', `[SCHEDULER #${pollCount}] Skipping expired overdue reminder`, {
              correlationId,
              scheduledId: scheduled.id,
              integrationId: integration.id,
              scheduledFor: scheduled.scheduledFor,
              overdueMinutes: reminderExpiration.overdueMinutes,
              messageType: scheduled.payload?.metadata?.messageType,
              bookingNumber: scheduled.originalPayload?.appt?.bookingNumber,
              appointmentDate:
                scheduled.payload?.metadata?.appointmentDate || scheduled.originalPayload?.appt?.apptDate,
            });

            // eslint-disable-next-line no-await-in-loop
            await data
              .recordLog(orgId, {
                integrationConfigId: integration.id,
                integrationName: integration.name,
                eventId: scheduled.originalEventId || null,
                eventType: scheduled.eventType,
                status: 'SKIPPED',
                errorCategory: 'SCHEDULED_MESSAGE_EXPIRED',
                responseStatus: 204,
                responseTimeMs: 0,
                attemptCount: scheduled.attemptCount || 1,
                originalPayload: scheduled.originalPayload,
                requestPayload: scheduled.payload,
                errorMessage: reminderExpiration.reason,
                targetUrl: scheduled.targetUrl,
                httpMethod: scheduled.httpMethod || 'POST',
                correlationId,
                traceId: correlationId,
                requestHeaders: null,
              })
              .catch(() => {});

            // eslint-disable-next-line no-await-in-loop
            await withTimeout(
              finish('CANCELLED', {
                errorMessage: reminderExpiration.reason,
              }),
              dbTimeout,
              'updateScheduledIntegrationStatus'
            ).catch((err) => {
              log('warn', `Failed to cancel expired reminder: ${err.message}`, {
                scheduledId: scheduled.id,
              });
            });

            return;
          }

          // Deliver the scheduled integration
          // eslint-disable-next-line no-await-in-loop
          const deliveryResult = await deliverScheduledIntegration(scheduled, integration, pollCount, correlationId);

          if (deliveryResult.status === 'SKIPPED') {
            await finish('CANCELLED', {
              errorMessage: deliveryResult.errorMessage,
              attemptCount: deliveryResult.attemptCount,
            });
          } else if (deliveryResult.status === 'SUCCESS') {
            log('info', `[SCHEDULER #${pollCount}] Scheduled integration delivered successfully`, {
              correlationId,
              scheduledId: scheduled.id,
              responseStatus: deliveryResult.responseStatus,
            });

            // Update status - CRITICAL: Check if update succeeded
            // eslint-disable-next-line no-await-in-loop
            const statusUpdateSuccess = await finish('SENT', {
              deliveredAt: new Date().toISOString(),
              deliveryLogId: deliveryResult.logId,
              attemptCount: deliveryResult.attemptCount,
            });

            if (!statusUpdateSuccess) {
              log(
                'error',
                `[SCHEDULER #${pollCount}] CRITICAL: Failed to update scheduled integration status to SENT!`,
                {
                  correlationId,
                  scheduledId: scheduled.id,
                  orgId,
                  currentStatus: scheduled.status,
                }
              );
              // Don't continue to create next occurrence if we couldn't mark current one as SENT
              failedCount++;
              return;
            }

            // CIRCUIT BREAKER: Record success
            // eslint-disable-next-line no-await-in-loop
            await data.recordDeliverySuccess(integration.id);

            sentCount++;
          } else if (deliveryResult.status === 'SKIPPED') {
            // A before_send stage skipped it (logged SKIPPED): not a failure of the target.
            // eslint-disable-next-line no-await-in-loop
            await updateStatus('CANCELLED', {
              errorMessage: deliveryResult.errorMessage,
              attemptCount: deliveryResult.attemptCount,
            });
          } else if (deliveryResult.status === 'RETRYING') {
            log('warn', `[SCHEDULER #${pollCount}] Scheduled integration retrying`, {
              correlationId,
              scheduledId: scheduled.id,
              nextAttemptAt: deliveryResult.nextAttemptAt,
              error: deliveryResult.errorMessage,
            });

            // Reschedule with backoff
            // eslint-disable-next-line no-await-in-loop
            await updateStatus('PENDING', {
              errorMessage: deliveryResult.errorMessage,
              scheduledFor: deliveryResult.nextAttemptAt,
              attemptCount: deliveryResult.attemptCount,
            });
          } else {
            log('error', `[SCHEDULER #${pollCount}] Scheduled integration delivery failed`, {
              correlationId,
              scheduledId: scheduled.id,
              error: deliveryResult.errorMessage,
            });

            // Update status - Check if update succeeded
            // eslint-disable-next-line no-await-in-loop
            const failedUpdateSuccess = await finish('FAILED', {
              errorMessage: deliveryResult.errorMessage,
              attemptCount: deliveryResult.attemptCount,
            });

            if (!failedUpdateSuccess) {
              log('warn', `[SCHEDULER #${pollCount}] Failed to update scheduled integration status to FAILED`, {
                correlationId,
                scheduledId: scheduled.id,
                orgId,
              });
            }

            // CIRCUIT BREAKER: Record failure
            // eslint-disable-next-line no-await-in-loop
            await data.recordDeliveryFailure(integration.id);

            failedCount++;
          }
        } catch (err) {
          logError(err, {
            scope: 'scheduler-worker:processScheduled',
            scheduledId: scheduled.id,
            correlationId,
          });

          // Update status
          // eslint-disable-next-line no-await-in-loop
          await finish('FAILED', {
            errorMessage: err.message,
          });

          failedCount++;
        }
      });

      const cycleTime = Date.now() - cycleStart;
      log('info', `[SCHEDULER #${pollCount}] Cycle completed`, {
        durationMs: cycleTime,
        sent: sentCount,
        failed: failedCount,
        recurringCreated: recurringCreatedCount,
      });
      markWorkerRunSuccess('schedulerWorker', {
        meta: {
          pollCount,
          cycleDurationMs: cycleTime,
          sentCount,
          failedCount,
          recurringCreatedCount,
        },
      });
    } catch (err) {
      markWorkerRunError('schedulerWorker', err, {
        meta: {
          pollCount,
        },
      });
      logError(err, {
        scope: 'scheduler-worker:cycle',
        pollCount,
      });
    } finally {
      endRun();
      running = false;
      armDueTimer().catch((error) => log('warn', 'Could not arm scheduled delivery timer', { error: error.message }));
    }
  };

  const wakeup = createMongoChangeWakeup({
    collection: 'scheduled_integrations',
    checkpointId: 'scheduler-worker', workerName: 'schedulerWorker',
    pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] }, 'fullDocument.status': 'PENDING' } }],
    onChange: runCycle,
    onState: (active) => { if (active) runCycle(); },
  });
  wakeup.start();
  runCycle();

  log('info', `Scheduler worker started (interval ${intervalMs}ms, batch ${batchSize})`);
  return async () => {
    stopped = true;
    if (dueTimer) clearTimeout(dueTimer);
    await wakeup.stop();
    stopWorker('schedulerWorker');
  };
}

async function ensureNextRecurringOccurrence(scheduled, pollCount, correlationId = null) {
  const recurringConfig = scheduled?.recurringConfig;
  if (!recurringConfig) return false;
  const markEnsured = () => typeof data.markRecurringOccurrenceEnsured === 'function'
    ? data.markRecurringOccurrenceEnsured(scheduled.id)
    : Promise.resolve(false);
  // The series was cancelled while this occurrence was being sent.
  const stoppedByCancellation = async () => {
    const reason = typeof data.getSeriesCancelReason === 'function' ? await data.getSeriesCancelReason(scheduled.id) : null;
    if (!reason) return false;
    await data.stopRecurringSeries(scheduled.id, reason); // also cancels a next occurrence created meanwhile
    await markEnsured();
    log('info', `[SCHEDULER #${pollCount}] Recurring series ends here: it was cancelled`, { correlationId, scheduledId: scheduled.id, reason });
    return true;
  };
  if (await stoppedByCancellation()) return false;
  const occurrenceNumber = recurringConfig.occurrenceNumber || 1;
  let nextNumber = occurrenceNumber + 1;
  if (typeof data.getRecurringOccurrence === 'function') {
    const existingNext = await data.getRecurringOccurrence({
      orgId: scheduled.orgId,
      integrationConfigId: scheduled.integrationConfigId,
      originalEventId: scheduled.originalEventId,
      occurrenceNumber: nextNumber,
    });
    if (existingNext) { await markEnsured(); return true; }
  }
  let nextOccurrence = calculateNextOccurrence(recurringConfig, nextNumber);
  if (!nextOccurrence) {
    log('info', `[SCHEDULER #${pollCount}] Recurring series completed`, {
      correlationId, scheduledId: scheduled.id, totalOccurrences: occurrenceNumber,
    });
    await markEnsured();
    return false;
  }
  // Skip missed slots after downtime, but keep the next slot on the original
  // anchor instead of resetting the cadence from the send completion time.
  if (nextOccurrence <= Date.now() && recurringConfig.intervalMs > 0) {
    nextNumber = Math.floor((Date.now() - recurringConfig.firstOccurrence) / recurringConfig.intervalMs) + 2;
    nextOccurrence = calculateNextOccurrence(recurringConfig, nextNumber);
  }
  if (!nextOccurrence || (recurringConfig.endDate && nextOccurrence > recurringConfig.endDate)) {
    await markEnsured();
    return false;
  }
  let created;
  try {
    created = await data.createScheduledIntegration({
      integrationConfigId: scheduled.integrationConfigId,
      integrationName: scheduled.integrationName,
      orgId: scheduled.orgId,
      originalEventId: scheduled.originalEventId,
      eventType: scheduled.eventType,
      scheduledFor: nextOccurrence,
      payload: scheduled.payload,
      originalPayload: scheduled.originalPayload || scheduled.payload,
      targetUrl: scheduled.targetUrl,
      httpMethod: scheduled.httpMethod,
      timezone: scheduled.timezone || recurringConfig.timezone || null,
      subject: scheduled.subject || null,
      subjectExtraction: scheduled.subjectExtraction || null,
      lifecycleRules: scheduled.lifecycleRules || [],
      cancelOnEvents: scheduled.cancelOnEvents || [],
      recurringConfig: { ...recurringConfig, occurrenceNumber: nextNumber },
    });
  } catch (error) {
    log('error', `[SCHEDULER #${pollCount}] Failed to ensure next recurring occurrence`, {
      correlationId, scheduledId: scheduled.id, occurrenceNumber: nextNumber, error: error.message,
    });
    throw error;
  }
  if (await stoppedByCancellation()) return false;
  log('info', `[SCHEDULER #${pollCount}] Next occurrence ensured`, {
    correlationId, scheduledId: scheduled.id, nextOccurrence: new Date(nextOccurrence).toISOString(), occurrenceNumber: nextNumber,
  });
  await markEnsured();
  return !!created;
}

/**
 * Deliver a scheduled integration
 */
function computeRetryDelaySeconds(attemptCount, integration) {
  const fixed = normalizeRetryDelay(integration?.retryDelaySeconds);
  if (fixed) return fixed;
  let delaySeconds = 10 * 2 ** (attemptCount - 1);
  delaySeconds = Math.min(delaySeconds, 240);
  const jitter = Math.random() * 2;
  return Math.floor(delaySeconds + jitter);
}

async function safeRead(resp) {
  try {
    const text = await resp.text();
    return text.slice(0, 5000);
  } catch (err) {
    return `Unable to read response: ${err.message}`;
  }
}

/**
 * One action of a scheduled integration, sent by the delivery engine's own action
 * send (so every kind of action works, with provider templates, response handling
 * and stages), and reported in the scheduler's terms:
 *   { status: SUCCESS | SKIPPED | FAILED, responseStatus, errorMessage, shouldRetry }
 * The scheduler owns retries of the whole scheduled item, so the engine neither
 * queues a DLQ entry nor decides on a retry here: `shouldRetry` just says the
 * failure was retryable.
 */
async function deliverScheduledAction(
  action,
  actionIndex,
  payload,
  scheduled,
  integration,
  pollCount,
  traceId,
  attemptCount,
  executionLogger = null
) {
  const orgId = scheduled.orgId || integration.orgId;
  const evt = {
    id: scheduled.id,
    eventId: scheduled.originalEventId || null,
    event_type: scheduled.eventType,
    payload,
    attempt_count: attemptCount - 1,
    orgId,
  };
  let logged = null;
  const outcome = await deliverSingleAction(integration, action, evt, pollCount, actionIndex, traceId, executionLogger, {
    triggerType: 'SCHEDULED',
    noDlq: true,
    extraHeaders: {
      'X-Scheduled-Integration-ID': scheduled.id,
      'Idempotency-Key': scheduledIdempotencyKey(scheduled, actionIndex),
    },
    onRecorded: (entry) => {
      logged = entry;
    },
  });
  const status = outcome.status === 'SUCCESS' || outcome.status === 'SKIPPED' ? outcome.status : 'FAILED';
  return {
    status,
    responseStatus: logged ? logged.responseStatus : null,
    errorMessage: logged ? logged.errorMessage || null : null,
    shouldRetry: outcome.status === 'RETRYING',
  };
}

async function deliverScheduledMultiAction(
  scheduled,
  integration,
  pollCount = 0,
  correlationId = null,
  attemptCount = 1,
  payload = {},
  executionLogger = null
) {
  const traceId = correlationId || generateCorrelationId();
  const orgId = scheduled.orgId || integration.orgId;
  const multiActionDelayMs = resolveActionDelay(integration, await resolveMultiActionDelayMs(orgId));

  if (integration.useStepsForActions === true) {
    try {
      await enqueueActionsAsSteps({
        integration,
        evt: { id: scheduled.id, eventId: scheduled.originalEventId, event_type: scheduled.eventType, payload, orgId, sendGeneration: scheduled.sendGeneration },
        executionLogger, traceId, delayMs: multiActionDelayMs, triggerType: 'SCHEDULED',
      });
      if (executionLogger) await executionLogger.updateStatus('pending');
      return { status: 'SUCCESS', responseStatus: 200, errorMessage: null, attemptCount, queued: true };
    } catch (error) {
      return { status: 'FAILED', responseStatus: 500, errorMessage: error.message, attemptCount };
    }
  }

  let successCount = 0;
  let failureCount = 0;
  let skippedCount = 0;
  let retryable = false;
  let lastError = null;

  for (let i = 0; i < (integration.actions || []).length; i++) {
    if (scheduled.successfulActionIndexes?.includes(i)) {
      successCount++;
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const result = await deliverScheduledAction(
      integration.actions[i],
      i,
      payload,
      scheduled,
      integration,
      pollCount,
      traceId,
      attemptCount,
      executionLogger
    );
    if (result.status === 'SUCCESS') {
      successCount++;
    } else if (result.status === 'SKIPPED') {
      skippedCount++;
    } else {
      failureCount++;
      lastError = result.errorMessage || lastError;
      if (result.shouldRetry) {
        retryable = true;
      }
    }

    if (multiActionDelayMs > 0 && i < (integration.actions || []).length - 1) {
      // eslint-disable-next-line no-await-in-loop
      await sleep(multiActionDelayMs);
    }
  }

  let result;
  if (failureCount === 0 && successCount > 0) {
    result = { status: 'SUCCESS', responseStatus: 200, errorMessage: null, attemptCount };
  } else if (failureCount === 0 && successCount === 0 && skippedCount > 0) {
    result = { status: 'SKIPPED', responseStatus: 204, errorMessage: 'All actions skipped', attemptCount };
  } else {
    const maxRetries = retryCountOrDefault(integration);
    if (retryable && attemptCount < maxRetries) {
      const delaySeconds = computeRetryDelaySeconds(attemptCount, integration);
      result = {
        status: 'RETRYING',
        responseStatus: 500,
        errorMessage: lastError || 'Retrying scheduled integration',
        nextAttemptAt: new Date(Date.now() + delaySeconds * 1000).toISOString(),
        attemptCount,
      };
    } else {
      result = {
        status: 'FAILED',
        responseStatus: 500,
        errorMessage: lastError || 'Scheduled integration failed',
        attemptCount,
      };
    }
  }

  if (executionLogger) {
    if (result.status === 'SUCCESS') {
      await executionLogger
        .success({
          response: {
            statusCode: 200,
            body: { successCount, failureCount, skippedCount },
          },
          metadata: { successCount, failureCount, skippedCount },
        })
        .catch(() => {});
    } else if (result.status === 'SKIPPED') {
      await executionLogger.updateStatus('skipped').catch(() => {});
    } else if (result.status === 'RETRYING') {
      await executionLogger.updateStatus('retrying').catch(() => {});
    } else {
      const error = new Error(result.errorMessage || 'Scheduled integration failed');
      error.code = failureCount > 0 && successCount > 0 ? 'PARTIAL_FAILURE' : 'ACTION_FAILURE';
      await executionLogger
        .fail(error, {
          createDLQ: false,
          response: {
            statusCode: result.responseStatus || 500,
            body: { successCount, failureCount, skippedCount },
          },
        })
        .catch(() => {});
    }
  }

  return result;
}

async function deliverScheduledIntegrationCore(scheduled, integration, pollCount = 0, correlationId = null) {
  const prefix = pollCount > 0 ? `[SCHEDULER #${pollCount}] ` : '';
  const traceId = correlationId || generateCorrelationId();
  const start = Date.now();
  const attemptCount = (scheduled.attemptCount || 0) + 1;
  const payload = scheduled.payload || scheduled.originalPayload || {};
  const orgId = scheduled.orgId || integration.orgId;
  const protectedReminder = scheduled.reminderRevision !== undefined;
  let dispatchAuthorized = false;
  let requestDispatched = false;
  let acceptedStatus = null; // the partner's 2xx: nothing after it may turn this into a resend
  let timer;

  // Create execution logger for scheduled integrations
  const executionLogger = createExecutionLogger({
    traceId,
    direction: 'SCHEDULED',
    triggerType: 'SCHEDULE',
    integrationConfigId: integration.id,
    integrationName: integration.name,
    // Prefer scheduled's original event type, but fall back to integration config's eventType
    // so the Delivery Logs UI doesn't show a blank Event column for scheduled runs.
    eventType: scheduled.eventType || integration.eventType || null,
    eventId: scheduled.originalEventId || null,
    orgId,
    messageId: scheduled.id || null,
    request: {
      url: scheduled.targetUrl,
      method: scheduled.httpMethod,
      headers: {},
      body: payload,
    },
  });

  // Start execution logging
  await executionLogger.start().catch((err) => {
    log('warn', 'Failed to start execution logger', { error: err.message, traceId });
  });

  if (integration.actions && Array.isArray(integration.actions) && integration.actions.length > 0) {
    if (protectedReminder) {
      return { status: 'FAILED', errorMessage: 'Appointment reminders require a single outbound request', attemptCount };
    }
    return deliverScheduledMultiAction(
      scheduled,
      integration,
      pollCount,
      traceId,
      attemptCount,
      payload,
      executionLogger
    );
  }

  // Pipeline stages (src/stages): inline hooks around the send, and deferred work
  // written with each log write. A no-op for integrations without stages.
  const redaction = await effectiveRedaction(orgId, integration);
  const stages = createAttemptStages({
    integration,
    evt: { payload: scheduled.originalPayload || payload },
    orgId,
    attempt: attemptCount,
    traceId,
    redaction,
  });
  const recordAttempt = async (logPayload, outcome) => {
    const recordedId = await recordAttemptLog(orgId, await stages.decorate(logPayload, { outcome }));
    await stages.drain(recordedId);
    return recordedId;
  };

  // What every log of this scheduled delivery carries; each exit adds what is its own.
  const baseLog = {
    integrationConfigId: integration.id,
    integrationName: integration.name,
    eventType: scheduled.eventType,
    direction: 'SCHEDULED',
    triggerType: 'SCHEDULED',
    scheduledIntegrationId: String(scheduled.id),
    attemptCount,
    originalPayload: scheduled.originalPayload || payload,
    targetUrl: scheduled.targetUrl,
    httpMethod: scheduled.httpMethod,
    correlationId: traceId,
    traceId,
  };
  // What is sent: the payload, until the Send step sets message fields on it.
  let outgoing = payload;

  try {
    // The final request still passes through requestFetchForOrg, which enforces
    // the org destination allowlist before resolving or opening the socket.
    const urlCheck = validateTargetUrl(scheduled.targetUrl, { ...config.security, allowPrivate: true });
    if (!urlCheck.valid) {
      // Log validation failure
      await executionLogger
        .addStep('url_validation', {
          status: 'failed',
          durationMs: 0,
          error: { message: urlCheck.reason },
        })
        .catch(() => {});

      await recordAttempt({
        ...baseLog,
        status: 'FAILED',
        responseStatus: 400,
        responseTimeMs: 0,
        requestPayload: payload,
        errorMessage: `${prefix}${urlCheck.reason}`,
        requestHeaders: null,
      });

      // Mark execution as failed
      const error = new Error(urlCheck.reason);
      error.code = 'INVALID_URL';
      await executionLogger
        .fail(error, {
          payload,
          statusCode: 400,
        })
        .catch(() => {});

      return { status: 'FAILED', responseStatus: 400, errorMessage: urlCheck.reason, attemptCount };
    }

    // Log successful validation
    await executionLogger
      .addStep('url_validation', {
        status: 'success',
        durationMs: 0,
      })
      .catch(() => {});

    // Pre-delivery checks: URLs the target will fetch itself must be reachable first
    const legacyChecks = checkBeforeDelivery(integration.preDeliveryChecks, {
      requestPayload: payload,
      eventPayload: scheduled.originalPayload || payload,
      urlOptions: config.security,
      orgId: scheduled.orgId || integration.orgId,
      executionLogger,
    });
    // While migrating, the stage that takes them over runs alongside and is compared.
    const shadowChecks = stages.shadow('preDeliveryChecks', {
      request: { target: scheduled.targetUrl, method: scheduled.httpMethod, body: payload },
      legacy: legacyChecks.then(preDeliveryDecision),
    });
    let checkFailure = await legacyChecks;
    await shadowChecks;

    // before_send stages see the request about to go out; a gate can skip, fail or
    // (when the stage allows it) retry the delivery. Nothing has been sent yet.
    let gate = { proceed: true, headers: {}, query: {}, body: payload };
    if (!checkFailure) {
      gate = await stages.beforeSend({ target: scheduled.targetUrl, method: scheduled.httpMethod, body: payload });
      if (!gate.proceed && gate.status === 'SKIPPED') {
        const skipMessage = `${prefix}Skipping delivery: ${gate.message}`;
        await recordAttempt({
          ...baseLog,
          status: 'SKIPPED',
          responseStatus: 204,
          responseTimeMs: Date.now() - start,
          requestPayload: payload,
          errorMessage: skipMessage,
          requestHeaders: null,
        });
        await executionLogger.updateStatus('skipped').catch(() => {});
        return { status: 'SKIPPED', responseStatus: 204, errorMessage: skipMessage, attemptCount };
      }
      if (!gate.proceed) {
        checkFailure = { errorMessage: gate.message, retryable: gate.status === 'RETRYING', responseStatus: null, code: 'STAGE_GATE_FAILED' };
      }
    }
    if (checkFailure) {
      const maxRetries = retryCountOrDefault(integration);
      const willRetry = checkFailure.retryable && attemptCount < maxRetries;
      const errorMessage = `${prefix}${checkFailure.errorMessage}`;

      await recordAttempt({
        ...baseLog,
        status: willRetry ? 'RETRYING' : 'FAILED',
        responseStatus: checkFailure.responseStatus,
        responseTimeMs: Date.now() - start,
        requestPayload: payload,
        errorMessage,
        shouldRetry: willRetry,
        requestHeaders: null,
      });

      if (willRetry) {
        await executionLogger.updateStatus('retrying').catch(() => {});
        const delaySeconds = computeRetryDelaySeconds(attemptCount, integration);
        return {
          status: 'RETRYING',
          responseStatus: checkFailure.responseStatus,
          errorMessage,
          nextAttemptAt: new Date(Date.now() + delaySeconds * 1000).toISOString(),
          attemptCount,
        };
      }

      const error = new Error(errorMessage);
      error.code = checkFailure.code || 'PRE_DELIVERY_CHECK_FAILED';
      error.statusCode = checkFailure.responseStatus || null;
      await executionLogger
        .fail(error, {
          payload,
          statusCode: checkFailure.responseStatus || null,
          // A permanent failure fails the same way again; only exhausted retries reach the DLQ.
          createDLQ: checkFailure.retryable,
        })
        .catch(() => {});
      return { status: 'FAILED', responseStatus: checkFailure.responseStatus, errorMessage, attemptCount };
    }
    // The message as the Send step completed it (its message fields set).
    outgoing = gate.body;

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
          const retryAfter = rateResult.retryAfter ? `, retry after ${rateResult.retryAfter}s` : '';
          const errorMessage = `${prefix}Rate limit exceeded${retryAfter}`;

          await recordAttempt({
            ...baseLog,
            status: 'RETRYING',
            responseStatus: 429,
            responseTimeMs: 0,
            requestPayload: outgoing,
            errorMessage,
            shouldRetry: true,
            requestHeaders: null,
          });

          await executionLogger.updateStatus('retrying').catch(() => {});

          const delaySeconds = computeRetryDelaySeconds(attemptCount, integration);
          return {
            status: 'RETRYING',
            responseStatus: 429,
            errorMessage,
            nextAttemptAt: new Date(Date.now() + delaySeconds * 1000).toISOString(),
            attemptCount,
          };
        }
      } catch (error) {
        log('warn', 'Rate limit check failed', {
          integrationId: integration.id,
          error: error.message,
        });
      }
    }

    // Build HTTP request
    const controller = new AbortController();
    const timeout = integration.timeoutMs ?? config.worker?.timeoutMs ?? 10000;

    const headers = await buildAuthHeaders(integration, scheduled.httpMethod, scheduled.targetUrl);
    headers['Content-Type'] = 'application/json';
    // The Send step's bindings: values from before_send stages (a token, for example).
    Object.assign(headers, gate.headers);
    headers['X-Correlation-ID'] = traceId;
    headers['X-Trace-ID'] = traceId;
    headers['X-Scheduled-Integration-ID'] = scheduled.id;
    headers['Idempotency-Key'] = scheduledIdempotencyKey(scheduled, 0);

    // WEBHOOK SIGNING: Generate signature
    let messageId = null;
    let timestamp = null;
    let signatureHeaders = null;

    if (integration.enableSigning && integration.signingSecrets && integration.signingSecrets.length > 0) {
      try {
        messageId = uuidv4();
        timestamp = Math.floor(Date.now() / 1000);
        const payloadString = JSON.stringify(outgoing);

        signatureHeaders = generateSignatureHeaders(integration.signingSecrets, messageId, timestamp, payloadString);

        Object.assign(headers, signatureHeaders);

        log('debug', `${prefix}Integration signature generated`, {
          messageId,
          timestamp,
          scheduledId: scheduled.id,
        });
      } catch (signError) {
        log('error', `${prefix}Failed to generate integration signature`, {
          error: signError.message,
          scheduledId: scheduled.id,
        });
        const error = new Error(`Signing is enabled but signature generation failed: ${signError.message}`);
        error.code = 'SIGNING_FAILED';
        throw error;
      }
    }

    if (protectedReminder) {
      dispatchAuthorized = await data.authorizeAppointmentReminderDispatch(scheduled);
      if (!dispatchAuthorized) {
        clearTimeout(timer);
        await executionLogger.updateStatus('skipped').catch(() => {});
        return { status: 'SKIPPED', errorMessage: 'Appointment reminder cancelled, superseded, duplicated, or expired before dispatch', attemptCount };
      }
    }
    timer = setTimeout(() => controller.abort(), timeout);

    // Make HTTP request
    const httpStart = Date.now();
    requestDispatched = true;
    const resp = await sendWithTokenRetry({ headers, url: withQuery(scheduled.targetUrl, gate.query) }, (url) => requestFetchForOrg(url, {
      method: scheduled.httpMethod,
      headers,
      body: JSON.stringify(outgoing),
      signal: controller.signal,
      ...(protectedReminder ? { redirect: 'error' } : {}),
    }, scheduled.orgId));

    clearTimeout(timer);
    const responseTimeMs = Date.now() - start;
    const httpDuration = Date.now() - httpStart;

    // Read response body
    const responseBody = await safeRead(resp);

    // Determine status
    let deliveryStatus = 'FAILED';
    let errorMessage = null;
    let shouldRetry = false;

    // after_response stages inspect an accepted send. Their result is logged
    // as stage evidence and cannot turn an accepted 2xx into a resend.
    const verdict = await stages.afterResponse(deliveryResponse({ status: resp.status, headers: headersObject(resp), body: responseBody }));

    // A reminder is judged by the route's response rules when it has them, since providers differ in how
    // they say "accepted". Without a matching rule the strict default applies.
    const rule = protectedReminder
      ? evaluateResponseRules(integration.responseRules, { status: resp.status, bodyText: responseBody }) : null;
    if (rule) {
      deliveryStatus = rule.outcome === 'SUCCESS' ? 'SUCCESS' : 'FAILED';
      shouldRetry = rule.outcome === 'RETRY';
      errorMessage = rule.outcome === 'SUCCESS' ? null : `${rule.reason} (HTTP ${resp.status})`;
    } else if (protectedReminder) {
      const reminderResponse = evaluateReminderResponse(resp.status, responseBody);
      deliveryStatus = reminderResponse.accepted ? 'SUCCESS' : 'FAILED';
      shouldRetry = reminderResponse.retry === true;
      errorMessage = reminderResponse.reason || null;
    } else if (resp.status >= 200 && resp.status < 300) {
      deliveryStatus = 'SUCCESS';
    } else if (resp.status >= 500) {
      errorMessage = `Server error: ${resp.status}`;
      shouldRetry = true;
    } else if (resp.status === 429) {
      errorMessage = 'Rate limited';
      shouldRetry = true;
    } else if (resp.status >= 400) {
      errorMessage = `Client error: ${resp.status}`;
      shouldRetry = false;
    }

    if (deliveryStatus === 'SUCCESS') acceptedStatus = resp.status;

    // Log HTTP request step
    await executionLogger
      .addStep('http_request', {
        status: deliveryStatus === 'SUCCESS' ? 'success' : 'failed',
        durationMs: httpDuration,
        metadata: {
          statusCode: resp.status,
          method: scheduled.httpMethod,
          url: scheduled.targetUrl,
        },
        error: deliveryStatus === 'SUCCESS' ? null : { message: errorMessage },
      })
      .catch(() => {});

    // Record delivery log (a failure that will be retried is logged FAILED but is not terminal)
    const maxRetries = retryCountOrDefault(integration);
    const willRetry = deliveryStatus !== 'SUCCESS' && shouldRetry && attemptCount < maxRetries &&
      (!protectedReminder || !dispatchAuthorized);
    const deliveryLogId = await recordAttempt({
      ...baseLog,
      status: deliveryStatus,
      responseStatus: resp.status,
      responseBody,
      responseTimeMs,
      requestPayload: outgoing,
      errorMessage,
      requestHeaders: headers,
      messageId,
      timestamp,
      signature: signatureHeaders ? signatureHeaders['X-Integration-Signature'] : null,
      signatureHeaders,
    }, willRetry ? 'RETRYING' : deliveryStatus);

    if (willRetry) {
      const delaySeconds = computeRetryDelaySeconds(attemptCount, integration);

      // Update status to retrying (don't create DLQ yet)
      await executionLogger.updateStatus('retrying').catch(() => {});

      return {
        status: 'RETRYING',
        responseStatus: resp.status,
        errorMessage,
        nextAttemptAt: new Date(Date.now() + delaySeconds * 1000).toISOString(),
        attemptCount,
      };
    }

    // Mark execution as success or failure
    if (deliveryStatus === 'SUCCESS') {
      await executionLogger
        .success({
          response: {
            statusCode: resp.status,
            body: responseBody,
          },
        })
        .catch(() => {});
    } else {
      const error = new Error(errorMessage || `HTTP ${resp.status}`);
      error.code = resp.status === 429 ? 'RATE_LIMIT' : resp.status >= 500 ? 'SERVER_ERROR' : 'CLIENT_ERROR';
      error.statusCode = resp.status;
      await executionLogger
        .fail(error, {
          payload,
          statusCode: resp.status,
          response: { statusCode: resp.status, body: responseBody },
          createDLQ: !protectedReminder,
        })
        .catch(() => {});
    }

    return {
      status: deliveryStatus,
      responseStatus: resp.status,
      errorMessage,
      attemptCount,
      logId: deliveryLogId,
    };
  } catch (err) {
    if (acceptedStatus !== null) {
      log('error', `${prefix}Post-accept processing failed; preserving accepted delivery outcome`, {
        scheduledId: scheduled.id, integrationId: integration.id, traceId, responseStatus: acceptedStatus, error: err.message,
      });
      const logId = await data.recordLog(orgId, { ...baseLog, status: 'SUCCESS', responseStatus: acceptedStatus, requestPayload: outgoing }).catch(() => null);
      await executionLogger.success({ response: { statusCode: acceptedStatus } }).catch(() => {});
      return { status: 'SUCCESS', responseStatus: acceptedStatus, errorMessage: null, attemptCount, logId };
    }
    const timeoutMs = integration.timeoutMs ?? config.worker?.timeoutMs ?? 10000;
    const responseTimeMs = Date.now() - start;
    const errorMessage = protectedReminder && dispatchAuthorized
      ? 'Provider acceptance unknown after dispatch; reconcile before resending'
      : err.name === 'AbortError' ? `Request timeout after ${timeoutMs}ms` : err.message;

    // Log HTTP request failure
    await executionLogger
      .addStep('http_request', {
        status: 'failed',
        durationMs: responseTimeMs,
        error: { message: err.message, stack: err.stack, code: err.code },
      })
      .catch(() => {});

    // Record failure (logged FAILED; terminal only when it will not be retried)
    const maxRetries = retryCountOrDefault(integration);
    const willRetry = (!protectedReminder || !dispatchAuthorized) && err.code !== 'SIGNING_FAILED' && attemptCount < maxRetries;
    await recordAttempt({
      ...baseLog,
      status: 'FAILED',
      responseStatus: 500,
      responseTimeMs,
      requestPayload: outgoing,
      errorMessage,
      requestHeaders: null,
    }, willRetry ? 'RETRYING' : 'FAILED');

    if (willRetry) {
      const delaySeconds = computeRetryDelaySeconds(attemptCount, integration);

      // Update status to retrying (don't create DLQ yet)
      await executionLogger.updateStatus('retrying').catch(() => {});

      return {
        status: 'RETRYING',
        responseStatus: 500,
        errorMessage,
        nextAttemptAt: new Date(Date.now() + delaySeconds * 1000).toISOString(),
        attemptCount,
      };
    }

    // Mark execution as failed with DLQ entry
    const error = new Error(err.message);
    error.code = err.code || (err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR');
    error.stack = err.stack;
    error.statusCode = 500;
    await executionLogger
      .fail(error, {
        payload,
          statusCode: 500,
          createDLQ: !protectedReminder,
          // Without automatic retries (one attempt), a dead letter must not resend what may have arrived.
          ...(maxRetries <= 1 && requestDispatched && classifySendError(err) === 'outcome_unknown' ? { outcomeUnknown: true } : {}),
      })
      .catch(() => {});

    return {
      status: 'FAILED',
      responseStatus: 500,
      errorMessage,
      attemptCount,
      logId: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function deliverScheduledIntegration(scheduled, integration, pollCount = 0, correlationId = null) {
  return withProcessingHeartbeat(scheduled.id, () => deliverScheduledIntegrationCore(scheduled, integration, pollCount, correlationId), { leaseToken: scheduled.processingLeaseToken });
}

async function withProcessingHeartbeat(id, operation, { heartbeat = (scheduledId, leaseToken) => data.refreshScheduledProcessingHeartbeat(scheduledId, leaseToken), leaseToken, intervalMs = 30000 } = {}) {
  const timer = setInterval(() => {
    heartbeat(id, leaseToken).catch((error) => {
      log('warn', 'Scheduled integration heartbeat failed', { scheduledId: id, error: error.message });
    });
  }, intervalMs);
  try {
    return await operation();
  } finally {
    clearInterval(timer);
  }
}

module.exports = {
  startSchedulerWorker,
  mapWithConcurrencyInOrder,
  scheduledIdempotencyKey,
  getReminderExpirationDetails,
  deliverScheduledIntegration,
  deliverScheduledAction,
  withProcessingHeartbeat,
};
