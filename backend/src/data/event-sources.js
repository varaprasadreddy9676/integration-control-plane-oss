/**
 * Event Source Data Layer
 *
 * MongoDB operations for:
 *   - event_source_configs: per-org event source configuration
 *   - pending_events: queue for HTTP push events
 */

const mongodb = require('../mongodb');
const { log } = require('../logger');

const CONFIGS_COLLECTION = 'event_source_configs';
const PENDING_COLLECTION = 'pending_events';

function unwrapFindOneAndUpdateResult(result) {
  if (result && Object.prototype.hasOwnProperty.call(result, 'value')) {
    return result.value;
  }
  return result;
}

// ---------------------------------------------------------------------------
// event_source_configs
// ---------------------------------------------------------------------------

/**
 * List all active event source configs.
 * @returns {Promise<Array>}
 */
async function listActiveConfigs() {
  const db = await mongodb.getDbSafe();
  return db.collection(CONFIGS_COLLECTION).find({ isActive: true }).toArray();
}

/**
 * Get config for a specific org.
 * @param {number} orgId
 * @returns {Promise<Object|null>}
 */
async function getConfigForOrg(orgId) {
  const db = await mongodb.getDbSafe();
  return db.collection(CONFIGS_COLLECTION).findOne({ orgId, isActive: true });
}

/**
 * Upsert an event source config for an org.
 * @param {number} orgId
 * @param {Object} config - { type, config: {...} }
 * @returns {Promise<Object>}
 */
async function upsertConfig(orgId, { type, config: sourceConfig = {} }) {
  const db = await mongodb.getDbSafe();
  const now = new Date();
  const result = await db.collection(CONFIGS_COLLECTION).findOneAndUpdate(
    { orgId },
    {
      $set: { type, config: sourceConfig, isActive: true, updatedAt: now },
      $setOnInsert: { orgId, createdAt: now },
    },
    { upsert: true, returnDocument: 'after' }
  );
  return unwrapFindOneAndUpdateResult(result);
}

/**
 * Deactivate (soft-delete) an event source config for an org.
 * @param {number} orgId
 */
async function deactivateConfig(orgId) {
  const db = await mongodb.getDbSafe();
  await db.collection(CONFIGS_COLLECTION).updateOne({ orgId }, { $set: { isActive: false, updatedAt: new Date() } });
}

// ---------------------------------------------------------------------------
// pending_events  (HTTP Push queue)
// ---------------------------------------------------------------------------

/**
 * Enqueue a push event.
 * @param {Object} event - { orgId, eventType, payload, source }
 * @returns {Promise<string>} eventId
 */
async function enqueuePushEvent(event) {
  const db = await mongodb.getDbSafe();
  const doc = {
    orgId: event.orgId,
    eventId: event.eventId,
    event_type: event.eventType,
    payload: event.payload,
    source: event.source || 'http_push',
    status: 'pending',
    attempts: 0,
    availableAt: new Date(),
    createdAt: new Date(),
    ...(event.idempotencyKey ? { idempotencyKey: String(event.idempotencyKey).slice(0, 200), idempotencyFingerprint: event.idempotencyFingerprint } : {}),
  };
  const result = await db.collection(PENDING_COLLECTION).insertOne(doc);
  log('debug', 'Enqueued push event', { eventId: event.eventId, orgId: event.orgId });
  return result.insertedId.toString();
}

async function findPushEventByIdempotencyKey(orgId, idempotencyKey) {
  if (!orgId || !idempotencyKey) return null;
  const db = await mongodb.getDbSafe();
  return db.collection(PENDING_COLLECTION).findOne(
    { orgId, idempotencyKey: String(idempotencyKey).slice(0, 200) },
    { projection: { eventId: 1, idempotencyFingerprint: 1 } }
  );
}

/**
 * Claim a batch of pending events for an org (atomic).
 * Marks claimed events as 'processing' to prevent double-processing.
 * @param {number} orgId
 * @param {number} batchSize
 * @returns {Promise<Array>}
 */
async function claimPendingEvents(orgId, batchSize = 10) {
  const db = await mongodb.getDbSafe();
  const now = new Date();
  const claimed = [];

  // Claim one at a time to avoid race conditions without transactions
  for (let i = 0; i < batchSize; i++) {
    const result = await db
      .collection(PENDING_COLLECTION)
      .findOneAndUpdate(
        {
          orgId,
          status: 'pending',
          $or: [{ availableAt: { $lte: now } }, { availableAt: { $exists: false } }],
        },
        {
          $set: { status: 'processing', claimedAt: now },
          $inc: { attempts: 1 },
        },
        { sort: { createdAt: 1 }, returnDocument: 'after', writeConcern: { w: 'majority' } }
      );
    const doc = unwrapFindOneAndUpdateResult(result);
    if (!doc) break;
    claimed.push(doc);
  }

  return claimed;
}

/**
 * Mark a pending event as done.
 * @param {import('mongodb').ObjectId|string} id - MongoDB _id
 */
async function markPendingEventDone(id) {
  const db = await mongodb.getDbSafe();
  await db
    .collection(PENDING_COLLECTION)
    .updateOne({ _id: mongodb.toObjectId(id) }, { $set: { status: 'done', completedAt: new Date() } }, { writeConcern: { w: 'majority' } });
}

async function renewPendingEventClaim(id) {
  const db = await mongodb.getDbSafe();
  return db.collection(PENDING_COLLECTION).updateOne(
    { _id: mongodb.toObjectId(id), status: 'processing' },
    { $set: { claimedAt: new Date() } },
    { writeConcern: { w: 'majority' } }
  );
}

/**
 * Mark a pending event as failed (so it can be retried or inspected).
 * @param {import('mongodb').ObjectId|string} id
 * @param {string} errorMessage
 */
async function markPendingEventFailed(id, errorMessage) {
  const db = await mongodb.getDbSafe();
  await db
    .collection(PENDING_COLLECTION)
    .updateOne({ _id: mongodb.toObjectId(id) }, { $set: { status: 'failed', failedAt: new Date(), errorMessage } });
}

/**
 * Return a claimed event to the queue after a delay.
 * @param {import('mongodb').ObjectId|string} id
 * @param {number} retryDelayMs
 * @param {string} errorMessage
 */
async function requeuePendingEvent(id, retryDelayMs, errorMessage, settledIntegrations = null) {
  const db = await mongodb.getDbSafe();
  const availableAt = new Date(Date.now() + Math.max(1, Number(retryDelayMs) || 1));
  await db.collection(PENDING_COLLECTION).updateOne(
    { _id: mongodb.toObjectId(id) },
    {
      $set: {
        status: 'pending',
        availableAt,
        lastError: String(errorMessage || 'Event processing failed').slice(0, 2000),
        lastFailedAt: new Date(),
        // Integrations already done with this event: the next attempt leaves them out.
        ...(settledIntegrations ? { settledIntegrations } : {}),
      },
      $unset: { claimedAt: '' },
    }
  );
}

/**
 * Reset stale 'processing' events back to 'pending' (crash recovery).
 * Events stuck in 'processing' for > staleAfterMs are reset.
 * @param {number} staleAfterMs - default 5 minutes
 */
async function resetStalePendingEvents(staleAfterMs = 5 * 60 * 1000, orgId = null) {
  const db = await mongodb.getDbSafe();
  const staleThreshold = new Date(Date.now() - staleAfterMs);
  const result = await db
    .collection(PENDING_COLLECTION)
    .updateMany(
      {
        status: 'processing',
        claimedAt: { $lt: staleThreshold },
        ...(orgId === null || orgId === undefined ? {} : { orgId }),
      },
      {
        $set: { status: 'pending', availableAt: new Date() },
        $unset: { claimedAt: '' },
      }
    );
  if (result.modifiedCount > 0) {
    log('info', 'Reset stale pending events', { count: result.modifiedCount });
  }
  return result.modifiedCount;
}

async function getNextPendingEventWakeAt(orgId, staleAfterMs = 5 * 60 * 1000) {
  const db = await mongodb.getDbSafe();
  const now = new Date();
  const orgFilter = orgId === null || orgId === undefined ? {} : { orgId };
  const [pending, processing] = await Promise.all([
    db.collection(PENDING_COLLECTION).find({ ...orgFilter, status: 'pending' }).sort({ availableAt: 1 }).limit(1).next(),
    db.collection(PENDING_COLLECTION).find({ ...orgFilter, status: 'processing' }).sort({ claimedAt: 1 }).limit(1).next(),
  ]);
  const candidates = [];
  if (pending) candidates.push(pending.availableAt || now);
  if (processing?.claimedAt) candidates.push(new Date(processing.claimedAt.getTime() + staleAfterMs));
  return candidates.length ? new Date(Math.min(...candidates.map((date) => date.getTime()))) : null;
}

module.exports = {
  // event_source_configs
  listActiveConfigs,
  getConfigForOrg,
  upsertConfig,
  deactivateConfig,

  // pending_events
  enqueuePushEvent,
  findPushEventByIdempotencyKey,
  claimPendingEvents,
  markPendingEventDone,
  renewPendingEventClaim,
  markPendingEventFailed,
  requeuePendingEvent,
  resetStalePendingEvents,
  getNextPendingEventWakeAt,
};
