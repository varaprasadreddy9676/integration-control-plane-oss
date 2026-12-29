'use strict';
const { createHash } = require('crypto');
const { log, logError } = require('../logger');
const mongodb = require('../mongodb');
const {
  useMongo,
  normalizeOrgId,
  scheduledOrgQuery,
  fallbackDisabledError,
  mapScheduledIntegrationFromMongo,
} = require('./helpers');
const {
  findLifecycleRule,
  INVALIDATING_ACTIONS,
  normalizeLifecycleRules,
  normalizeSubjectExtraction,
} = require('../services/lifecycle-config');
const { matchSubjects, normalizeEventSubject } = require('../processor/event-normalizer');

/** A row as the scheduled screen and its export show it: how the last attempt ended, and its delivery log. */
function mapScheduledRowForDisplay(doc) {
  return {
    ...mapScheduledIntegrationFromMongo(doc),
    errorMessage: doc.errorMessage || null,
    deliveryLogId: doc.deliveryLogId ? String(doc.deliveryLogId) : null,
    deliveredAt: doc.deliveredAt || null,
    retryReason: doc.retryReason || null,
    retriedAt: doc.retriedAt || null,
  };
}

function applyRescheduleTombstone(scheduledFor, tombstone) {
  if (tombstone?.action === 'RESCHEDULE_PENDING' && tombstone.rescheduledFor) return new Date(tombstone.rescheduledFor);
  return new Date(scheduledFor);
}
const { applyCursorHint } = require('../utils/index-hints');
const { CONFIRMATION } = require('../services/appointment-reminders');
const { uuidv4 } = require('../utils/runtime');
const { scheduledActionIds } = require('../utils/action-ids');

/**
 * Create a scheduled integration
 * @param {Object} data - Scheduled integration data
 * @returns {Promise<Object>} Created scheduled integration
 */
async function createScheduledIntegration(data) {
  if (!useMongo()) {
    throw new Error('MongoDB required for scheduled integrations');
  }

  try {
    const db = await mongodb.getDbSafe();
    const now = new Date();
    const integrationConfigId = data.integrationConfigId || data.webhookConfigId;
    const integrationName = data.integrationName || data.webhookName;
    const orgId = normalizeOrgId(data.orgId || data.orgUnitRid || data.entityRid);
    if (!orgId) throw new Error('orgId is required for scheduled integration');
    const integrationConfigObjectId = mongodb.toObjectId(integrationConfigId) || integrationConfigId;

    let scheduledForDate = new Date(data.scheduledFor);
    let status = scheduledForDate <= now ? 'OVERDUE' : 'PENDING';
    let cancellationInfo = null;

    const tombstone = await findCancelTombstone({ orgId, integrationConfigObjectId, subject: data.subject, lifecycleRules: data.lifecycleRules });
    if (tombstone) {
      if (tombstone.action === 'RESCHEDULE_PENDING' && tombstone.rescheduledFor) {
        scheduledForDate = applyRescheduleTombstone(scheduledForDate, tombstone);
      } else {
        status = 'CANCELLED';
        cancellationInfo = {
          reason: 'cancel-before-create',
          cancelledAt: tombstone.cancelledAt,
          eventType: tombstone.eventType,
        };
      }
    }

    const scheduledIntegration = {
      integrationConfigId: integrationConfigObjectId,
      integrationName,
      webhookConfigId: integrationConfigObjectId,
      webhookName: integrationName,
      orgId,
      orgUnitRid: data.orgUnitRid || data.entityRid || orgId,
      originalEventId: data.originalEventId,
      eventType: data.eventType,
      scheduledFor: scheduledForDate, // Unix timestamp to Date
      status, // PENDING | SENT | FAILED | CANCELLED | OVERDUE
      payload: data.payload, // Pre-transformed payload ready to send
      originalPayload: data.originalPayload || data.payload, // CRITICAL: Store original payload for recurring integrations
      targetUrl: data.targetUrl,
      httpMethod: data.httpMethod,
      timezone: data.timezone || null,
      // Snapshot lifecycle data so already-scheduled rows remain matchable even if
      // the integration config changes later.
      subject: data.subject || null,
      subjectExtraction: normalizeSubjectExtraction(data.subjectExtraction) || null,
      lifecycleRules: normalizeLifecycleRules(data.lifecycleRules),
      cancelOnEvents: data.cancelOnEvents || [],
      sendGeneration: Number.isInteger(data.sendGeneration) && data.sendGeneration > 0 ? data.sendGeneration : 1,
      ...(cancellationInfo ? { cancellationInfo, cancelledAt: cancellationInfo.cancelledAt, cancelReason: cancellationInfo.reason } : {}),
      // Recurring integration metadata
      recurringConfig: normalizeRecurringConfig(data.recurringConfig || data.recurrenceConfig),
      createdAt: now,
      updatedAt: now,
    };

    if (data.appointmentReminder) {
      return writeAppointmentReminder(db.collection('scheduled_integrations'), {
        ...scheduledIntegration, ...data.appointmentReminder, reminderDueAt: scheduledForDate,
      });
    }

    const dedupeQuery = buildScheduledReminderDedupeQuery(scheduledIntegration, data, integrationConfigObjectId, orgId);

    if (dedupeQuery) {
      const collection = db.collection('scheduled_integrations');
      const existing = await collection.findOne(dedupeQuery, {
        sort: { updatedAt: -1, createdAt: -1 },
      });

      if (existing?.status === 'SENT') {
        log('warn', 'Suppressing duplicate scheduled integration already delivered', {
          existingId: existing._id?.toString?.(),
          integrationName: integrationName,
          orgId,
          originalEventId: data.originalEventId,
          bookingNumber: data.originalPayload?.appt?.bookingNumber,
          messageType: data.payload?.metadata?.messageType,
        });

        return mapScheduledIntegrationFromMongo(existing);
      }

      if (existing && ['PENDING', 'OVERDUE'].includes(existing.status)) {
        const nextStatus = cancellationInfo ? 'CANCELLED' : scheduledForDate <= now ? 'OVERDUE' : 'PENDING';
        const payloadChanged = JSON.stringify(existing.payload) !== JSON.stringify(data.payload);
        const sendGeneration = (Number.isInteger(existing.sendGeneration) && existing.sendGeneration > 0 ? existing.sendGeneration : 1) + (payloadChanged ? 1 : 0);
        const updated = await collection.findOneAndUpdate(
          { _id: existing._id, status: { $in: ['PENDING', 'OVERDUE'] } },
          {
            $set: {
              originalEventId: data.originalEventId,
              eventType: data.eventType,
              scheduledFor: scheduledForDate,
              status: nextStatus,
              sendGeneration,
              ...(cancellationInfo ? { cancellationInfo, cancelledAt: cancellationInfo.cancelledAt, cancelReason: cancellationInfo.reason } : {}),
              payload: data.payload,
              originalPayload: data.originalPayload || data.payload,
              targetUrl: data.targetUrl,
              httpMethod: data.httpMethod,
              timezone: data.timezone || null,
              subject: data.subject || null,
              subjectExtraction: normalizeSubjectExtraction(data.subjectExtraction) || null,
              lifecycleRules: normalizeLifecycleRules(data.lifecycleRules),
              cancelOnEvents: data.cancelOnEvents || [],
              recurringConfig: normalizeRecurringConfig(data.recurringConfig || data.recurrenceConfig),
              updatedAt: now,
            },
            $unset: {
              processingStartedAt: '',
              deliveredAt: '',
              deliveryLogId: '',
              errorMessage: '',
              ...(cancellationInfo ? {} : { cancelledAt: '', cancelReason: '' }),
            },
          },
          {
            returnDocument: 'after',
          }
        );

        const updatedDoc = updated?.value || updated;
        if (updatedDoc?._id) {
          log('info', 'Updated existing scheduled integration instead of inserting duplicate', {
            id: updatedDoc._id.toString(),
            integrationName: integrationName,
            orgId,
            originalEventId: data.originalEventId,
            bookingNumber: data.originalPayload?.appt?.bookingNumber,
            messageType: data.payload?.metadata?.messageType,
          });

          return mapScheduledIntegrationFromMongo(updatedDoc);
        }
      }

      if (existing?.status === 'PROCESSING') {
        log('warn', 'Suppressing duplicate scheduled integration while existing row is processing', {
          existingId: existing._id?.toString?.(),
          integrationName: integrationName,
          orgId,
          originalEventId: data.originalEventId,
        });
        return mapScheduledIntegrationFromMongo(existing);
      }
    }

    let result;
    try {
      result = await db.collection('scheduled_integrations').insertOne(scheduledIntegration);
    } catch (insertError) {
      if (insertError.code !== 11000 || !dedupeQuery) throw insertError;
      const existing = await db.collection('scheduled_integrations').findOne(dedupeQuery);
      if (existing) return mapScheduledIntegrationFromMongo(existing);
      throw insertError;
    }
    scheduledIntegration._id = result.insertedId;

    log('info', 'Scheduled integration created', {
      id: result.insertedId.toString(),
      integrationName: integrationName,
      scheduledFor: data.scheduledFor,
      eventType: data.eventType,
    });

    return {
      id: result.insertedId.toString(),
      ...scheduledIntegration,
      scheduledFor: scheduledIntegration.scheduledFor.toISOString(),
      orgId: scheduledIntegration.orgId,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
  } catch (err) {
    logError(err, { scope: 'createScheduledIntegration' });
    throw err;
  }
}

// Appointment reminder rows use a stable key so duplicate source events cannot
// create duplicate sends. Later lifecycle events update the same appointment row.
async function writeAppointmentReminder(collection, row) {
  const key = JSON.stringify([row.orgId, String(row.integrationConfigId), row.reminderAppointmentId]);
  const id = mongodb.toObjectId(createHash('sha256').update(key).digest('hex').slice(0, 24));
  for (let attempt = 0; attempt < 12; attempt++) {
    const existing = await collection.findOne({ _id: id });
    if (existing) {
      const latest = existing.reminderLatestEvent || existing.reminderRevision || 0;
      if (latest > (row.reminderRevision || 0)) return row.reminderLifecycle ? 'STALE' : false;
      if (row.reminderLifecycle) {
        if (existing.reminderRevision === row.reminderRevision) return false;
        if (row.reminderLifecycle === 'RESCHEDULE_PENDING' && row.reminderReplacementId === row.reminderAppointmentId &&
            existing.reminderAppointmentAt === row.reminderReplacementAt && !existing.reminderLifecycle) {
          await collection.updateOne({ _id: id, reminderRevision: existing.reminderRevision, reminderLifecycle: null },
            { $max: { reminderLatestEvent: row.reminderRevision } });
          return false;
        }
      } else {
        if (row.eventType === CONFIRMATION) return false;
        if (existing.reminderRevision === row.reminderRevision && existing.reminderLifecycle !== 'RESCHEDULE_PENDING') return false;
        if (existing.reminderAppointmentAt === row.reminderAppointmentAt && !existing.reminderLifecycle) return false;
        if (existing.reminderDispatchedSlots?.includes(row.reminderAppointmentAt)) return false;
      }
    }

    // A reminder that has gone out stays "sent": a later change to the appointment is recorded for
    // ordering, without rewriting what happened.
    if (existing?.status === 'SENT' && row.reminderLifecycle) {
      const kept = await collection.updateOne(
        { _id: id, reminderRevision: existing.reminderRevision, status: 'SENT' },
        { $set: {
          reminderRevision: row.reminderRevision, reminderLatestEvent: row.reminderRevision,
          reminderLifecycle: row.reminderLifecycle, reminderReplacementId: row.reminderReplacementId,
          reminderReplacementAt: row.reminderReplacementAt, updatedAt: new Date(),
        } },
      );
      if (kept.matchedCount === 1) return false;
      continue;
    }

    const doc = { ...row, _id: id, reminderLatestEvent: row.reminderRevision,
      reminderLifecycle: row.reminderLifecycle || null, attemptCount: 0 };
    if (!existing) {
      try { await collection.insertOne(doc); return true; }
      catch (error) { if (error.code !== 11000) throw error; continue; }
    }
    delete doc.createdAt;
    const result = await collection.updateOne({
      _id: id, reminderRevision: existing.reminderRevision,
      reminderLatestEvent: existing.reminderLatestEvent || existing.reminderRevision || null,
      reminderLifecycle: existing.reminderLifecycle, status: existing.status,
      reminderDispatchAt: existing.reminderDispatchAt || null,
      processingStartedAt: existing.processingStartedAt || null,
    }, { $set: { ...doc, updatedAt: new Date() },
      $unset: { processingStartedAt: '', reminderDispatchAt: '', deliveredAt: '', deliveryLogId: '' } });
    if (result.matchedCount === 1) return true;
  }
  throw new Error('Concurrent appointment reminder update; retry the source event');
}

async function invalidateAppointmentReminder(orgId, criteria) {
  const db = await mongodb.getDbSafe();
  const now = new Date();
  return writeAppointmentReminder(db.collection('scheduled_integrations'), {
    orgId, integrationConfigId: mongodb.toObjectId(criteria.integrationId), integrationName: criteria.integrationName,
    reminderAppointmentId: criteria.appointmentId, reminderRevision: criteria.revision,
    reminderLifecycle: criteria.action, reminderReplacementId: criteria.replacementId,
    reminderReplacementAt: criteria.replacementAt, eventType: criteria.eventType,
    status: 'CANCELLED', scheduledFor: now, createdAt: now, updatedAt: now,
    errorMessage: `Superseded by ${criteria.eventType}`,
  });
}

function reminderClaimQuery(id, claim) {
  return { _id: mongodb.toObjectId(id), status: 'PROCESSING', reminderRevision: claim.reminderRevision,
    processingStartedAt: new Date(claim.processingStartedAt), processingLeaseToken: claim.processingLeaseToken };
}

async function authorizeAppointmentReminderDispatch(scheduled) {
  const db = await mongodb.getDbSafe();
  const now = new Date();
  const result = await db.collection('scheduled_integrations').updateOne({
    ...reminderClaimQuery(scheduled.id, scheduled), reminderDispatchAt: null,
    reminderAppointmentAt: { $gt: now.getTime() }, reminderLifecycle: null,
    reminderDispatchedSlots: { $ne: scheduled.reminderAppointmentAt },
  }, { $set: { reminderDispatchAt: now }, $addToSet: { reminderDispatchedSlots: scheduled.reminderAppointmentAt } });
  return result.matchedCount === 1;
}

async function findCancelTombstone({ orgId, integrationConfigObjectId, subject, lifecycleRules }) {
  if (!subject?.data) return null;
  const cancellingRules = normalizeLifecycleRules(lifecycleRules).filter((rule) => ['CANCEL_PENDING', 'RESCHEDULE_PENDING'].includes(rule.action) && rule.matchKeys.length);
  if (!cancellingRules.length) return null;
  const db = await mongodb.getDbSafe();
  let candidates = db.collection('scheduled_cancel_tombstones').find({
    orgId,
    integrationConfigId: integrationConfigObjectId,
    expiresAt: { $gt: new Date() },
  }).sort({ cancelledAt: -1, createdAt: -1, _id: -1 });
  if (typeof candidates.batchSize === 'function') candidates = candidates.batchSize(200);
  const rows = candidates && typeof candidates[Symbol.asyncIterator] === 'function'
    ? candidates
    : await candidates.toArray();
  for await (const tombstone of rows) {
    if (subject.subjectType && tombstone.subject?.subjectType && subject.subjectType !== tombstone.subject.subjectType) continue;
    if (cancellingRules.some((rule) => rule.action === tombstone.action && (!tombstone.eventType || rule.eventTypes.includes(tombstone.eventType)) && matchSubjects(subject, tombstone.subject, rule.matchKeys))) return tombstone;
  }
  return null;
}

function buildScheduledReminderDedupeQuery(scheduledIntegration, sourceData, integrationConfigObjectId, orgId) {
  const recurringConfig = normalizeRecurringConfig(sourceData?.recurringConfig || sourceData?.recurrenceConfig);
  if (recurringConfig) {
    return {
      orgId,
      integrationConfigId: integrationConfigObjectId,
      originalEventId: sourceData.originalEventId,
      'recurringConfig.occurrenceNumber': recurringConfig.occurrenceNumber,
    };
  }

  const messageType = sourceData?.payload?.metadata?.messageType;
  const bookingNumber =
    sourceData?.originalPayload?.appt?.bookingNumber ||
    sourceData?.payload?.metadata?.bookingNumber ||
    sourceData?.payload?.bookingNumber;
  const appointmentDate =
    sourceData?.payload?.metadata?.appointmentDate ||
    sourceData?.originalPayload?.appt?.apptDate ||
    sourceData?.originalPayload?.appt?.fromDate;

  const baseQuery = {
    orgId,
    integrationConfigId: integrationConfigObjectId,
    status: { $in: ['PENDING', 'OVERDUE', 'PROCESSING', 'SENT'] },
  };

  if (messageType && bookingNumber && appointmentDate) {
    return {
      ...baseQuery,
      'payload.metadata.messageType': messageType,
      'originalPayload.appt.bookingNumber': bookingNumber,
      $or: [
        { 'payload.metadata.appointmentDate': appointmentDate },
        { 'originalPayload.appt.apptDate': appointmentDate },
      ],
    };
  }

  if (scheduledIntegration.originalEventId) {
    return {
      ...baseQuery,
      originalEventId: scheduledIntegration.originalEventId,
      eventType: scheduledIntegration.eventType,
    };
  }

  return null;
}

function normalizeRecurringConfig(config) {
  if (!config || typeof config !== 'object') return null;
  return {
    ...config,
    intervalMs: config.intervalMs ?? config.interval,
    maxOccurrences: config.maxOccurrences ?? config.count ?? null,
    endDate: config.endDate ?? config.until ?? null,
    occurrenceNumber: config.occurrenceNumber || 1,
  };
}

/**
 * List scheduled integrations with filters
 * @param {number} orgId - Entity parent RID
 * @param {Object} filters - Filter options; terminalWindowDays controls how much terminal history is visible (default 2)
 * @returns {Promise<Array>} List of scheduled integrations
 */
async function listScheduledIntegrations(orgId, filters = {}) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return [];

  if (useMongo()) {
    try {
      const db = await mongodb.getDbSafe();
      const query = scheduledOrgQuery(normalizedOrgId);

      if (filters.status) {
        query.status = filters.status;
      }
      if (filters.integrationConfigId || filters.integrationConfigId || filters.webhookConfigId) {
        query.integrationConfigId = mongodb.toObjectId(
          filters.integrationConfigId || filters.integrationConfigId || filters.webhookConfigId
        );
      }
      if (filters.eventType) {
        query.eventType = filters.eventType;
      }

      const terminalWindowDays = Number.isFinite(Number(filters.terminalWindowDays))
        ? Math.max(0, Math.min(3650, Number(filters.terminalWindowDays)))
        : 2;
      const terminalCutoff = new Date(Date.now() - terminalWindowDays * 24 * 60 * 60 * 1000);
      const visibility = { $or: [
        { status: { $in: ['PENDING', 'OVERDUE', 'PROCESSING'] } },
        { scheduledFor: { $gte: terminalCutoff } },
      ] };
      if (query.status) {
        query.$and = [{ status: query.status }, visibility];
        delete query.status;
      } else {
        query.$and = [visibility];
      }

      const limit = filters.limit || 500;

      const integrations = await db
        .collection('scheduled_integrations')
        .find(query)
        .hint('org_status_scheduled_idx')
        .sort({ scheduledFor: 1 })
        .limit(limit)
        .toArray();

      return integrations.map(mapScheduledRowForDisplay);
    } catch (err) {
      logError(err, { scope: 'listScheduledIntegrations', orgId, filters });
      throw err;
    }
  }
  return fallbackDisabledError('listScheduledIntegrations:fallback');
}

/**
 * Stream every scheduled delivery matching the supplied filters for exports.
 * Unlike the operational list, exports intentionally include historical rows.
 */
async function streamScheduledIntegrationsForExport(orgId, filters = {}, onRow, { shouldStop } = {}) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return;
  if (!useMongo()) {
    return fallbackDisabledError('streamScheduledIntegrationsForExport:fallback');
  }

  try {
    const db = await mongodb.getDbSafe();
    const query = scheduledOrgQuery(normalizedOrgId);

    if (filters.status) query.status = filters.status;
    if (filters.integrationConfigId || filters.webhookConfigId) {
      query.integrationConfigId = mongodb.toObjectId(filters.integrationConfigId || filters.webhookConfigId);
    }
    if (filters.eventType) query.eventType = filters.eventType;

    const cursor = db.collection('scheduled_integrations').find(query).sort({ scheduledFor: -1 });
    try {
      for await (const scheduledIntegration of cursor) {
        if (shouldStop?.()) break;
        await onRow(mapScheduledRowForDisplay(scheduledIntegration));
      }
    } finally {
      await cursor.close?.();
    }
  } catch (err) {
    logError(err, { scope: 'streamScheduledIntegrationsForExport', orgId, filters });
    throw err;
  }
}

/**
 * Get pending scheduled integrations ready to be sent
 * @param {number} limit - Max number to fetch
 * @returns {Promise<Array>} Integrations ready to send
 */
async function getPendingScheduledIntegrations(limit = 10) {
  if (!useMongo()) {
    return [];
  }

  try {
    const db = await mongodb.getDbSafe();
    const now = new Date();
    const claimedIntegrations = [];

    // ATOMIC CLAIM: Use findOneAndUpdate to atomically claim each integration
    // This prevents race conditions where multiple worker cycles process the same integration
    for (let i = 0; i < limit; i++) {
      const result = await db.collection('scheduled_integrations').findOneAndUpdate(
        {
          status: { $in: ['PENDING', 'OVERDUE'] },
          scheduledFor: { $lte: now },
        },
        {
          $set: {
            status: 'PROCESSING',
            processingStartedAt: new Date(),
            processingLeaseToken: uuidv4(),
            updatedAt: new Date(),
          },
        },
        {
          sort: { scheduledFor: 1 },
          returnDocument: 'after',
        }
      );

      // No more pending integrations found
      // MongoDB findOneAndUpdate returns {value: document} structure
      if (!result || !result.value) {
        break;
      }

      const doc = result.value;
      const integrationConfigId = doc.integrationConfigId?.toString?.() || doc.integrationConfigId;
      claimedIntegrations.push({
        id: doc._id.toString(),
        integrationConfigId,
        webhookConfigId:
          doc.webhookConfigId?.toString?.() ||
          integrationConfigId,
        webhookName: doc.webhookName || doc.integrationName,
        integrationName: doc.integrationName,
        orgId: doc.orgId || doc.entityRid,
        orgUnitRid: doc.orgUnitRid || doc.entityRid || doc.orgId,
        originalEventId: doc.originalEventId,
        eventType: doc.eventType,
        scheduledFor: doc.scheduledFor.toISOString(),
        status: doc.status,
        payload: doc.payload,
        originalPayload: doc.originalPayload,
        targetUrl: doc.targetUrl,
        httpMethod: doc.httpMethod,
        timezone: doc.timezone || null,
        recurringConfig: doc.recurringConfig,
        cancellationInfo: doc.cancellationInfo,
        sendGeneration: Number.isInteger(doc.sendGeneration) && doc.sendGeneration > 0 ? doc.sendGeneration : 1,
        lifecycleRules: doc.lifecycleRules || [],
        subject: doc.subject || null,
        cancelOnEvents: doc.cancelOnEvents || [],
        createdAt: doc.createdAt?.toISOString(),
        attemptCount: doc.attemptCount || 0,
        processingLeaseToken: doc.processingLeaseToken,
        reminderRevision: doc.reminderRevision,
        reminderAppointmentAt: doc.reminderAppointmentAt,
        reminderDueAt: doc.reminderDueAt,
        processingStartedAt: doc.processingStartedAt,
        reminderLifecycle: doc.reminderLifecycle,
      });
    }

    log('debug', `Atomically claimed ${claimedIntegrations.length} scheduled integrations`, {
      claimed: claimedIntegrations.length,
      requestedLimit: limit,
    });

    return claimedIntegrations;
  } catch (err) {
    logError(err, { scope: 'getPendingScheduledIntegrations' });
    return [];
  }
}

/**
 * Finished occurrences whose successor is not confirmed yet: sent ones, and failed or skipped
 * ones the worker flagged when it finished them. A deliberate cancellation carries no flag.
 */
async function getSentRecurringIntegrations(limit = 500) {
  if (!useMongo()) return [];
  const db = await mongodb.getDbSafe();
  const docs = await db.collection('scheduled_integrations').find({
    $or: [{ status: 'SENT' }, { nextOccurrenceDue: true, status: { $in: ['FAILED', 'CANCELLED'] } }],
    recurringConfig: { $type: 'object' }, 'recurringConfig.nextEnsuredAt': { $exists: false },
  }).sort({ updatedAt: 1 }).limit(limit).toArray();
  return docs
    .filter((doc) => {
      const recurring = doc.recurringConfig || {};
      const occurrence = recurring.occurrenceNumber || 1;
      if (recurring.maxOccurrences && occurrence >= recurring.maxOccurrences) return false;
      const nextTimestamp = recurring.firstOccurrence + recurring.intervalMs * occurrence;
      return !recurring.endDate || nextTimestamp <= recurring.endDate;
    })
    .map(mapScheduledIntegrationFromMongo);
}

async function getRecurringOccurrence({ orgId, integrationConfigId, originalEventId, occurrenceNumber }) {
  if (!useMongo()) return null;
  const db = await mongodb.getDbSafe();
  const integrationConfigObjectId = mongodb.toObjectId(integrationConfigId) || integrationConfigId;
  const doc = await db.collection('scheduled_integrations').findOne({
    orgId: normalizeOrgId(orgId), integrationConfigId: integrationConfigObjectId,
    originalEventId, 'recurringConfig.occurrenceNumber': occurrenceNumber,
  });
  return doc ? mapScheduledIntegrationFromMongo(doc) : null;
}

async function markRecurringOccurrenceEnsured(id, at = new Date()) {
  if (!useMongo()) return false;
  const db = await mongodb.getDbSafe();
  const result = await db.collection('scheduled_integrations').updateOne(
    { _id: mongodb.toObjectId(id), status: { $in: ['SENT', 'FAILED', 'CANCELLED'] }, recurringConfig: { $type: 'object' } },
    { $set: { 'recurringConfig.nextEnsuredAt': at, updatedAt: at }, $unset: { nextOccurrenceDue: '' } }
  );
  return result.modifiedCount === 1;
}

/**
 * Stop a recurring series at an occurrence that may be going out now: mark that occurrence, then cancel
 * the later ones that exist already. The scheduler looks at the mark before and after it creates the next
 * occurrence, so whichever of the two comes last sees the other.
 * @returns {Promise<boolean>} false when the row is not part of a series
 */
async function stopRecurringSeries(id, cancelReason) {
  if (!useMongo()) return false;
  const collection = (await mongodb.getDbSafe()).collection('scheduled_integrations');
  const now = new Date();
  const result = await collection.findOneAndUpdate(
    { _id: mongodb.toObjectId(id), recurringConfig: { $type: 'object' } },
    { $set: { seriesCancelledAt: now, seriesCancelReason: cancelReason, updatedAt: now } },
    { returnDocument: 'after' }
  );
  const row = result && result.value !== undefined ? result.value : result;
  if (!row?._id) return false;
  if (row.originalEventId) {
    await collection.updateMany(
      {
        orgId: row.orgId, integrationConfigId: row.integrationConfigId, originalEventId: row.originalEventId,
        'recurringConfig.occurrenceNumber': { $gt: row.recurringConfig.occurrenceNumber || 1 },
        status: { $in: ['PENDING', 'OVERDUE'] },
      },
      { $set: { status: 'CANCELLED', cancelledAt: now, cancelReason, updatedAt: now } }
    );
  }
  return true;
}

/** Why the series was cancelled while this occurrence was being sent, or null when it goes on. */
async function getSeriesCancelReason(id) {
  if (!useMongo()) return null;
  const db = await mongodb.getDbSafe();
  const row = await db.collection('scheduled_integrations').findOne(
    { _id: mongodb.toObjectId(id) }, { projection: { seriesCancelledAt: 1, seriesCancelReason: 1 } }
  );
  return row?.seriesCancelledAt ? row.seriesCancelReason || 'Series cancelled' : null;
}

/**
 * Update scheduled integration status
 * @param {string} id - Scheduled integration ID
 * @param {string} status - New status
 * @param {Object} details - Additional details (errorMessage, deliveredAt)
 * @returns {Promise<boolean>}
 */
async function updateScheduledIntegrationStatus(id, status, details = {}) {
  if (!useMongo()) {
    return false;
  }

  try {
    const db = await mongodb.getDbSafe();
    const updateDoc = {
      status,
      updatedAt: new Date(),
    };

    if (details.errorMessage) {
      updateDoc.errorMessage = details.errorMessage;
    }
    if (details.deliveredAt) {
      updateDoc.deliveredAt = new Date(details.deliveredAt);
    }
    if (details.deliveryLogId) {
      updateDoc.deliveryLogId = details.deliveryLogId;
    }
    if (details.attemptCount !== undefined) {
      updateDoc.attemptCount = details.attemptCount;
    }
    if (details.nextOccurrenceDue) {
      updateDoc.nextOccurrenceDue = true;
    }
    // CRITICAL: Update scheduledFor when rescheduling with backoff
    if (details.scheduledFor) {
      updateDoc.scheduledFor = new Date(details.scheduledFor);
      log('debug', 'Rescheduling integration with backoff', {
        id,
        newScheduledFor: details.scheduledFor,
        attemptCount: details.attemptCount,
      });
    }

    // SAFETY: Only update if currently in PROCESSING state (or PENDING/OVERDUE for cancellation)
    // This prevents race conditions where multiple workers try to update the same integration
    const query = { _id: mongodb.toObjectId(id) };

    // For SENT/FAILED, require current status to be PROCESSING
    // For CANCELLED, also allow PENDING/OVERDUE (for cancelling before delivery)
    // For PENDING (retry), require PROCESSING (already claimed by this worker)
    if (status === 'SENT' || status === 'FAILED') {
      query.status = 'PROCESSING';
    } else if (status === 'CANCELLED') {
      query.status = { $in: ['PENDING', 'OVERDUE', 'PROCESSING'] };
    } else if (status === 'PENDING' && details.scheduledFor) {
      // Retry case: must be PROCESSING (we own it)
      query.status = 'PROCESSING';
    }
    if (details.processingLeaseToken) query.processingLeaseToken = details.processingLeaseToken;
    if (status === 'SENT' || status === 'FAILED' || status === 'PENDING') {
      updateDoc.processingStartedAt = null;
    }
    if (status !== 'PROCESSING') updateDoc.processingLeaseToken = null;

    const update = { $set: updateDoc };
    if (details.reminderClaim) {
      Object.assign(query, reminderClaimQuery(id, details.reminderClaim));
      if (status === 'PENDING') {
        update.$unset = { reminderDispatchAt: '', processingStartedAt: '' };
        update.$pull = { reminderDispatchedSlots: details.reminderClaim.reminderAppointmentAt };
      }
    }
    // Its series was cancelled while it was being sent: do not queue it again.
    if (status === 'PENDING') query.seriesCancelledAt = null;
    const result = await db.collection('scheduled_integrations').updateOne(query, update);

    if (result.matchedCount === 0 && status === 'PENDING') {
      const { scheduledFor: _scheduledFor, ...final } = updateDoc;
      const cancelled = await db.collection('scheduled_integrations').updateOne(
        { ...query, seriesCancelledAt: { $ne: null } },
        { $set: { ...final, status: 'CANCELLED', cancelledAt: new Date(), cancelReason: 'Series cancelled while this occurrence was being sent' } }
      );
      if (cancelled.matchedCount > 0) return true;
    }

    if (result.matchedCount === 0) {
      log('warn', 'Scheduled integration status update failed - integration not in expected state', {
        id,
        newStatus: status,
        details,
      });
      return false;
    }

    log('debug', 'Scheduled integration status updated', { id, status });
    return true;
  } catch (err) {
    logError(err, { scope: 'updateScheduledIntegrationStatus', id });
    return false;
  }
}

/**
 * Reset stuck integrations that have been PROCESSING for too long
 * This prevents integrations from getting stuck if worker crashes during processing
 * @param {number} timeoutMinutes - How long a integration can be PROCESSING before reset (default: 10 minutes)
 * @returns {Promise<number>} Number of integrations reset
 */
async function resetStuckProcessingIntegrations(timeoutMinutes = 10) {
  if (!useMongo()) {
    return 0;
  }

  try {
    const db = await mongodb.getDbSafe();
    const timeoutMs = timeoutMinutes * 60 * 1000;
    const stuckThreshold = new Date(Date.now() - timeoutMs);

    await db.collection('scheduled_integrations').updateMany({
      status: 'PROCESSING', processingStartedAt: { $lt: stuckThreshold }, reminderDispatchAt: { $ne: null },
    }, {
      $set: { status: 'FAILED', updatedAt: new Date(),
        errorMessage: 'Provider acceptance unknown after worker interruption; reconcile before resending' },
      $unset: { processingStartedAt: '', processingLeaseToken: '' },
    });
    const result = await db.collection('scheduled_integrations').updateMany(
      {
        status: 'PROCESSING',
        processingStartedAt: { $lt: stuckThreshold },
        reminderDispatchAt: null,
      },
      {
        $set: {
          status: 'PENDING',
          updatedAt: new Date(),
        },
        $unset: {
          processingStartedAt: '',
          processingLeaseToken: '',
        },
      }
    );

    if (result.modifiedCount > 0) {
      log('warn', `Reset ${result.modifiedCount} stuck PROCESSING integrations back to PENDING`, {
        modifiedCount: result.modifiedCount,
        timeoutMinutes,
        stuckThreshold: stuckThreshold.toISOString(),
      });
    }

    return result.modifiedCount;
  } catch (err) {
    logError(err, { scope: 'resetStuckProcessingIntegrations' });
    return 0;
  }
}

async function refreshScheduledProcessingHeartbeat(id, processingLeaseToken, now = new Date()) {
  if (!useMongo()) return false;
  try {
    const db = await mongodb.getDbSafe();
    const result = await db.collection('scheduled_integrations').updateOne(
      { _id: mongodb.toObjectId(id), status: 'PROCESSING', ...(processingLeaseToken ? { processingLeaseToken } : {}) },
      { $set: { processingStartedAt: now, updatedAt: now } }
    );
    return result.modifiedCount === 1;
  } catch (err) {
    logError(err, { scope: 'refreshScheduledProcessingHeartbeat', id });
    return false;
  }
}

async function getSuccessfulScheduledExecutions(id, orgId) {
  if (!useMongo()) return { rowSucceeded: false, actionIndexes: [], actionIds: [], executions: [], logId: null };
  try {
    const db = await mongodb.getDbSafe();
    const scheduledId = String(id);
    const logs = await db.collection('execution_logs').find({
      orgId: normalizeOrgId(orgId),
      status: 'SUCCESS',
      $or: [{ scheduledIntegrationId: scheduledId }, { messageId: scheduledId }, { eventId: scheduledId }],
    }, { projection: { _id: 1, messageId: 1, eventId: 1, direction: 1, triggerType: 1, scheduledIntegrationId: 1, actionIndex: 1, actionId: 1, actionName: 1, targetUrl: 1 } }).toArray();
    const parent = logs.find((entry) => entry.scheduledIntegrationId === scheduledId && entry.direction === 'SCHEDULED')
      || logs.find((entry) => entry.messageId === scheduledId && entry.direction === 'SCHEDULED');
    const actionIndexes = logs
      .filter((entry) => entry.eventId === scheduledId && entry.triggerType === 'SCHEDULED' && Number.isInteger(entry.actionIndex))
      .map((entry) => entry.actionIndex);
    const sentLogs = logs.filter((entry) => entry.eventId === scheduledId && entry.triggerType === 'SCHEDULED' && Number.isInteger(entry.actionIndex));
    return { rowSucceeded: Boolean(parent), actionIndexes, actionIds: scheduledActionIds(sentLogs), executions: sentLogs.map((entry) => ({ actionId: entry.actionId || null, actionIndex: entry.actionIndex, actionName: entry.actionName || null, targetUrl: entry.targetUrl || null })), logId: parent?._id || null };
  } catch (err) {
    logError(err, { scope: 'getSuccessfulScheduledExecutions', id });
    return { rowSucceeded: false, actionIndexes: [], actionIds: [], executions: [], logId: null };
  }
}

/** Every finished delivery log of a scheduled row, newest first. Throws when it cannot be read: a resend decides on it. */
async function getScheduledDeliveryLogs(id, orgId) {
  const db = await mongodb.getDbSafe();
  const scheduledId = String(id);
  return db.collection('execution_logs').find({
    orgId: normalizeOrgId(orgId),
    status: { $in: ['SUCCESS', 'FAILED', 'ABANDONED', 'RETRYING'] },
    $or: [{ scheduledIntegrationId: scheduledId }, { messageId: scheduledId }, { eventId: scheduledId }],
  }).sort({ createdAt: -1 }).toArray();
}

function normalizeScheduledLifecycleRule(scheduled, criteria) {
  const rowRule = findLifecycleRule(scheduled.lifecycleRules, criteria.eventType);
  if (rowRule) {
    return rowRule;
  }

  const fallbackRule = criteria.lifecycleRule || null;
  const rowCancelOnEvents = Array.isArray(scheduled.cancelOnEvents) ? scheduled.cancelOnEvents : [];

  if (!criteria.eventType) {
    return fallbackRule;
  }

  if (rowCancelOnEvents.length === 0 || rowCancelOnEvents.includes(criteria.eventType)) {
    return fallbackRule;
  }

  return null;
}

async function resolveScheduledSubject(scheduled, criteria) {
  if (scheduled.subject?.data) {
    return scheduled.subject;
  }

  const subjectExtraction =
    normalizeSubjectExtraction(scheduled.subjectExtraction, scheduled.subjectMapping) ||
    normalizeSubjectExtraction(criteria.subjectExtraction);

  if (!subjectExtraction || !scheduled.originalPayload) {
    return null;
  }

  return normalizeEventSubject(scheduled.eventType || criteria.eventType || '', scheduled.originalPayload, {
    subjectType: scheduled.subject?.subjectType || criteria.subject?.subjectType || null,
    subjectExtraction,
  });
}

async function findScheduledIntegrationsByMatch(orgId, criteria) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return [];
  if (!useMongo()) return [];

  try {
    const db = await mongodb.getDbSafe();
    const integrationConfigObjectId = criteria.integrationConfigId
      ? mongodb.toObjectId(criteria.integrationConfigId) || criteria.integrationConfigId
      : null;

    const query = {
      ...scheduledOrgQuery(normalizedOrgId),
      status: { $in: ['PENDING', 'OVERDUE', 'PROCESSING'] },
    };

    if (integrationConfigObjectId) {
      query.integrationConfigId = integrationConfigObjectId;
    }

    let candidates = applyCursorHint(
      db.collection('scheduled_integrations').find(query, {
        projection: {
          _id: 1,
          integrationName: 1,
          scheduledFor: 1,
          status: 1,
          eventType: 1,
          subject: 1,
          subjectExtraction: 1,
          lifecycleRules: 1,
          cancelOnEvents: 1,
          originalPayload: 1,
          'recurringConfig.occurrenceNumber': 1,
        },
      }),
      'org_integration_status_scheduled_idx'
    );
    if (typeof candidates.batchSize === 'function') candidates = candidates.batchSize(200);

    const matches = [];

    const rows = candidates && typeof candidates[Symbol.asyncIterator] === 'function'
      ? candidates
      : await candidates.toArray();
    for await (const scheduled of rows) {
      const lifecycleRule = normalizeScheduledLifecycleRule(scheduled, criteria);
      if (!lifecycleRule || !INVALIDATING_ACTIONS.includes(lifecycleRule.action)) {
        continue;
      }

      const matchKeys = Array.isArray(lifecycleRule.matchKeys) ? lifecycleRule.matchKeys : [];
      if (matchKeys.length === 0) {
        continue;
      }

      // eslint-disable-next-line no-await-in-loop
      const candidateSubject = await resolveScheduledSubject(scheduled, criteria);
      if (!candidateSubject?.data) {
        continue;
      }

      if (
        criteria.subject?.subjectType &&
        candidateSubject.subjectType &&
        criteria.subject.subjectType !== candidateSubject.subjectType
      ) {
        continue;
      }

      const match = matchSubjects(criteria.subject, candidateSubject, matchKeys);
      if (!match) {
        continue;
      }

      matches.push({
        id: scheduled._id,
        scheduledId: scheduled._id.toString(),
        integrationName: scheduled.integrationName || null,
        scheduledFor: scheduled.scheduledFor,
        status: scheduled.status,
        matchedOn: match.matchedOn,
        ...(scheduled.recurringConfig ? { recurring: true } : {}),
      });
    }

    return matches;
  } catch (err) {
    logError(err, { scope: 'findScheduledIntegrationsByMatch' });
    return [];
  }
}

/**
 * Cancel scheduled integrations that match a normalized lifecycle subject.
 *
 * @param {number} orgId
 * @param {{ eventType: string, integrationConfigId?: string, subject: Object, lifecycleRule?: Object, subjectExtraction?: Object }} criteria
 * @returns {Promise<number>} Number of cancelled rows
 */
async function cancelScheduledIntegrationsByMatch(orgId, criteria) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) return 0;
  if (!useMongo()) return 0;

  if (!criteria?.subject?.data) {
    log('warn', 'cancelScheduledIntegrationsByMatch: no usable subject keys, skipping', {
      orgId: normalizedOrgId,
      eventType: criteria?.eventType,
    });
    return 0;
  }

  try {
    const db = await mongodb.getDbSafe();
    const matches = await findScheduledIntegrationsByMatch(normalizedOrgId, criteria);

    if (matches.length === 0) {
      const integrationConfigId = criteria.integrationConfigId
        ? mongodb.toObjectId(criteria.integrationConfigId) || criteria.integrationConfigId
        : null;
      const lifecycleRule = criteria.lifecycleRule || findLifecycleRule(criteria.lifecycleRules, criteria.eventType);
      if (integrationConfigId && ['CANCEL_PENDING', 'RESCHEDULE_PENDING'].includes(lifecycleRule?.action) && criteria.subject?.data) {
        const now = new Date();
        const ttlMs = lifecycleRule.cancelTombstoneTtlMs ?? lifecycleRule.rescheduleTombstoneTtlMs ?? 24 * 60 * 60 * 1000;
        const reschedulePath = lifecycleRule.rescheduleTimePath || criteria.schedulingConfig?.rescheduleTimePath || criteria.schedulingConfig?.appointmentTimePath;
        const rescheduledValue = reschedulePath && reschedulePath.split('.').reduce((value, key) => value == null ? undefined : value[key], criteria.eventPayload);
        let rescheduledFor = lifecycleRule.action === 'RESCHEDULE_PENDING' && rescheduledValue != null ? new Date(rescheduledValue) : null;
        if (rescheduledFor && criteria.eventPayload) {
          const currentSubject = await normalizeEventSubject(criteria.eventType, criteria.eventPayload, {
            subjectType: criteria.subject.subjectType,
            subjectExtraction: criteria.subjectExtraction,
          });
          // A RESCHEDULE_PENDING tombstone carries the new due time only when
          // the appointment identity stayed the same. If the ID changed, the
          // previous subject must be cancelled when its late confirmation lands.
          if (currentSubject?.data && !matchSubjects(criteria.subject, currentSubject, lifecycleRule.matchKeys)) {
            rescheduledFor = null;
          }
        }
        const inserted = await db.collection('scheduled_cancel_tombstones').insertOne({
          orgId: normalizedOrgId,
          integrationConfigId,
          subject: criteria.subject,
          matchKeys: lifecycleRule.matchKeys,
          eventType: criteria.eventType,
          action: lifecycleRule.action,
          ...(rescheduledFor && Number.isFinite(rescheduledFor.getTime()) ? { rescheduledFor } : {}),
          cancelledAt: now,
          expiresAt: new Date(now.getTime() + ttlMs),
          createdAt: now,
        });
        if (lifecycleRule.action === 'CANCEL_PENDING') await require('../middleware/audit').auditScheduledIntegration.cancelBeforeCreate({
          orgId: normalizedOrgId,
          integrationConfigId: String(integrationConfigId),
          tombstoneId: inserted.insertedId.toString(),
          eventType: criteria.eventType,
          subjectType: criteria.subject.subjectType || null,
          expiresAt: new Date(now.getTime() + ttlMs),
        }).catch((error) => log('warn', 'Failed to audit scheduled cancellation tombstone', { error: error.message }));
        log('info', 'Scheduled cancellation tombstone recorded', {
          orgId: normalizedOrgId,
          integrationConfigId: String(integrationConfigId),
          eventType: criteria.eventType,
          expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
        });
      }
      return 0;
    }

    // Before the update below: an occurrence the scheduler claims in between is then marked too.
    for (const match of matches.filter((candidate) => candidate.recurring)) {
      // eslint-disable-next-line no-await-in-loop
      await stopRecurringSeries(match.scheduledId, `Auto-cancelled by ${criteria.eventType}`);
    }

    const result = await db.collection('scheduled_integrations').updateMany(
      {
        ...scheduledOrgQuery(normalizedOrgId),
        _id: { $in: matches.map((match) => match.id) },
        status: { $in: ['PENDING', 'OVERDUE'] },
      },
      {
        $set: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelReason: `Auto-cancelled by ${criteria.eventType}`,
          updatedAt: new Date(),
        },
      }
    );

    const processingSkippedIds = matches.filter((match) => match.status === 'PROCESSING').map((match) => match.id.toString());
    if (criteria.lifecycleResult && typeof criteria.lifecycleResult === 'object') {
      Object.assign(criteria.lifecycleResult, {
        cancelledCount: result.modifiedCount,
        processingSkippedCount: processingSkippedIds.length,
        processingSkippedIds,
      });
    }

    log('info', 'Scheduled integrations cancelled by subject match', {
      orgId: normalizedOrgId,
      eventType: criteria.eventType,
      subjectType: criteria.subject.subjectType,
      cancelledCount: result.modifiedCount,
      matchedRows: matches.length,
      processingSkippedCount: processingSkippedIds.length,
      matchedOn: Array.from(new Set(matches.map((match) => match.matchedOn))),
    });

    return result.modifiedCount;
  } catch (err) {
    logError(err, { scope: 'cancelScheduledIntegrationsByMatch' });
    return 0;
  }
}

/**
 * Update a scheduled integration
 * @param {number} orgId - Organization/tenant ID
 * @param {string} id - Scheduled integration ID
 * @param {Object} updates - Fields to update
 * @returns {Promise<boolean>} Success status
 */
async function updateScheduledIntegration(orgId, id, updates) {
  const normalizedOrgId = normalizeOrgId(orgId);

  if (!useMongo()) {
    return false;
  }

  try {
    const db = await mongodb.getDbSafe();

    const row = { _id: mongodb.toObjectId(id), ...(normalizedOrgId ? scheduledOrgQuery(normalizedOrgId) : {}) };
    const updateDoc = { ...updates, updatedAt: new Date() };
    if (updates.scheduledFor) {
      updateDoc.status = new Date(updates.scheduledFor).getTime() <= Date.now() ? 'OVERDUE' : 'PENDING';
    }

    // Only a delivery that is still waiting can move. The filter decides, so the scheduler cannot claim it in between.
    const collection = db.collection('scheduled_integrations');
    const result = await collection.updateOne({ ...row, status: { $in: ['PENDING', 'OVERDUE'] } }, { $set: updateDoc });
    if (result.matchedCount > 0) return true;

    const existing = await collection.findOne(row, { projection: { status: 1 } });
    return existing ? { code: 'NOT_WAITING', status: existing.status } : false;
  } catch (err) {
    logError(err, { scope: 'updateScheduledIntegration', id });
    throw err;
  }
}

async function deleteScheduledIntegration(orgId, id, { reason } = {}) {
  if (id === undefined) {
    id = orgId;
    orgId = null;
  }

  const normalizedOrgId = normalizeOrgId(orgId);
  const cancelReason = (typeof reason === 'string' && reason.trim().slice(0, 500)) || 'Manual cancellation';

  if (!useMongo()) {
    return false;
  }

  try {
    const db = await mongodb.getDbSafe();

    // A claim and cancellation race is resolved by the same atomic status guard.
    const query = { _id: mongodb.toObjectId(id), status: { $in: ['PENDING', 'OVERDUE'] } };
    if (normalizedOrgId) {
      Object.assign(query, scheduledOrgQuery(normalizedOrgId));
    }

    const result = await db.collection('scheduled_integrations').findOneAndUpdate(query, {
      $set: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
        cancelReason,
        updatedAt: new Date(),
      },
    });

    const cancelled = result?.value || result;
    if (cancelled?._id) {
      log('info', 'Scheduled integration cancelled', { id, orgId: normalizedOrgId });
      return true;
    }
    const existing = await db.collection('scheduled_integrations').findOne({
      _id: mongodb.toObjectId(id),
      ...(normalizedOrgId ? scheduledOrgQuery(normalizedOrgId) : {}),
    }, { projection: { status: 1 } });
    if (existing?.status === 'PROCESSING') {
      // This occurrence may be out already, but nothing after it should follow.
      const seriesStopped = await stopRecurringSeries(id, cancelReason);
      return { code: 'ALREADY_PROCESSING', ...(seriesStopped ? { seriesStopped } : {}) };
    }
    return false;
  } catch (err) {
    logError(err, { scope: 'deleteScheduledIntegration', id, orgId: normalizedOrgId });
    return false;
  }
}

/**
 * Get status counts for scheduled integrations (for stats cards).
 * Uses an in-memory cache with 30s TTL (max 500 entries, LRU eviction).
 * @param {string} orgId
 * @param {Object} filters - integrationConfigId, eventType, terminalWindowDays (default 2)
 * @returns {Promise<{ total: number, pending: number, overdue: number, processing: number, sent: number, failed: number, cancelled: number }>}
 */
const _statsCache = new Map();
const STATS_CACHE_TTL_MS = 30_000;
const STATS_CACHE_MAX_SIZE = 500;

function _buildStatsCacheKey(orgId, filters) {
  const filterParts = Object.entries(filters)
    .filter(([k, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${v}`)
    .sort();
  return `${orgId}|${filterParts.join('&')}`;
}

async function getScheduledIntegrationsStats(orgId, filters = {}) {
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) {
    return { total: 0, pending: 0, overdue: 0, processing: 0, sent: 0, failed: 0, cancelled: 0 };
  }

  // Exclude status from cache key so stats are always the same regardless of status filter
  const { status: _status, ...filtersWithoutStatus } = filters;
  const cacheKey = _buildStatsCacheKey(normalizedOrgId, filtersWithoutStatus);

  const cached = _statsCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < STATS_CACHE_TTL_MS) {
    return cached.value;
  }

  if (!useMongo()) {
    return { total: 0, pending: 0, overdue: 0, processing: 0, sent: 0, failed: 0, cancelled: 0 };
  }

  try {
    const db = await mongodb.getDbSafe();
    const query = {
      ...scheduledOrgQuery(normalizedOrgId),
      $or: [
        { status: { $in: ['PENDING', 'OVERDUE', 'PROCESSING'] } },
        { scheduledFor: { $gte: new Date(Date.now() - (Number.isFinite(Number(filters.terminalWindowDays)) ? Math.max(0, Math.min(3650, Number(filters.terminalWindowDays))) : 2) * 24 * 60 * 60 * 1000) } },
      ],
    };

    if (
      filtersWithoutStatus.integrationConfigId ||
      filtersWithoutStatus.integrationConfigId ||
      filtersWithoutStatus.webhookConfigId
    ) {
      query.integrationConfigId = mongodb.toObjectId(
        filtersWithoutStatus.integrationConfigId ||
          filtersWithoutStatus.integrationConfigId ||
          filtersWithoutStatus.webhookConfigId
      );
    }
    if (filtersWithoutStatus.eventType) {
      query.eventType = filtersWithoutStatus.eventType;
    }

    const pipeline = [
      { $match: query },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          pending: { $sum: { $cond: [{ $eq: ['$status', 'PENDING'] }, 1, 0] } },
          overdue: { $sum: { $cond: [{ $eq: ['$status', 'OVERDUE'] }, 1, 0] } },
          processing: { $sum: { $cond: [{ $eq: ['$status', 'PROCESSING'] }, 1, 0] } },
          sent: { $sum: { $cond: [{ $eq: ['$status', 'SENT'] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] } },
          cancelled: { $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, 1, 0] } },
        },
      },
    ];

    const [result] = await db
      .collection('scheduled_integrations')
      .aggregate(pipeline, { allowDiskUse: true, hint: 'org_status_scheduled_idx' })
      .toArray();

    const summary = {
      total: result?.total ?? 0,
      pending: result?.pending ?? 0,
      overdue: result?.overdue ?? 0,
      processing: result?.processing ?? 0,
      sent: result?.sent ?? 0,
      failed: result?.failed ?? 0,
      cancelled: result?.cancelled ?? 0,
    };

    // LRU eviction
    if (_statsCache.size >= STATS_CACHE_MAX_SIZE) {
      const now = Date.now();
      for (const [key, entry] of _statsCache) {
        if (now - entry.ts >= STATS_CACHE_TTL_MS) _statsCache.delete(key);
      }
      if (_statsCache.size >= STATS_CACHE_MAX_SIZE) {
        let oldest = null;
        for (const [key, entry] of _statsCache) {
          if (!oldest || entry.ts < oldest[1].ts) oldest = [key, entry];
        }
        if (oldest) _statsCache.delete(oldest[0]);
      }
    }
    _statsCache.set(cacheKey, { ts: Date.now(), value: summary });

    return summary;
  } catch (err) {
    logError(err, { scope: 'getScheduledIntegrationsStats', orgId });
    throw err;
  }
}

module.exports = {
  createScheduledIntegration,
  listScheduledIntegrations,
  streamScheduledIntegrationsForExport,
  getPendingScheduledIntegrations,
  getSentRecurringIntegrations,
  getRecurringOccurrence,
  markRecurringOccurrenceEnsured,
  stopRecurringSeries,
  getSeriesCancelReason,
  updateScheduledIntegrationStatus,
  resetStuckProcessingIntegrations,
  refreshScheduledProcessingHeartbeat,
  getSuccessfulScheduledExecutions,
  getScheduledDeliveryLogs,
  findScheduledIntegrationsByMatch,
  cancelScheduledIntegrationsByMatch,
  updateScheduledIntegration,
  deleteScheduledIntegration,
  buildScheduledReminderDedupeQuery,
  getScheduledIntegrationsStats,
  invalidateAppointmentReminder,
  authorizeAppointmentReminderDispatch,
  normalizeRecurringConfig,
  applyRescheduleTombstone,
};
