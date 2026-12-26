const { getDbSafe, toObjectId } = require('../mongodb');
const { log } = require('../logger');
const { uuidv4 } = require('../utils/runtime');
const { redactBase64 } = require('../utils/payload-sanitizer');
const { parsePositiveInt } = require('../utils/org-context');
const { boundStoredDocument } = require('../utils/bounded-body');
const { redactForStorage } = require('../stages/redaction');
const { ConflictError } = require('../utils/errors');

function requireOrgId(orgId) {
  const normalized = parsePositiveInt(orgId);
  if (!normalized) throw new Error('orgId is required for DLQ access');
  return normalized;
}

/**
 * Dead Letter Queue (DLQ) Data Access Layer
 * Manages failed deliveries with retry and resolution tracking
 */

/**
 * Create a DLQ entry for a failed delivery
 * @param {Object} failureData - The failure data
 * @returns {Promise<string>} The DLQ entry ID
 */
// 401/403 can clear with a token refresh, 408/429 by waiting.
const RETRYABLE_4XX = new Set([401, 403, 408, 429]);
const PERMANENT_CODES = new Set(['RESPONSE_RULE_PERMANENT']);
const RETRY_CODES = new Set(['RESPONSE_RULE_RETRY', 'CIRCUIT_OPEN']);

function isPermanentFailure(failureData = {}) {
  if (typeof failureData.permanent === 'boolean') return failureData.permanent;
  const code = failureData.error?.code;
  if (PERMANENT_CODES.has(code)) return true;
  if (RETRY_CODES.has(code)) return false;
  const status = Number(failureData.error?.statusCode);
  return Number.isFinite(status) && status >= 400 && status < 500 && !RETRYABLE_4XX.has(status);
}

async function createDLQEntry(failureData) {
  failureData.orgId = requireOrgId(failureData.orgId);
  const db = await getDbSafe();

  const now = new Date();
  const dlqId = `dlq_${uuidv4().replace(/-/g, '')}`;
  // A permanent failure fails the same way again, so it is parked for a person
  // (no nextRetryAt: the retry worker never picks it up) instead of resent.
  const permanent = isPermanentFailure(failureData);
  // The message may have arrived: sending it again is a person's decision. Same final state as a
  // dead-letter retry whose answer was lost (dlq-worker), so Retry still works after a check.
  const parked = failureData.outcomeUnknown ? {
    status: 'abandoned', nextRetryAt: null, resolvedAt: now, resolutionMethod: 'outcome_unknown',
    resolutionNotes: 'The request was sent and the answer was lost: check with the partner before sending again',
  } : {};

  const entry = {
    dlqId,
    traceId: failureData.traceId,
    messageId: failureData.messageId || null,
    executionLogId: failureData.executionLogId || null,

    // Integration info
    integrationConfigId: toObjectId(failureData.integrationConfigId),
    orgId: failureData.orgId,
    direction: failureData.direction, // 'OUTBOUND' | 'INBOUND' | 'SCHEDULED'

    // Original payload (base64 images redacted to keep document size manageable)
    payload: redactBase64(failureData.payload),

    // Error details
    error: {
      message: failureData.error?.message || 'Unknown error',
      stack: failureData.error?.stack || null,
      code: failureData.error?.code || 'UNKNOWN_ERROR',
      category: categorizeError(failureData.error),
      statusCode: failureData.error?.statusCode || null,
    },

    // Retry tracking
    status: 'pending', // 'pending' | 'retrying' | 'resolved' | 'abandoned'
    retryCount: 0,
    maxRetries: failureData.maxRetries || 5,
    // Allow caller to pin exact retry time (e.g. circuit-breaker recovery window)
    nextRetryAt: permanent
      ? null
      : failureData.nextRetryAt instanceof Date
        ? failureData.nextRetryAt
        : calculateNextRetry(0, failureData.retryStrategy),
    permanentFailure: permanent,
    parkedReason: permanent ? (failureData.error?.message || 'Permanent failure') : null,
    retryStrategy: failureData.retryStrategy || 'exponential', // 'exponential' | 'linear' | 'fixed'

    // Resolution tracking
    resolvedAt: null,
    resolvedBy: null, // user ID or 'system'
    resolutionMethod: null, // 'manual_retry' | 'auto_retry' | 'abandoned' | 'fixed'
    resolutionNotes: null,

    // Which destination failed: its permanent id (actionIndex stays in metadata for display and old readers)
    actionId: failureData.actionId || failureData.metadata?.actionId || null,

    // Metadata
    metadata: failureData.actionId ? { actionId: failureData.actionId, ...(failureData.metadata || {}) } : failureData.metadata || {},

    // Timestamps
    failedAt: now,
    createdAt: now,
    updatedAt: now,
    ...parked,
  };

  const { doc: redactedEntry } = await redactForStorage(failureData.orgId, failureData.integrationConfigId, entry, ['payload']);
  await db.collection('failed_deliveries').insertOne(boundStoredDocument(redactedEntry));

  log('info', 'DLQ entry created', {
    dlqId,
    traceId: failureData.traceId,
    orgId: failureData.orgId,
    errorCode: entry.error.code,
  });

  return dlqId;
}

/**
 * Categorize error for analytics
 * @param {Object} error - Error object
 * @returns {string} Error category
 */
function categorizeError(error) {
  if (!error) return 'UNKNOWN';

  const code = error.code || '';
  const message = error.message || '';
  const statusCode = error.statusCode;

  // Circuit breaker
  if (code === 'CIRCUIT_OPEN') return 'CIRCUIT_OPEN';

  // Network errors
  if (code.includes('TIMEOUT') || code.includes('ETIMEDOUT')) return 'TIMEOUT';
  if (code.includes('ECONNREFUSED') || code.includes('ENOTFOUND')) return 'NETWORK';

  // HTTP errors
  if (statusCode >= 500) return 'SERVER_ERROR';
  if (statusCode === 429) return 'RATE_LIMIT';
  if (statusCode === 401 || statusCode === 403) return 'AUTH_ERROR';
  if (statusCode >= 400 && statusCode < 500) return 'CLIENT_ERROR';

  // Data errors
  if (message.includes('parse') || message.includes('JSON')) return 'DATA_ERROR';
  if (message.includes('validation') || message.includes('invalid')) return 'VALIDATION_ERROR';

  return 'UNKNOWN';
}

const SIGN_IN_STATUSES = [401, 403];
/** Entries of one category. Failed sign-ins used to be stored as CLIENT_ERROR, so the status decides for those two. */
function categoryQuery(category) {
  if (category === 'AUTH_ERROR') return { 'error.category': { $in: ['AUTH_ERROR', 'CLIENT_ERROR'] }, 'error.statusCode': { $in: SIGN_IN_STATUSES } };
  if (category === 'CLIENT_ERROR') return { 'error.category': category, 'error.statusCode': { $nin: SIGN_IN_STATUSES } };
  return { 'error.category': category };
}

/**
 * Calculate next retry time based on strategy
 * @param {number} retryCount - Current retry count
 * @param {string} strategy - Retry strategy
 * @returns {Date} Next retry time
 */
function calculateNextRetry(retryCount, strategy = 'exponential') {
  const now = new Date();
  let delayMs;

  switch (strategy) {
    case 'exponential':
      // 1min, 2min, 4min, 8min, 16min, ...
      delayMs = Math.min(2 ** retryCount * 60 * 1000, 60 * 60 * 1000); // Max 1 hour
      break;
    case 'linear':
      // 5min, 10min, 15min, 20min, ...
      delayMs = (retryCount + 1) * 5 * 60 * 1000;
      break;
    case 'fixed':
      // Always 10 minutes
      delayMs = 10 * 60 * 1000;
      break;
    default:
      delayMs = 5 * 60 * 1000; // Default 5 minutes
  }

  return new Date(now.getTime() + delayMs);
}

/**
 * Get DLQ entry by ID
 * @param {string} dlqId - The DLQ entry ID
 * @param {number} orgId - Organization ID for security
 * @returns {Promise<Object|null>}
 */
async function getDLQEntry(dlqId, orgId) {
  orgId = requireOrgId(orgId);
  const db = await getDbSafe();

  return await db.collection('failed_deliveries').findOne({
    dlqId,
    orgId,
  });
}

/** The entries with the name of the integration each belongs to (null when it no longer exists). */
async function withIntegrationNames(db, entries) {
  const ids = [...new Map(entries.filter((entry) => entry.integrationConfigId).map((entry) => [String(entry.integrationConfigId), entry.integrationConfigId])).values()];
  if (ids.length === 0) return entries;
  const integrations = await db.collection('integration_configs').find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray();
  const names = new Map(integrations.map((integration) => [String(integration._id), integration.name]));
  return entries.map((entry) => ({ ...entry, integrationName: names.get(String(entry.integrationConfigId)) || null }));
}

/**
 * List DLQ entries with filters and pagination
 * @param {number} orgId - Organization ID
 * @param {Object} filters - Filter options
 * @param {Object} pagination - Pagination options
 * @returns {Promise<Object>} { entries, total, hasMore }
 */
async function listDLQEntries(orgId, filters = {}, pagination = {}) {
  orgId = requireOrgId(orgId);
  const db = await getDbSafe();

  const query = { orgId };

  // Apply filters
  if (filters.status) {
    query.status = filters.status;
  }
  if (filters.integrationConfigId) {
    query.integrationConfigId = toObjectId(filters.integrationConfigId);
  }
  if (filters.errorCategory) {
    Object.assign(query, categoryQuery(filters.errorCategory));
  }
  if (filters.errorCode) {
    query['error.code'] = filters.errorCode;
  }
  if (filters.direction) {
    query.direction = filters.direction;
  }
  if (filters.startDate || filters.endDate) {
    query.failedAt = {};
    if (filters.startDate) {
      query.failedAt.$gte = new Date(filters.startDate);
    }
    if (filters.endDate) {
      query.failedAt.$lte = new Date(filters.endDate);
    }
  }

  const limit = Math.min(pagination.limit || 50, 500);
  const offset = pagination.offset || 0;

  const [entries, total] = await Promise.all([
    db
      .collection('failed_deliveries')
      .find(query)
      .hint('org_failed_idx')
      .sort({ failedAt: -1 })
      .skip(offset)
      .limit(limit)
      .toArray(),
    db.collection('failed_deliveries').countDocuments(query, { hint: 'org_failed_idx' }),
  ]);

  return {
    entries: await withIntegrationNames(db, entries),
    total,
    hasMore: offset + entries.length < total,
    limit,
    offset,
  };
}

/**
 * Update DLQ entry status
 * @param {string} dlqId - The DLQ entry ID
 * @param {number} orgId - Organization ID
 * @param {Object} updates - Fields to update
 */
async function updateDLQEntry(dlqId, orgId, updates) {
  orgId = requireOrgId(orgId);
  const db = await getDbSafe();

  const updateDoc = {
    ...updates,
    updatedAt: new Date(),
  };

  await db.collection('failed_deliveries').updateOne({ dlqId, orgId }, { $set: updateDoc });
}

/**
 * Delete a DLQ entry
 * @param {string} dlqId - The DLQ entry ID
 * @param {number} orgId - Organization ID
 */
async function deleteDLQEntry(dlqId, orgId) {
  orgId = requireOrgId(orgId);
  const db = await getDbSafe();

  const result = await db.collection('failed_deliveries').deleteOne({ dlqId, orgId });

  if (result.deletedCount === 0) {
    throw new Error('DLQ entry not found');
  }

  return result.deletedCount;
}

// How long one attempt may stay 'retrying' before it counts as left behind by a stopped process.
// Far longer than a delivery can take (timeouts are at most a minute, the duplicate guard's claim
// lasts 10 minutes); the worker extends it for an integration with longer settings.
const DLQ_RETRY_LEASE_MS = 30 * 60 * 1000;

/**
 * Claim a due entry for one attempt. Atomic: of two workers, or two passes, only one gets it.
 * @returns {Promise<Object|null>} The claimed entry, or null when it is no longer due
 */
async function claimDLQEntry(dlqId, orgId) {
  orgId = requireOrgId(orgId);
  const db = await getDbSafe();
  const now = new Date();
  const result = await db.collection('failed_deliveries').findOneAndUpdate(
    { dlqId, orgId, status: 'pending', nextRetryAt: { $lte: now } },
    { $set: { status: 'retrying', retryLeaseUntil: new Date(now.getTime() + DLQ_RETRY_LEASE_MS), updatedAt: now } },
    { returnDocument: 'after' }
  );
  return result && result.value !== undefined ? result.value : result;
}

/** Attempts whose process stopped before recording a result go back to 'pending', due now. */
async function recoverExpiredRetries(db, now) {
  const result = await db.collection('failed_deliveries').updateMany(
    {
      status: 'retrying',
      $or: [
        { retryLeaseUntil: { $lte: now } },
        // Rows written before leases existed: judged by age.
        { retryLeaseUntil: null, updatedAt: { $lte: new Date(now.getTime() - DLQ_RETRY_LEASE_MS) } },
      ],
    },
    { $set: { status: 'pending', nextRetryAt: now, retryLeaseUntil: null, updatedAt: now } }
  );
  if (result.modifiedCount > 0) {
    log('warn', `DLQ returned ${result.modifiedCount} interrupted retries to pending`);
  }
}

/** When the worker must look again: the next due retry or the next lease to run out. */
async function getNextDLQWakeAt() {
  const db = await getDbSafe();
  const entries = db.collection('failed_deliveries');
  const [due, running] = await Promise.all([
    // Parked entries have nextRetryAt null, which would sort first.
    entries.find({ status: 'pending', nextRetryAt: { $type: 'date' } }).sort({ nextRetryAt: 1 }).limit(1).next(),
    entries.find({ status: 'retrying' }).sort({ retryLeaseUntil: 1 }).limit(1).next(),
  ]);
  const leaseEnd = running?.retryLeaseUntil
    || (running?.updatedAt ? new Date(new Date(running.updatedAt).getTime() + DLQ_RETRY_LEASE_MS) : null);
  const times = [due?.nextRetryAt, leaseEnd].filter(Boolean).map((time) => new Date(time).getTime());
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

/**
 * Increment retry count and update next retry time
 * @param {string} dlqId - The DLQ entry ID
 * @param {number} orgId - Organization ID
 * @param {string} result - 'success' | 'failed'
 */
async function recordRetryAttempt(dlqId, orgId, result) {
  orgId = requireOrgId(orgId);
  const db = await getDbSafe();

  const entry = await getDLQEntry(dlqId, orgId);
  if (!entry) {
    throw new Error(`DLQ entry not found: ${dlqId}`);
  }

  const newRetryCount = entry.retryCount + 1;

  if (result === 'success') {
    // Mark as resolved
    await db.collection('failed_deliveries').updateOne(
      { dlqId, orgId },
      {
        $set: {
          status: 'resolved',
          resolvedAt: new Date(),
          resolvedBy: (entry.manualRetryRequestedAt && entry.manualRetryBy) || 'system',
          resolutionMethod: entry.manualRetryRequestedAt ? 'manual_retry' : 'auto_retry',
          updatedAt: new Date(),
        },
        $inc: { retryCount: 1 },
      }
    );

    log('info', 'DLQ entry resolved via retry', { dlqId, retryCount: newRetryCount });
  } else if (result === 'abandoned') {
    // Explicit abandon (e.g. credential error) — never reschedule regardless of retryCount
    await db.collection('failed_deliveries').updateOne(
      { dlqId, orgId },
      {
        $set: {
          status: 'abandoned',
          resolvedAt: new Date(),
          resolvedBy: 'system',
          resolutionMethod: 'credential_error',
          updatedAt: new Date(),
        },
        $inc: { retryCount: 1 },
      }
    );

    log('warn', 'DLQ entry abandoned - credential error, no retry', {
      dlqId,
      retryCount: newRetryCount,
    });
  } else {
    // Failed attempt — check if max retries reached. A manual retry of an entry that had no
    // automatic retry left is one attempt: it goes back to its final state.
    const budgetUsed = newRetryCount >= entry.maxRetries;
    if (budgetUsed || (entry.manualRetryRequestedAt && entry.manualRetryOnce)) {
      await db.collection('failed_deliveries').updateOne(
        { dlqId, orgId },
        {
          $set: {
            status: 'abandoned',
            resolvedAt: new Date(),
            resolvedBy: 'system',
            resolutionMethod: budgetUsed ? 'max_retries_exceeded' : 'manual_retry_failed',
            updatedAt: new Date(),
          },
          $inc: { retryCount: 1 },
        }
      );

      log('warn', `DLQ entry abandoned - ${budgetUsed ? 'max retries exceeded' : 'manual retry failed'}`, {
        dlqId,
        retryCount: newRetryCount,
        maxRetries: entry.maxRetries,
      });
    } else {
      // Schedule next retry
      const nextRetryAt = calculateNextRetry(newRetryCount, entry.retryStrategy);

      await db.collection('failed_deliveries').updateOne(
        { dlqId, orgId },
        {
          $set: {
            status: 'pending',
            nextRetryAt,
            manualRetryRequestedAt: null,
            updatedAt: new Date(),
          },
          $inc: { retryCount: 1 },
        }
      );

      log('info', 'DLQ retry failed, rescheduled', {
        dlqId,
        retryCount: newRetryCount,
        nextRetryAt,
      });
    }
  }
}

/**
 * Manual retry of a DLQ entry: make it due now, so the worker sends it next.
 * Refused while an earlier press is still queued or being sent, so two presses never send twice.
 * @param {string} dlqId - The DLQ entry ID
 * @param {number} orgId - Organization ID
 * @param {string} userId - User performing the retry
 * @returns {Promise<Object>} The queued DLQ entry
 */
async function manualRetryDLQ(dlqId, orgId, userId) {
  orgId = requireOrgId(orgId);
  const db = await getDbSafe();

  const entry = await getDLQEntry(dlqId, orgId);
  if (!entry) {
    throw new Error(`DLQ entry not found: ${dlqId}`);
  }

  if (entry.status === 'resolved') {
    throw new Error('Cannot retry already resolved entry');
  }

  if (entry.status === 'retrying') {
    throw new ConflictError('This entry is being sent now');
  }

  const now = new Date();
  const queued = {
    status: 'pending',
    nextRetryAt: now,
    manualRetryRequestedAt: now,
    manualRetryBy: userId,
    // No automatic retry was left (abandoned, or parked for a person): one attempt only.
    manualRetryOnce: entry.status === 'abandoned' || !entry.nextRetryAt,
    resolvedAt: null,
    resolvedBy: null,
    resolutionMethod: null,
    resolutionNotes: null,
    updatedAt: now,
  };
  // Only from the state just read: a second press, or the worker claiming it meanwhile, wins or loses here.
  const result = await db.collection('failed_deliveries').updateOne(
    { dlqId, orgId, status: entry.status, ...(entry.status === 'pending' ? { manualRetryRequestedAt: null } : {}) },
    { $set: queued }
  );
  if (result.matchedCount === 0) {
    throw new ConflictError('This retry is already queued or being sent');
  }

  log('info', 'Manual DLQ retry queued', { dlqId, userId, orgId });

  return { ...entry, ...queued };
}

/**
 * Abandon a DLQ entry
 * @param {string} dlqId - The DLQ entry ID
 * @param {number} orgId - Organization ID
 * @param {string} userId - User performing the action
 * @param {string} notes - Abandonment notes
 */
async function abandonDLQEntry(dlqId, orgId, userId, notes) {
  orgId = requireOrgId(orgId);
  const db = await getDbSafe();

  await db.collection('failed_deliveries').updateOne(
    { dlqId, orgId },
    {
      $set: {
        status: 'abandoned',
        resolvedAt: new Date(),
        resolvedBy: userId,
        resolutionMethod: 'manual_abandon',
        resolutionNotes: notes,
        updatedAt: new Date(),
      },
    }
  );

  log('info', 'DLQ entry abandoned manually', { dlqId, userId, notes });
}

/**
 * Get DLQ entries ready for retry
 * @param {number} limit - Maximum number of entries to return
 * @returns {Promise<Array>} DLQ entries ready for retry
 */
const DLQ_MAX_AGE_DAYS = 7; // auto-abandon entries older than this

async function getDLQEntriesForRetry(limit = 100) {
  const db = await getDbSafe();

  const now = new Date();
  const staleThreshold = new Date(now - DLQ_MAX_AGE_DAYS * 24 * 60 * 60 * 1000);

  await recoverExpiredRetries(db, now);

  // Auto-abandon entries that are older than DLQ_MAX_AGE_DAYS — bad creds or
  // persistent infra failures should not retry forever. One a person just queued is sent first.
  const staleResult = await db.collection('failed_deliveries').updateMany(
    { status: 'pending', createdAt: { $lt: staleThreshold }, manualRetryRequestedAt: null },
    {
      $set: {
        status: 'abandoned',
        resolvedAt: now,
        resolvedBy: 'system',
        resolutionMethod: 'auto_abandon',
        resolutionNotes: `Auto-abandoned: older than ${DLQ_MAX_AGE_DAYS} days`,
      },
    }
  );
  if (staleResult.modifiedCount > 0) {
    log('info', `DLQ auto-abandoned ${staleResult.modifiedCount} stale entries older than ${DLQ_MAX_AGE_DAYS} days`);
  }

  return await db
    .collection('failed_deliveries')
    .find({
      status: 'pending',
      nextRetryAt: { $lte: now },
    })
    .hint('status_next_retry_idx')
    .sort({ nextRetryAt: 1 })
    .limit(limit)
    .toArray();
}

/**
 * Get DLQ statistics
 * @param {number} orgId - Organization ID
 * @param {Object} filters - Filter options
 * @returns {Promise<Object>} Statistics object
 */
async function getDLQStats(orgId, filters = {}) {
  orgId = requireOrgId(orgId);
  const db = await getDbSafe();

  const matchStage = { orgId };

  if (filters.integrationConfigId) {
    matchStage.integrationConfigId = toObjectId(filters.integrationConfigId);
  }
  // The same filters as the list, so the counts and the rows agree.
  if (filters.direction) matchStage.direction = filters.direction;
  if (filters.errorCategory) Object.assign(matchStage, categoryQuery(filters.errorCategory));
  if (filters.startDate || filters.endDate) {
    matchStage.failedAt = {};
    if (filters.startDate) matchStage.failedAt.$gte = new Date(filters.startDate);
    if (filters.endDate) matchStage.failedAt.$lte = new Date(filters.endDate);
  }

  const stats = await db
    .collection('failed_deliveries')
    .aggregate(
      [
        { $match: matchStage },
        {
          $facet: {
            statusBreakdown: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
            categoryBreakdown: [{ $group: { _id: '$error.category', count: { $sum: 1 } } }, { $sort: { count: -1 } }],
            topErrors: [
              { $group: { _id: '$error.code', count: { $sum: 1 } } },
              { $sort: { count: -1 } },
              { $limit: 10 },
            ],
            retryStats: [
              {
                $group: {
                  _id: null,
                  avgRetries: { $avg: '$retryCount' },
                  maxRetries: { $max: '$retryCount' },
                },
              },
            ],
          },
        },
      ],
      { allowDiskUse: true, hint: 'org_failed_idx' }
    )
    .toArray();

  const result = stats[0];

  return {
    statusBreakdown: result.statusBreakdown.reduce((acc, item) => {
      acc[item._id] = item.count;
      return acc;
    }, {}),
    categoryBreakdown: result.categoryBreakdown,
    topErrors: result.topErrors,
    retryStats: result.retryStats[0] || { avgRetries: 0, maxRetries: 0 },
  };
}

/** Deliveries waiting in each organization's dead-letter queue: Map orgId -> count. */
async function countDlqBacklogByOrg() {
  const db = await getDbSafe();
  const rows = await db
    .collection('failed_deliveries')
    .aggregate([{ $match: { status: { $in: ['pending', 'retrying'] } } }, { $group: { _id: '$orgId', count: { $sum: 1 } } }])
    .toArray();
  return new Map(rows.filter((row) => row._id != null).map((row) => [Number(row._id), row.count]));
}

module.exports = {
  isPermanentFailure,
  countDlqBacklogByOrg,
  createDLQEntry,
  getDLQEntry,
  listDLQEntries,
  updateDLQEntry,
  deleteDLQEntry,
  DLQ_RETRY_LEASE_MS,
  claimDLQEntry,
  getNextDLQWakeAt,
  recordRetryAttempt,
  manualRetryDLQ,
  abandonDLQEntry,
  getDLQEntriesForRetry,
  getDLQStats,
  categorizeError,
  calculateNextRetry,
};
