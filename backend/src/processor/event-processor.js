const data = require('../data');
const config = require('../config');
const { log } = require('../logger');
const transformer = require('../services/transformer');
const { executeSchedulingScript } = require('../services/scheduler');
const { normalizeEventSubject } = require('./event-normalizer');
const { generateCorrelationId } = require('../utils/event-utils');
const { deliverToIntegration } = require('./delivery-engine');
const { normalizeDeliveryMode } = require('../services/condition-config');
const {
  getReminderSettings, getAppointmentId, getReminderRevision, parseAppointmentStart, HOUR_MS,
} = require('../services/appointment-reminders');
const { applyTransform } = transformer;
const getTransformationSkipReason = transformer.getTransformationSkipReason || (() => null);
const isTransformationSkipped = transformer.isTransformationSkipped || (() => false);

/**
 * Give an event to every integration it matches. An unexpected error of one integration does not stop the
 * others: it is thrown at the end, with `error.partial`:
 *   settled     the results of the integrations that are done; pass them as `settledResults` to try again
 *   unfinished  [{ integrationId, repeatable }] the ones with nothing to show yet (repeatable: safe to run
 *               again even when a log of it exists)
 */
async function processEvent(evt, pollCount = 0, supersededReminderIds = new Set(), settledResults = []) {
  // Generate correlation ID for distributed tracing
  const correlationId = generateCorrelationId();
  const deliveryResults = [...settledResults];
  const settledIds = new Set(settledResults.map((result) => String(result.integrationId)));
  const unfinished = [];
  const orgId = data.resolveOrgIdFromEvent(evt);

  try {
    await require('../stages/waiters').claimEvent(evt, orgId);
    // Note: Duplicate check is now handled by the event source adapter handler
    // This function focuses only on integration matching and delivery

    const integrations = await data.listIntegrationsForProcessing(orgId, evt.event_type);
    log('info', `Processing event`, {
      correlationId,
      eventId: evt.eventId || evt.id,
      eventType: evt.event_type,
      orgId,
      integrationCount: integrations.length,
      integrationIds: integrations.map((w) => w.id),
    });

    if (!integrations.length) {
      // No integrations to process - adapter handler will mark as processed
      await data.markEventComplete(evt.id, 'SKIPPED', 'No matching integration');
      return;
    }

    // Split integrations into immediate and scheduled
    const immediateIntegrations = [];
    const scheduledIntegrations = [];
    const heldIntegrations = [];

    for (const integration of integrations) {
      if (settledIds.has(String(integration.id))) continue;
      const deliveryMode = normalizeDeliveryMode(integration.deliveryMode);
      if (integration.holdPaused) {
        heldIntegrations.push(integration);
      } else if (deliveryMode === 'WAIT_FOR_CONDITION') {
        heldIntegrations.push(integration);
      } else if (deliveryMode === 'IMMEDIATE' || !deliveryMode) {
        immediateIntegrations.push(integration);
      } else {
        scheduledIntegrations.push(integration);
      }
    }

    const settledWith = (...statuses) => settledResults.filter((result) => statuses.includes(result.status)).length;
    let successCount = settledWith('SUCCESS');
    let failureCount = settledWith('FAILED', 'ABANDONED', 'RETRYING');
    let scheduledCount = settledWith('SCHEDULED');
    let heldCount = settledWith('HELD');

    // Handle scheduled integrations (DELAYED or RECURRING)
    for (const integration of scheduledIntegrations) {
      const reminderSettings = getReminderSettings(integration);
      const reminderHours = reminderSettings?.hoursBefore;
      if (reminderHours && supersededReminderIds.has(integration.id)) {
        deliveryResults.push({ integrationId: integration.id, status: 'SKIPPED',
          skipReason: 'A newer appointment event already superseded this reminder' });
        continue;
      }
      let storing = false; // from here on an error may mean the message is stored nowhere
      try {
        log('info', `[POLL #${pollCount}] Creating scheduled integration`, {
          correlationId,
          integrationId: integration.id,
          integrationName: integration.name,
          deliveryMode: integration.deliveryMode,
        });

        // Apply transformation to get the payload ready for delivery
        // eslint-disable-next-line no-await-in-loop
        let transformed = await applyTransform(integration, evt.payload, {
          eventType: evt.event_type,
          orgId,
          port: config.port,
        });

        let reminderAt;
        let reminderSubject;
        if (reminderHours && transformed !== null && !isTransformationSkipped(transformed)) {
          reminderAt = reminderSettings.problems.length ? NaN : parseAppointmentStart(evt.payload, reminderSettings);
          reminderSubject = await normalizeEventSubject(evt.event_type, evt.payload, {
            subjectType: integration.resourceType, subjectExtraction: integration.subjectExtraction,
          });
          if (reminderSettings.problems.length) {
            transformed = transformer.createTransformationSkip(
              `Appointment reminder settings are incomplete: ${reminderSettings.problems.join('; ')}`);
          } else if (!getAppointmentId(reminderSubject, reminderSettings.appointmentIdKey) || !Number.isFinite(reminderAt) ||
                     reminderAt > Date.now() + 365 * 24 * HOUR_MS) {
            transformed = transformer.createTransformationSkip('Missing or invalid appointment ID/date/time for reminder');
          }
        }

        if (transformed === null || isTransformationSkipped(transformed)) {
          const skipReason = getTransformationSkipReason(transformed) || 'transformation returned null';
          log('info', `[POLL #${pollCount}] Skipping scheduled integration: ${skipReason}`, {
            correlationId,
            integrationId: integration.id,
            integrationName: integration.name,
            deliveryMode: integration.deliveryMode,
          });

          // eslint-disable-next-line no-await-in-loop
          const logId = await data.recordLog(orgId, {
            integrationConfigId: integration.id,
            integrationName: integration.name,
            eventId: evt.id || null,
            eventType: evt.event_type,
            status: 'SKIPPED',
            errorCategory: 'TRANSFORMATION_RETURNED_NULL',
            // Nothing was sent, so there is no HTTP status (issue #19).
            gatewayOutcome: 'skipped',
            partnerOutcome: 'not_applicable',
            responseTimeMs: 0,
            attemptCount: 1,
            originalPayload: evt.payload,
            requestPayload: null,
            errorMessage: `Skipped scheduling: ${skipReason}`,
            targetUrl: integration.targetUrl,
            httpMethod: integration.httpMethod || 'POST',
            correlationId,
            traceId: correlationId,
            requestHeaders: null,
          });

          deliveryResults.push({ integrationId: integration.id, status: 'SKIPPED', logId, skipReason });
          continue;
        }

        // Execute scheduling script
        // eslint-disable-next-line no-await-in-loop
        const organizationTimezone = typeof data.getOrganizationTimezone === 'function'
          ? await data.getOrganizationTimezone(orgId).catch(() => null)
          : null;
        const scheduleResult = await executeSchedulingScript(integration.schedulingConfig?.script, evt.payload, {
          eventType: evt.event_type,
          orgId,
          timezone: integration.schedulingConfig?.timezone || integration.timezone || organizationTimezone || '+05:30',
          __KEEP_integrationConfig__: integration,
        });

        // Normalize subject keys for scheduled-integration invalidation.
        // Stored on the row so cancellation/reschedule events can match without
        // needing an outbound integration config for those event types.
        const evtSubject = reminderSubject || await normalizeEventSubject(evt.event_type, evt.payload, {
          subjectType: integration.resourceType || null,
          subjectExtraction: integration.subjectExtraction,
        });
        const scheduledSubject = evtSubject
          ? {
              ...evtSubject,
              subjectType: integration.resourceType || evtSubject.subjectType,
            }
          : null;

        if (integration.deliveryMode === 'DELAYED') {
          // DELAYED: scheduleResult is a Unix timestamp
          const scheduledForMs = scheduleResult;
          const now = Date.now();
          const gracePeriodMs = 60000; // 1 minute grace period to account for processing time

          // Skip scheduling if the time is more than grace period in the past
          if (scheduledForMs < now - gracePeriodMs) {
            log('warn', `[POLL #${pollCount}] Skipping delayed integration: scheduled time is in the past`, {
              correlationId,
              integrationId: integration.id,
              integrationName: integration.name,
              scheduledFor: new Date(scheduledForMs).toISOString(),
              currentTime: new Date(now).toISOString(),
              pastByMs: now - scheduledForMs,
            });

            // Record a log entry showing this was skipped
            // eslint-disable-next-line no-await-in-loop
            const logId = await data.recordLog(orgId, {
              integrationConfigId: integration.id,
              integrationName: integration.name,
              eventId: evt.id || null,
              eventType: evt.event_type,
              status: 'SKIPPED',
              errorCategory: 'SCHEDULED_TIME_PASSED',
              // Nothing was sent, so there is no HTTP status (issue #19).
              gatewayOutcome: 'skipped',
              partnerOutcome: 'not_applicable',
              responseTimeMs: 0,
              attemptCount: 1,
              originalPayload: evt.payload,
              requestPayload: transformed,
              errorMessage: `Skipped scheduling: reminder time (${new Date(scheduledForMs).toISOString()}) is in the past by ${Math.floor((now - scheduledForMs) / 1000)}s`,
              targetUrl: integration.targetUrl,
              httpMethod: integration.httpMethod || 'POST',
              correlationId,
              traceId: correlationId,
              requestHeaders: null,
            });

            deliveryResults.push({
              integrationId: integration.id,
              status: 'SKIPPED',
              logId,
              skipReason: `reminder time (${new Date(scheduledForMs).toISOString()}) is in the past by ${Math.floor((now - scheduledForMs) / 1000)}s`,
            });
            continue;
          }

          storing = true;
          // eslint-disable-next-line no-await-in-loop
          const result = await data.createScheduledIntegration({
            integrationConfigId: integration.id,
            integrationName: integration.name,
            orgId,
            orgUnitRid: evt.orgUnitRid || orgId,
            originalEventId: evt.id,
            eventType: evt.event_type,
            scheduledFor: scheduleResult, // Unix timestamp in ms
            payload: transformed,
            originalPayload: evt.payload,
            targetUrl: integration.targetUrl,
            httpMethod: integration.httpMethod || 'POST',
            timezone: integration.schedulingConfig?.timezone || integration.timezone || organizationTimezone || '+05:30',
            subject: scheduledSubject,
            subjectExtraction: integration.subjectExtraction || null,
            lifecycleRules: integration.lifecycleRules || [],
            cancelOnEvents: integration.cancelOnEvents || [],
            ...(reminderHours ? { appointmentReminder: {
              reminderAppointmentId: getAppointmentId(scheduledSubject, reminderSettings.appointmentIdKey),
              reminderAppointmentAt: reminderAt,
              reminderRevision: getReminderRevision(evt),
              errorMessage: null,
            } } : {}),
          });

          if (reminderHours && !result) {
            deliveryResults.push({ integrationId: integration.id, status: 'SKIPPED',
              skipReason: 'Duplicate or superseded appointment reminder' });
            continue;
          }

          log('info', `[POLL #${pollCount}] Delayed integration scheduled`, {
            correlationId,
            integrationId: integration.id,
            scheduledFor: new Date(scheduleResult).toISOString(),
            schedulesInMs: scheduleResult - now,
          });

          scheduledCount++;
          deliveryResults.push({ integrationId: integration.id, status: 'SCHEDULED', logId: null });
        } else if (integration.deliveryMode === 'RECURRING') {
          // RECURRING: scheduleResult is a config object
          const firstOccurrenceMs = scheduleResult.firstOccurrence;
          const now = Date.now();
          const gracePeriodMs = 60000; // 1 minute grace period

          // Skip scheduling if the first occurrence is more than grace period in the past
          if (firstOccurrenceMs < now - gracePeriodMs) {
            log('warn', `[POLL #${pollCount}] Skipping recurring integration: first occurrence is in the past`, {
              correlationId,
              integrationId: integration.id,
              integrationName: integration.name,
              firstOccurrence: new Date(firstOccurrenceMs).toISOString(),
              currentTime: new Date(now).toISOString(),
              pastByMs: now - firstOccurrenceMs,
            });

            // Record a log entry showing this was skipped
            // eslint-disable-next-line no-await-in-loop
            const logId = await data.recordLog(orgId, {
              integrationConfigId: integration.id,
              integrationName: integration.name,
              eventId: evt.id || null,
              eventType: evt.event_type,
              status: 'SKIPPED',
              errorCategory: 'SCHEDULED_TIME_PASSED',
              // Nothing was sent, so there is no HTTP status (issue #19).
              gatewayOutcome: 'skipped',
              partnerOutcome: 'not_applicable',
              responseTimeMs: 0,
              attemptCount: 1,
              originalPayload: evt.payload,
              requestPayload: transformed,
              errorMessage: `Skipped scheduling: first occurrence (${new Date(firstOccurrenceMs).toISOString()}) is in the past by ${Math.floor((now - firstOccurrenceMs) / 1000)}s`,
              targetUrl: integration.targetUrl,
              httpMethod: integration.httpMethod || 'POST',
              correlationId,
              traceId: correlationId,
              requestHeaders: null,
            });

            deliveryResults.push({
              integrationId: integration.id,
              status: 'SKIPPED',
              logId,
              skipReason: `first occurrence (${new Date(firstOccurrenceMs).toISOString()}) is in the past by ${Math.floor((now - firstOccurrenceMs) / 1000)}s`,
            });
            continue;
          }

          storing = true;
          // eslint-disable-next-line no-await-in-loop
          await data.createScheduledIntegration({
            integrationConfigId: integration.id,
            integrationName: integration.name,
            orgId,
            originalEventId: evt.id,
            eventType: evt.event_type,
            scheduledFor: scheduleResult.firstOccurrence, // Unix timestamp in ms
            payload: transformed,
            originalPayload: evt.payload,
            targetUrl: integration.targetUrl,
            httpMethod: integration.httpMethod || 'POST',
            timezone: integration.schedulingConfig?.timezone || integration.timezone || organizationTimezone || '+05:30',
            recurringConfig: {
              firstOccurrence: scheduleResult.firstOccurrence,
              intervalMs: scheduleResult.intervalMs ?? scheduleResult.interval,
              endDate: scheduleResult.endDate ?? scheduleResult.until ?? null,
              maxOccurrences: scheduleResult.maxOccurrences ?? scheduleResult.count ?? null,
              occurrenceNumber: 1,
            },
            subject: scheduledSubject,
            subjectExtraction: integration.subjectExtraction || null,
            lifecycleRules: integration.lifecycleRules || [],
            cancelOnEvents: integration.cancelOnEvents || [],
          });

          log('info', `[POLL #${pollCount}] Recurring integration scheduled`, {
            correlationId,
            integrationId: integration.id,
            firstOccurrence: new Date(scheduleResult.firstOccurrence).toISOString(),
            interval: scheduleResult.interval,
            until: scheduleResult.until,
            count: scheduleResult.count,
          });

          scheduledCount++;
          deliveryResults.push({ integrationId: integration.id, status: 'SCHEDULED', logId: null });
        }
      } catch (err) {
        if (reminderHours) {
          unfinished.push({ integrationId: integration.id, repeatable: true, error: err });
          continue;
        }
        log('error', `[POLL #${pollCount}] Error creating scheduled integration`, {
          correlationId,
          integrationId: integration.id,
          error: err.message,
          stack: err.stack,
        });
        if (storing) {
          unfinished.push({ integrationId: integration.id, repeatable: false, error: err });
          continue;
        }
        failureCount++;
        let logId = null;
        if (err.message?.includes('Scheduling script execution failed')) {
          // Keep invalid script output visible in execution logs and trace views.
          // eslint-disable-next-line no-await-in-loop
          logId = await data.recordLog(orgId, {
            integrationConfigId: integration.id,
            integrationName: integration.name,
            eventId: evt.id || null,
            eventType: evt.event_type,
            status: 'FAILED',
            errorCategory: 'INVALID_SCHEDULED_TIME',
            gatewayOutcome: 'failed_before_send',
            partnerOutcome: 'not_applicable',
            responseTimeMs: 0,
            attemptCount: 1,
            originalPayload: evt.payload,
            requestPayload: null,
            errorMessage: err.message,
            targetUrl: integration.targetUrl,
            httpMethod: integration.httpMethod || 'POST',
            correlationId,
            traceId: correlationId,
            requestHeaders: null,
          }).catch((logError) => {
            log('error', 'Could not log an invalid schedule', { correlationId, integrationId: integration.id, error: logError.message });
            return null;
          });
        }
        deliveryResults.push({ integrationId: integration.id, status: 'FAILED', logId, failureReason: err.message });
      }
    }

    for (const integration of heldIntegrations) {
      let storing = false; // as above
      try {
        if (integration.holdPaused) {
          storing = true;
          const stored = await require('../stages/integration-hold').enqueue({ orgId, integration, event: evt });
          if (stored && stored.stored === false) {
            // The hold is full: say so plainly. The event is not stored, and nothing already held is dropped.
            const rejectedLogId = await data.recordLog(orgId, {
              integrationConfigId: integration.id, integrationName: integration.name, eventId: evt.id || null,
              eventType: evt.event_type, status: 'FAILED', gatewayOutcome: 'failed_before_send', partnerOutcome: 'not_applicable', responseTimeMs: 0, attemptCount: 1,
              originalPayload: evt.payload, requestPayload: null,
              errorMessage: `Not stored: this integration is holding its limit of ${stored.cap} events. Send or cancel the held events to make room.`,
              targetUrl: integration.targetUrl, httpMethod: integration.httpMethod || 'POST', correlationId, traceId: correlationId,
            });
            failureCount += 1;
            deliveryResults.push({ integrationId: integration.id, status: 'FAILED', logId: rejectedLogId, failureReason: 'HOLD_FULL' });
            continue;
          }
          const logId = await data.recordLog(orgId, {
            integrationConfigId: integration.id, integrationName: integration.name, eventId: evt.id || null,
            eventType: evt.event_type, status: 'HELD', gatewayOutcome: 'held', partnerOutcome: 'not_applicable', responseTimeMs: 0, attemptCount: 1,
            originalPayload: evt.payload, requestPayload: null, errorMessage: 'Queued while integration is held',
            targetUrl: integration.targetUrl, httpMethod: integration.httpMethod || 'POST', correlationId, traceId: correlationId,
          });
          heldCount += 1;
          deliveryResults.push({ integrationId: integration.id, status: 'HELD', logId });
          continue;
        }
        log('info', `[POLL #${pollCount}] Holding outbound delivery until condition`, {
          correlationId,
          integrationId: integration.id,
          integrationName: integration.name,
        });

        // eslint-disable-next-line no-await-in-loop
        const transformed = await applyTransform(integration, evt.payload, {
          eventType: evt.event_type,
          orgId,
          port: config.port,
        });

        if (transformed === null || isTransformationSkipped(transformed)) {
          const skipReason = getTransformationSkipReason(transformed) || 'transformation returned null';
          log('info', `[POLL #${pollCount}] Skipping held integration: ${skipReason}`, {
            correlationId,
            integrationId: integration.id,
            integrationName: integration.name,
          });
          // eslint-disable-next-line no-await-in-loop
          const logId = await data.recordLog(orgId, {
            integrationConfigId: integration.id,
            integrationName: integration.name,
            eventId: evt.id || null,
            eventType: evt.event_type,
            status: 'SKIPPED',
            errorCategory: 'TRANSFORMATION_RETURNED_NULL',
            // Nothing was sent, so there is no HTTP status (issue #19).
            gatewayOutcome: 'skipped',
            partnerOutcome: 'not_applicable',
            responseTimeMs: 0,
            attemptCount: 1,
            originalPayload: evt.payload,
            requestPayload: null,
            errorMessage: `Skipped hold: ${skipReason}`,
            targetUrl: integration.targetUrl,
            httpMethod: integration.httpMethod || 'POST',
            correlationId,
            traceId: correlationId,
            requestHeaders: null,
          });

          deliveryResults.push({ integrationId: integration.id, status: 'SKIPPED', logId, skipReason });
          continue;
        }

        // eslint-disable-next-line no-await-in-loop
        const evtSubject = await normalizeEventSubject(evt.event_type, evt.payload, {
          subjectType: integration.resourceType || null,
          subjectExtraction: integration.subjectExtraction,
        });
        const heldSubject = evtSubject
          ? {
              ...evtSubject,
              subjectType: integration.resourceType || evtSubject.subjectType,
            }
          : null;

        storing = true;
        // eslint-disable-next-line no-await-in-loop
        await data.createHeldOutboundDelivery({
          integrationConfigId: integration.id,
          integrationName: integration.name,
          orgId,
          originalEventId: evt.id,
          eventType: evt.event_type,
          payload: transformed,
          originalPayload: evt.payload,
          targetUrl: integration.targetUrl,
          httpMethod: integration.httpMethod || 'POST',
          subject: heldSubject,
          subjectExtraction: integration.subjectExtraction || null,
          lifecycleRules: integration.lifecycleRules || [],
          cancelOnEvents: integration.cancelOnEvents || [],
          conditionConfig: integration.conditionConfig || null,
        });

        // eslint-disable-next-line no-await-in-loop
        const logId = await data.recordLog(orgId, {
          integrationConfigId: integration.id,
          integrationName: integration.name,
          eventId: evt.id || null,
          eventType: evt.event_type,
          status: 'PENDING',
          gatewayOutcome: 'held',
          partnerOutcome: 'not_applicable',
          responseTimeMs: 0,
          attemptCount: 1,
          originalPayload: evt.payload,
          requestPayload: transformed,
          errorMessage: 'Held until condition rules release this payload',
          targetUrl: integration.targetUrl,
          httpMethod: integration.httpMethod || 'POST',
          correlationId,
          traceId: correlationId,
          requestHeaders: null,
        });

        heldCount++;
        deliveryResults.push({ integrationId: integration.id, status: 'HELD', logId });
      } catch (err) {
        log('error', `[POLL #${pollCount}] Error holding outbound delivery`, {
          correlationId,
          integrationId: integration.id,
          error: err.message,
          stack: err.stack,
        });
        if (storing) {
          unfinished.push({ integrationId: integration.id, repeatable: false, error: err });
          continue;
        }
        failureCount++;
        deliveryResults.push({ integrationId: integration.id, status: 'FAILED', logId: null });
      }
    }

    // Handle immediate integrations
    for (const integration of immediateIntegrations) {
      log('info', `[POLL #${pollCount}] Delivering to integration`, {
        correlationId,
        integrationId: integration.id,
        integrationName: integration.name,
        targetUrl: integration.targetUrl,
      });
      let result;
      try {
        // eslint-disable-next-line no-await-in-loop
        result = await deliverToIntegration(integration, evt, false, pollCount, null, correlationId, true);
      } catch (err) {
        log('error', `[POLL #${pollCount}] Unexpected error delivering to integration; going on with the others`, {
          correlationId, integrationId: integration.id, error: err.message, stack: err.stack,
        });
        unfinished.push({ integrationId: integration.id, repeatable: false, error: err });
        continue;
      }
      const status = typeof result === 'string' ? result : result.status;
      const logId = typeof result === 'string' ? null : result.logId;
      const logIds = typeof result === 'string' ? null : result.logIds;
      log('info', `[POLL #${pollCount}] Delivery result`, {
        correlationId,
        integrationId: integration.id,
        result: status,
      });
      deliveryResults.push({
        integrationId: integration.id,
        status,
        logId,
        logIds,
        skipReason: typeof result === 'string' ? null : result.skipReason || null,
      });
      if (status === 'SUCCESS') {
        successCount++;
      } else {
        failureCount++;
      }
    }

    if (unfinished.length > 0) {
      const [{ error }] = unfinished;
      throw Object.assign(new Error(error.message), {
        stack: error.stack,
        ...(unfinished.some((item) => item.repeatable) ? { retryAppointmentSourceEvent: true } : {}),
        partial: { settled: deliveryResults, unfinished: unfinished.map(({ integrationId, repeatable }) => ({ integrationId, repeatable })) },
      });
    }

    const finalStatus =
      failureCount === 0
        ? 'COMPLETED'
        : successCount > 0 || scheduledCount > 0 || heldCount > 0
          ? 'PARTIAL_SUCCESS'
          : 'FAILED';

    log('info', `[POLL #${pollCount}] Marking event complete`, {
      correlationId,
      eventId: evt.id,
      finalStatus,
      successCount,
      failureCount,
      scheduledCount,
      heldCount,
    });

    // Note: Event persistence (in-memory + MongoDB) is handled by the adapter handler
    // No need to mark as processed here - adapter already does it after processEvent() returns

    await data.markEventComplete(
      evt.id,
      finalStatus,
      `Processed ${integrations.length} integrations: ${successCount} immediate success, ${scheduledCount} scheduled, ${heldCount} held, ${failureCount} failures`
    );

    return {
      correlationId,
      deliveryResults,
      scheduledCount,
      heldCount,
      successCount,
      failureCount,
    };
  } catch (error) {
    log('error', `[POLL #${pollCount}] Error in processEvent`, {
      correlationId,
      error: error.message,
      stack: error.stack,
      eventId: evt.id,
    });
    throw error;
  }
}

module.exports = {
  processEvent,
};
