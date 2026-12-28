/**
 * Event Handler - Shared processing logic for all event source adapters
 *
 * Used by DeliveryWorkerManager to create per-org event handlers.
 * Every adapter (MySQL, Kafka, HTTP Push) calls the same pipeline:
 *   receive → validate → dedup → audit → processEvent → ack/nack
 */

const config = require('../config');
const data = require('../data');
const mongodb = require('../mongodb');
const { log } = require('../logger');
const { evaluateRuleConditions } = require('../services/condition-predicates');
const { resolveConditionRuleReleaseDate } = require('../services/condition-config');
const { evaluateRuleScript } = require('../services/follow-up-rule-scripts');
const { generateEventKey } = require('../utils/event-utils');
const { redactBase64 } = require('../utils/payload-sanitizer');
const { isEventProcessed, markEventProcessed } = require('./event-deduplication');
const { processEvent } = require('./event-processor');
const { normalizeEventSubject } = require('./event-normalizer');
const { getAppointmentId, getReminderRevision, parseAppointmentStart, RESCHEDULED } = require('../services/appointment-reminders');

function summarizeIntegrationSkipReasons(deliveryResults = []) {
  const uniqueReasons = Array.from(
    new Set(
      deliveryResults
        .filter((result) => result?.status === 'SKIPPED')
        .map((result) => (typeof result.skipReason === 'string' ? result.skipReason.trim() : ''))
        .filter(Boolean)
    )
  );

  if (!uniqueReasons.length) {
    return 'All integrations skipped (transformation returned null)';
  }

  if (uniqueReasons.length === 1) {
    return `All integrations skipped: ${uniqueReasons[0]}`;
  }

  return `All integrations skipped: ${uniqueReasons.join(' | ')}`;
}

function summarizeNoWebhookOutcome(cancelledCount, processingSkippedCount = 0) {
  if (cancelledCount > 0) {
    const reminderLabel = cancelledCount === 1 ? 'scheduled reminder' : 'scheduled reminders';
    return `Cancelled ${cancelledCount} ${reminderLabel}${processingSkippedCount ? `; skipped ${processingSkippedCount} already-processing scheduled integration(s)` : ''}; no direct outbound integrations matched this event`;
  }

  return processingSkippedCount > 0
    ? `No active integrations matched this event; skipped ${processingSkippedCount} already-processing scheduled integration(s)`
    : 'No active integrations matched this event';
}

// Failures of one event with the database reachable, before it is recorded as failed and passed over.
const MAX_SOURCE_ATTEMPTS = 5;
// Partly handled events remembered for sources that deliver again by themselves (HL7, HTTP push).
const MAX_REMEMBERED_FAILURES = 1000;

/** Did an earlier attempt at this event leave work behind that is delivered or retried on its own? */
async function hasDurableWork(event, orgId, since) {
  const db = await mongodb.getDbSafe();
  const ids = [event.eventId, event.id].filter((id) => id !== undefined && id !== null);
  const created = { createdAt: { $gte: since } };
  const found = await Promise.all([
    db.collection('execution_logs').findOne({ orgId, eventId: { $in: ids }, ...created }, { projection: { _id: 1 } }),
    db.collection('scheduled_integrations').findOne({ orgId, originalEventId: event.id, ...created }, { projection: { _id: 1 } }),
    db.collection('held_outbound_deliveries').findOne({ orgId, originalEventId: event.id, ...created }, { projection: { _id: 1 } }),
  ]);
  return found.some(Boolean);
}

/** What an integration has to show for this event since `since`, as a delivery result; null when nothing. */
async function findIntegrationWork(event, orgId, since, integrationId) {
  const db = await mongodb.getDbSafe();
  const ids = [event.eventId, event.id].filter((id) => id !== undefined && id !== null);
  const scope = { orgId, integrationConfigId: { $in: [mongodb.toObjectId(integrationId), integrationId].filter(Boolean) }, createdAt: { $gte: since } };
  const row = await db.collection('execution_logs').findOne({ ...scope, eventId: { $in: ids } }, { projection: { _id: 1, status: 1 } });
  if (row) {
    const status = String(row.status || '').toUpperCase();
    // An unfinished log is picked up by the in-flight recovery, a RETRYING one by the retry worker.
    return { integrationId, status: ['SUCCESS', 'SKIPPED', 'FAILED', 'ABANDONED'].includes(status) ? status : 'RETRYING', logId: String(row._id) };
  }
  for (const [name, status] of [['scheduled_integrations', 'SCHEDULED'], ['held_outbound_deliveries', 'HELD']]) {
    // eslint-disable-next-line no-await-in-loop
    if (await db.collection(name).findOne({ ...scope, originalEventId: event.id }, { projection: { _id: 1 } })) return { integrationId, status, logId: null };
  }
  return null;
}

/** An integration that failed unexpectedly but left work behind is settled: running it again would send twice. */
async function settleUnfinished(event, orgId, failure) {
  const left = [];
  for (const item of failure.unfinished) {
    // eslint-disable-next-line no-await-in-loop
    const work = item.repeatable ? null : await findIntegrationWork(event, orgId, failure.since, item.integrationId);
    if (work) failure.settled = [...failure.settled, work];
    else left.push(item);
  }
  failure.unfinished = left;
}

/** The event audit row operators see. Without the payload, which may be what cannot be stored. */
async function recordAbandonedEvent({ event, sourceType, orgId, eventId, eventKey, error, attempts }) {
  const now = new Date();
  const reason = `Gave up after ${attempts} attempt(s): ${error.message}`;
  const failure = {
    status: 'FAILED', skipCategory: 'WORKER_ERROR', skipReason: reason, errorMessage: error.message, errorStack: error.stack,
    processingCompletedAt: now,
  };
  const timeline = { ts: now, stage: 'FAILED', details: reason };
  // Inserts the row, or finds the one an earlier attempt wrote; the update then covers both.
  await data.recordEventAudit({
    eventId, source: sourceType, sourceId: event.id?.toString(), orgId, eventType: event.event_type, eventKey,
    receivedAt: now, receivedAtBucket: data.getBucketTimestamp(now), ...failure, timeline: [],
  });
  await data.updateEventAudit(eventId, { ...failure, timeline });
}

/**
 * Create a bound event handler for a specific source type.
 *
 * @param {string} sourceType - 'mysql' | 'kafka' | 'http_push'
 * @returns {Function} async (event, ctx) => void
 */
const saysWhatItWasBefore = (payload) =>
  Boolean(payload?.previousValues || Object.values(payload || {}).some((value) => value?.previousValues));

function createEventHandler(sourceType) {
  // Events whose last attempt failed: for sources that can hold their position (ctx.retryCurrent), and
  // for any source when some of the event's integrations are done and others are not (`partial`).
  const failing = new Map();

  return async function handleEvent(event, sourceCtx) {
    const startTime = Date.now();
    const orgId = data.resolveOrgIdFromEvent(event);
    const eventKey = generateEventKey(event.event_type, event.payload, orgId);
    const stableEventId = event.eventId || `${sourceType}-${eventKey}`;
    const payloadSize = JSON.stringify(event.payload).length;
    const maxPayloadSize = config.eventAudit?.maxPayloadSize || 100000;
    const storeSummaryPayload = config.eventAudit?.storeSummaryPayload !== false;
    const storeFullPayload = config.eventAudit?.storeFullPayload === true;
    const canStoreFullPayload = storeFullPayload && payloadSize <= maxPayloadSize;
    const failure = failing.get(stableEventId) || {
      attempts: 0, since: new Date(), unchecked: null, processed: false,
      partial: Array.isArray(event.settledIntegrations), settled: event.settledIntegrations || [], unfinished: [], superseded: new Set(),
    };
    const settled = (settle) => async (...args) => {
      await settle(...args);
      failing.delete(stableEventId);
    };
    const ctx = { ...sourceCtx, ack: settled(sourceCtx.ack), nack: settled(sourceCtx.nack) };

    try {
      if (event.unreadable) throw event.unreadable;

      // The last attempt failed while the database was away: first see what it left behind.
      if (failure.unchecked && !failure.processed && failure.partial) {
        await settleUnfinished(event, orgId, failure);
        failure.unchecked = null;
      }
      if (failure.unchecked && !failure.processed) {
        const repeatable = failure.unchecked.retryAppointmentSourceEvent; // reminder rows have a stable key
        if (!repeatable && await hasDurableWork(event, orgId, failure.since)) throw failure.unchecked;
        failure.unchecked = null;
      }

      // --- Guard: orgId required ---
      if (!orgId) {
        log('warn', 'Skipping event: orgId not found', { eventId: stableEventId, sourceType });

        if (config.eventAudit?.enabled) {
          await data.recordEventAudit({
            eventId: stableEventId,
            source: sourceType,
            sourceId: event.id?.toString(),
            orgId: null,
            eventType: event.event_type,
            eventKey,
            receivedAt: new Date(),
            receivedAtBucket: data.getBucketTimestamp(new Date()),
            status: 'SKIPPED',
            skipCategory: 'NO_ENTITY_CONTEXT',
            skipReason: 'Organization ID missing in event',
            payloadHash: data.hashPayload(event.payload),
            ...(storeSummaryPayload ? { payloadSummary: data.extractSafePayload(event.payload) } : {}),
            payloadSize,
            sourceMetadata: data.extractSourceMetadata(event, sourceType),
            timeline: [{ ts: new Date(), stage: 'RECEIVED', details: 'Event received but entity context missing' }],
          });
        }

        await ctx.ack();
        return;
      }

      // --- Guard: payload size ---
      if (payloadSize > maxPayloadSize) {
        log('warn', 'Skipping event: payload too large', { eventId: stableEventId, payloadSize, maxPayloadSize });

        if (config.eventAudit?.enabled) {
          await data.recordEventAudit({
            eventId: stableEventId,
            source: sourceType,
            sourceId: event.id?.toString(),
            orgId,
            eventType: event.event_type,
            eventKey,
            receivedAt: new Date(),
            receivedAtBucket: data.getBucketTimestamp(new Date()),
            status: 'SKIPPED',
            skipCategory: 'PAYLOAD_TOO_LARGE',
            skipReason: `Payload size ${payloadSize} exceeds max ${maxPayloadSize}`,
            payloadHash: data.hashPayload(event.payload),
            ...(storeSummaryPayload ? { payloadSummary: data.extractSafePayload(event.payload) } : {}),
            payloadSize,
            sourceMetadata: data.extractSourceMetadata(event, sourceType),
            timeline: [{ ts: new Date(), stage: 'RECEIVED', details: 'Event received but payload too large' }],
          });
        }

        await ctx.ack();
        return;
      }

      // --- Audit: RECEIVED ---
      if (config.eventAudit?.enabled) {
        await data.recordEventAudit({
          eventId: stableEventId,
          source: sourceType,
          sourceId: event.id?.toString(),
          orgId,
          eventType: event.event_type,
          eventKey,
          receivedAt: new Date(),
          receivedAtBucket: data.getBucketTimestamp(new Date()),
          status: 'RECEIVED',
          payloadHash: data.hashPayload(event.payload),
          ...(storeSummaryPayload ? { payloadSummary: data.extractSafePayload(event.payload) } : {}),
          ...(canStoreFullPayload ? { payload: redactBase64(event.payload) } : {}),
          payloadSize,
          sourceMetadata: data.extractSourceMetadata(event, sourceType),
          timeline: [{ ts: new Date(), stage: 'RECEIVED', details: 'Event received from source' }],
        });
      }

      // --- Audit: source checkpoint for gap detection ---
      if (config.eventAudit?.enabled && config.eventAudit?.enableGapDetection) {
        const sourceIdentifier = data.getSourceIdentifier(event, sourceType);
        const checkpointData = {
          source: sourceType,
          sourceIdentifier,
          orgId,
          lastProcessedAt: new Date(),
        };
        if (event.sourceConcurrency && event.sourceConcurrency > 1) {
          // Concurrent source batches acknowledge in source order later. Keep
          // receipt telemetry separate so it cannot move the real checkpoint
          // past an event that has not completed yet.
          checkpointData.lastReceivedId = event.id?.toString();
          checkpointData.lastReceivedAt = new Date();
          checkpointData.skipGapDetection = true;
        } else {
          checkpointData.lastProcessedId = event.id?.toString();
        }
        await data.updateSourceCheckpoint(checkpointData);
      }

      // --- Audit: PROCESSING ---
      if (config.eventAudit?.enabled) {
        await data.updateEventAudit(stableEventId, {
          status: 'PROCESSING',
          processingStartedAt: new Date(),
          timeline: { ts: new Date(), stage: 'PROCESSING', details: 'Started processing event' },
        });
      }

      // --- Dedup ---
      const inMemoryDuplicate = failure.processed || isEventProcessed(eventKey);
      const mongoDbDuplicate = await data.isEventAlreadyProcessed(eventKey, stableEventId)
        || Boolean(event.legacyEventId && await data.wasProcessedUnderLegacyId(orgId, event.legacyEventId, event.payload));

      if (inMemoryDuplicate || mongoDbDuplicate) {
        const duplicateType = mongoDbDuplicate ? 'database' : 'in-memory';
        log('info', 'Skipping duplicate event', { eventId: stableEventId, eventKey, orgId, duplicateType });

        if (config.eventAudit?.enabled) {
          await data.updateEventAudit(stableEventId, {
            status: 'DUPLICATE_SKIPPED',
            skipCategory: 'DUPLICATE',
            skipReason: `Duplicate detected (${duplicateType})`,
            duplicateType,
            processingCompletedAt: new Date(),
            processingTimeMs: Date.now() - startTime,
            timeline: { ts: new Date(), stage: 'DUPLICATE_SKIPPED', details: `Accepted event skipped as duplicate (${duplicateType})` },
          });
        }

        await data.markEventComplete(event.id, 'DUPLICATE_SKIPPED', `Duplicate detected (${duplicateType})`);
        await ctx.ack();
        return;
      }

      // --- Lifecycle invalidation ---
      // Runs unconditionally before the integration check so scheduled-integration
      // cleanup happens even when no outbound delivery config exists for this event type.
      // Not again for an event that is partly handled: it could cancel or release what the first attempt created.
      const invalidationProfiles = failure.partial ? [] : await data.listInvalidationProfiles(orgId, event.event_type);
      let cancelledCount = 0;
      let processingSkippedCount = 0;
      const supersededReminderIds = failure.superseded;

      for (const profile of invalidationProfiles) {
        try {
          if (profile.lifecycleRule?.ruleMode === 'SCRIPT') {
            // eslint-disable-next-line no-await-in-loop
            const scriptMatched = await evaluateRuleScript(profile.lifecycleRule.script, {
              payload: event.payload || {},
              eventType: event.event_type,
              context: {
                integrationId: profile.integrationId,
                action: profile.lifecycleRule.action,
              },
            });

            if (!scriptMatched) {
              continue;
            }
          }

          const subjectFor = (subjectVariant) => normalizeEventSubject(event.event_type, event.payload, {
            subjectType: profile.subjectType,
            subjectExtraction: profile.subjectExtraction,
            subjectVariant,
          });
          // For update-style follow-up events like reschedules, invalidation must
          // target the previously scheduled subject, not the newly updated one.
          // eslint-disable-next-line no-await-in-loop
          const subjects = [await subjectFor('previous')];
          // A cancellation that also says what the appointment was before cancels both.
          if (profile.lifecycleRule?.action === 'CANCEL_PENDING' && saysWhatItWasBefore(event.payload)) {
            // eslint-disable-next-line no-await-in-loop
            const current = await subjectFor('current');
            if (JSON.stringify(current?.data) !== JSON.stringify(subjects[0]?.data)) subjects.push(current);
          }

          for (const subject of subjects) {
            if (!subject?.data) {
              continue;
            }

            if (profile.appointmentReminder) {
              const reminder = profile.appointmentReminder;
              const appointmentId = reminder.problems.length ? null : getAppointmentId(subject, reminder.appointmentIdKey);
              if (!appointmentId) throw new Error('Cannot invalidate appointment reminder without valid settings and appointment ID');
              const replacement = event.event_type === RESCHEDULED
                // eslint-disable-next-line no-await-in-loop
                ? await subjectFor('current') : null;
              const start = replacement ? parseAppointmentStart(event.payload, reminder) : NaN;
              // eslint-disable-next-line no-await-in-loop
              const result = await data.invalidateAppointmentReminder(orgId, {
                integrationId: profile.integrationId, integrationName: profile.integrationName,
                appointmentId, revision: getReminderRevision(event), eventType: event.event_type,
                action: profile.lifecycleRule.action,
                replacementId: getAppointmentId(replacement, reminder.appointmentIdKey),
                replacementAt: Number.isFinite(start) ? start : null,
              });
              if (result === 'STALE') supersededReminderIds.add(profile.integrationId);
              if (result === true) cancelledCount++;
              continue;
            }

            // eslint-disable-next-line no-await-in-loop
            const lifecycleResult = {};
            cancelledCount += await data.cancelScheduledIntegrationsByMatch(orgId, {
              eventType: event.event_type,
              integrationConfigId: profile.integrationId,
              subject,
              lifecycleRule: profile.lifecycleRule,
              subjectExtraction: profile.subjectExtraction,
              schedulingConfig: profile.schedulingConfig,
              eventPayload: event.payload,
              lifecycleResult,
            });
            processingSkippedCount += lifecycleResult.processingSkippedCount || 0;
          }
        } catch (error) {
          if (profile.appointmentReminder) {
            error.retryAppointmentSourceEvent = true;
            throw error;
          }
          log('warn', 'Lifecycle invalidation profile failed', {
            eventType: event.event_type,
            orgId,
            integrationId: profile.integrationId,
            error: error.message,
          });
        }
      }

      if (invalidationProfiles.length > 0) {
        log('info', 'Lifecycle invalidation: auto-cancelled scheduled integrations', {
          eventType: event.event_type,
          cancelledCount,
          processingSkippedCount,
          orgId,
          profileCount: invalidationProfiles.length,
        });
      }

      // --- Condition-based hold/release/discard ---
      const conditionProfiles = failure.partial ? [] : await data.listConditionProfiles(orgId, event.event_type);
      const conditionStats = {
        releasedCount: 0,
        scheduledCount: 0,
        discardedCount: 0,
        failedCount: 0,
        profileCount: conditionProfiles.length,
      };

      for (const profile of conditionProfiles) {
        if (
          profile.conditionRule?.ruleMode === 'SCRIPT'
            ? !(await evaluateRuleScript(profile.conditionRule.script, {
                payload: event.payload || {},
                eventType: event.event_type,
                context: {
                  integrationId: profile.integrationId,
                  action: profile.conditionRule.action,
                },
              }))
            : !evaluateRuleConditions(profile.conditionRule?.conditions, event.payload || {})
        ) {
          continue;
        }

        try {
          // eslint-disable-next-line no-await-in-loop
          const subject = await normalizeEventSubject(event.event_type, event.payload, {
            subjectType: profile.subjectType,
            subjectExtraction: profile.subjectExtraction,
          });

          if (!subject?.data) {
            continue;
          }

          if (profile.action === 'RELEASE_HELD') {
            const releaseResolution = resolveConditionRuleReleaseDate(profile.conditionRule, event.payload || {});
            if (!releaseResolution.valid) {
              conditionStats.failedCount += 1;
              log('warn', 'Condition release timing resolution failed', {
                eventType: event.event_type,
                orgId,
                integrationId: profile.integrationId,
                error: releaseResolution.error,
              });
              continue;
            }

            // eslint-disable-next-line no-await-in-loop
            const result = releaseResolution.releaseAt
              ? await data.scheduleHeldDeliveriesByMatch(orgId, {
                eventType: event.event_type,
                integrationConfigId: profile.integrationId,
                integration: profile.integration,
                subject,
                conditionRule: profile.conditionRule,
                conditionConfig: profile.integration?.conditionConfig,
                subjectExtraction: profile.subjectExtraction,
                releaseScheduledFor: releaseResolution.releaseAt,
              })
              : await data.releaseHeldDeliveriesByMatch(orgId, {
                eventType: event.event_type,
                integrationConfigId: profile.integrationId,
                integration: profile.integration,
                subject,
                conditionRule: profile.conditionRule,
                conditionConfig: profile.integration?.conditionConfig,
                subjectExtraction: profile.subjectExtraction,
              });

            if (releaseResolution.releaseAt) {
              conditionStats.scheduledCount += result.scheduledCount;
            } else {
              conditionStats.releasedCount += result.releasedCount;
            }
            conditionStats.failedCount += result.failedCount;
          } else if (profile.action === 'DISCARD_HELD') {
            // eslint-disable-next-line no-await-in-loop
            conditionStats.discardedCount += await data.discardHeldDeliveriesByMatch(orgId, {
              eventType: event.event_type,
              integrationConfigId: profile.integrationId,
              subject,
              conditionRule: profile.conditionRule,
              conditionConfig: profile.integration?.conditionConfig,
              subjectExtraction: profile.subjectExtraction,
            });
          }
        } catch (error) {
          conditionStats.failedCount += 1;
          log('warn', 'Condition profile failed', {
            eventType: event.event_type,
            orgId,
            integrationId: profile.integrationId,
            error: error.message,
          });
        }
      }

      // --- Integration matching check ---
      const integrations = await data.listIntegrationsForProcessing(orgId, event.event_type);

      if (!integrations.length) {
        const conditionHandled =
          conditionStats.releasedCount > 0 ||
          conditionStats.scheduledCount > 0 ||
          conditionStats.discardedCount > 0 ||
          conditionStats.failedCount > 0;

        if (conditionHandled) {
          const finalStatus =
            conditionStats.releasedCount > 0 || conditionStats.scheduledCount > 0
              ? 'DELIVERED'
              : conditionStats.failedCount > 0 && conditionStats.discardedCount === 0
                ? 'FAILED'
                : 'SKIPPED';

          if (config.eventAudit?.enabled) {
            await data.updateEventAudit(stableEventId, {
              status: finalStatus,
              deliveryStatus: {
                integrationsMatched: 0,
                deliveredCount: conditionStats.releasedCount + conditionStats.scheduledCount,
                failedCount: conditionStats.failedCount,
                deliveryLogIds: [],
              },
              processingCompletedAt: new Date(),
              processingTimeMs: Date.now() - startTime,
              skipReason:
                finalStatus === 'SKIPPED'
                  ? `Condition rules discarded ${conditionStats.discardedCount} held delivery(s)`
                  : `Condition rules handled held deliveries (released=${conditionStats.releasedCount}, scheduled=${conditionStats.scheduledCount}, discarded=${conditionStats.discardedCount})`,
              timeline: {
                ts: new Date(),
                stage: finalStatus,
                details: `Condition rules handled held deliveries (released=${conditionStats.releasedCount}, scheduled=${conditionStats.scheduledCount}, discarded=${conditionStats.discardedCount}, failed=${conditionStats.failedCount})`,
              },
            });
          }

          await data.markEventComplete(
            event.id,
            finalStatus,
            `Condition rules handled held deliveries (released=${conditionStats.releasedCount}, scheduled=${conditionStats.scheduledCount}, discarded=${conditionStats.discardedCount}, failed=${conditionStats.failedCount})`
          );
          markEventProcessed(eventKey);
          await data.saveProcessedEvent(eventKey, event.id, event.event_type, orgId, stableEventId);
          await ctx.ack();
          return;
        }

        log('info', 'No matching integrations', { eventId: stableEventId, eventType: event.event_type, orgId });

        const noWebhookReason = summarizeNoWebhookOutcome(cancelledCount, processingSkippedCount);

        if (config.eventAudit?.enabled) {
          await data.updateEventAudit(stableEventId, {
            status: 'SKIPPED',
            skipCategory: 'NO_WEBHOOK',
            skipReason: noWebhookReason,
            deliveryStatus: { integrationsMatched: 0, deliveredCount: 0, failedCount: 0, deliveryLogIds: [] },
            processingCompletedAt: new Date(),
            processingTimeMs: Date.now() - startTime,
            timeline: {
              ts: new Date(),
              stage: 'SKIPPED',
              details:
                cancelledCount > 0
                  ? `${noWebhookReason}.`
                  : 'No integrations matched',
            },
          });
        }

        await data.markEventComplete(event.id, 'SKIPPED', noWebhookReason);
        markEventProcessed(eventKey);
        await data.saveProcessedEvent(eventKey, event.id, event.event_type, orgId, stableEventId);
        await ctx.ack();
        return;
      }

      // --- Process and deliver ---
      const processResult = await processEvent(event, 0, supersededReminderIds, ...(failure.partial ? [failure.settled] : []));
      failure.processed = true;
      const deliveryResults = processResult?.deliveryResults || [];
      const scheduledCount = processResult?.scheduledCount || 0;
      const heldCount = processResult?.heldCount || 0;
      const deliveryLogIds = deliveryResults.flatMap((r) => {
        if (r.logIds && Array.isArray(r.logIds)) return r.logIds;
        return r.logId ? [r.logId] : [];
      });
      const deliveredCount = deliveryResults.filter((r) => r.status === 'SUCCESS').length;
      const failedCount = deliveryResults.filter((r) => ['FAILED', 'ABANDONED', 'RETRYING'].includes(r.status)).length;
      const skippedCount = deliveryResults.filter((r) => r.status === 'SKIPPED').length;
      const hasSuccess = deliveredCount > 0 || scheduledCount > 0 || heldCount > 0;
      const hasFailure = failedCount > 0;

      const finalStatus = hasSuccess ? 'DELIVERED' : hasFailure ? 'FAILED' : skippedCount > 0 ? 'SKIPPED' : 'FAILED';

      markEventProcessed(eventKey);
      await data.saveProcessedEvent(eventKey, event.id, event.event_type, orgId, stableEventId);

      if (config.eventAudit?.enabled) {
        await data.updateEventAudit(stableEventId, {
          status: finalStatus,
          deliveryStatus: { integrationsMatched: integrations.length, deliveredCount, failedCount, deliveryLogIds },
          processingCompletedAt: new Date(),
          processingTimeMs: Date.now() - startTime,
          skipReason:
            hasSuccess && failedCount > 0
              ? `Partial success: ${deliveredCount} ok, ${scheduledCount} scheduled, ${failedCount} failed`
              : finalStatus === 'SKIPPED'
                ? summarizeIntegrationSkipReasons(deliveryResults)
                : null,
          skipCategory: hasSuccess ? null : finalStatus === 'SKIPPED' ? 'INTEGRATION_SKIPPED' : 'WORKER_ERROR',
          timeline: {
            ts: new Date(),
            stage: finalStatus,
            details: `Processed ${integrations.length} integrations: ${deliveredCount} ok, ${scheduledCount} scheduled, ${failedCount} failed, ${skippedCount} skipped`,
          },
        });
      }

      await ctx.ack();
    } catch (error) {
      log('error', 'Event processing failed', { eventId: stableEventId, error: error.message, stack: error.stack });

      let databaseAway = false;
      if (error.partial) {
        Object.assign(failure, { partial: true, settled: error.partial.settled, unfinished: error.partial.unfinished });
        failing.set(stableEventId, failure);
        if (failing.size > MAX_REMEMBERED_FAILURES) failing.delete(failing.keys().next().value);
        try {
          await settleUnfinished(event, orgId, failure);
        } catch (_databaseAway) {
          databaseAway = true;
          failure.unchecked = error;
        }
        // Every integration has something to show after all: finish the event with those results.
        if (!databaseAway && failure.unfinished.length === 0) return handleEvent(event, sourceCtx);
      }

      if (ctx.retryCurrent) {
        failing.set(stableEventId, failure);
        if (!failure.processed) {
          if (databaseAway) return ctx.retryCurrent(error);
          let durable;
          try {
            // Partly handled: what is done is known, and the rest has nothing that retries on its own.
            durable = !failure.partial && !event.unreadable && await hasDurableWork(event, orgId, failure.since);
          } catch (_databaseAway) {
            // Nothing can be known or recorded now: hold, without using up an attempt.
            failure.unchecked = error;
            return ctx.retryCurrent(error);
          }
          if (!durable || error.retryAppointmentSourceEvent) {
            failure.attempts += 1;
            if (!event.unreadable && failure.attempts < MAX_SOURCE_ATTEMPTS) return ctx.retryCurrent(error);
            try {
              await recordAbandonedEvent({ event, sourceType, orgId, eventId: stableEventId, eventKey, error, attempts: failure.attempts });
            } catch (recordError) {
              log('error', 'Could not record a failed event; holding its source', { eventId: stableEventId, error: recordError.message });
              return ctx.retryCurrent(error);
            }
            log('error', 'Event recorded as failed; its source moves on', { eventId: stableEventId, attempts: failure.attempts });
            return ctx.nack(60000);
          }
        }
      }

      if (config.eventAudit?.enabled) {
        try {
          await data.updateEventAudit(stableEventId, {
            status: 'FAILED',
            skipCategory: 'WORKER_ERROR',
            skipReason: `Worker error: ${error.message}`,
            errorMessage: error.message,
            errorStack: error.stack,
            processingCompletedAt: new Date(),
            processingTimeMs: Date.now() - startTime,
            timeline: { ts: new Date(), stage: 'FAILED', details: `Worker error: ${error.message}` },
          });
        } catch (auditErr) {
          log('error', 'Failed to update event audit on error', { eventId: stableEventId, error: auditErr.message });
        }
      }

      // The source delivers this event again: it, or the memory of this handler, says what not to repeat.
      if (failure.partial && !ctx.retryCurrent) return sourceCtx.nack(60000, undefined, failure.settled);
      await ctx.nack(60000);
    }
  };
}

module.exports = { createEventHandler };
