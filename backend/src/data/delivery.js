'use strict';
const { retryDelaySeconds } = require('../utils/retry-config');
const { log, logError } = require('../logger');
const mongodb = require('../mongodb');
const { useMongo, fallbackDisabledError } = require('./helpers');
const { applyCursorHint } = require('../utils/index-hints');
const { parsePositiveInt } = require('../utils/org-context');
const { uuidv4 } = require('../utils/runtime');
const config = require('../config');

function fairRetryOrder(logs) {
  const queues = new Map();
  for (const logDoc of logs) {
    const tenant = String(logDoc.orgId ?? logDoc.orgUnitRid ?? logDoc.integrationConfigId ?? logDoc._id);
    if (!queues.has(tenant)) queues.set(tenant, []);
    queues.get(tenant).push(logDoc);
  }
  const ordered = [];
  let remaining = true;
  while (remaining) {
    remaining = false;
    for (const queue of queues.values()) {
      const candidate = queue.shift();
      if (candidate) {
        ordered.push(candidate);
        remaining = true;
      }
    }
  }
  return ordered;
}

// New functions for retry logic
async function getFailedLogsForRetry(batchSize = 3) {
  try {
    if (useMongo()) {
      const db = await mongodb.getDbSafe();
      const now = new Date();
      const leaseMs = Number(config.worker?.inFlightRecoveryAfterMs) || 120_000;
      const logs = await applyCursorHint(
        db.collection('execution_logs').find({
          status: { $in: ['RETRYING', 'FAILED'] },
          shouldRetry: true,
          triggerType: { $nin: ['SCHEDULE', 'SCHEDULED'] },
        }),
        'retry_claim_scan_idx'
      )
        .sort({ lastAttemptAt: 1, _id: 1 })
        .limit(Math.min(1000, Math.max(batchSize * 4, batchSize * 16)))
        .toArray();

      if (logs.length === 0) return [];
      const fairLogs = fairRetryOrder(logs);

      // Batch-fetch all required integrations in a single query — avoids N+1
      const { mapLogFromMongo } = require('./helpers');
      const integrationIds = [...new Set(logs.map((l) => l.integrationConfigId).filter(Boolean))];
      const integrationDocs = await db
        .collection('integration_configs')
        .find(
          { _id: { $in: integrationIds.map((id) => mongodb.toObjectId(id) || id) } },
          { projection: { _id: 1, retryCount: 1, retryDelaySeconds: 1, timeoutMs: 1 } }
        )
        .toArray();
      const integrationMap = new Map(integrationDocs.map((doc) => [doc._id.toString(), doc]));
      const claimed = [];
      for (const logDoc of fairLogs) {
        if (claimed.length >= batchSize) break;
        const priorAttemptCount = Number(logDoc.attemptCount) || 0;
        const integration = integrationMap.get(String(logDoc.integrationConfigId || ''));
        const delaySeconds = retryDelaySeconds(priorAttemptCount, integration);
        const lastAttempt = logDoc.lastAttemptAt || logDoc.updatedAt || logDoc.createdAt;
        if (lastAttempt && Date.now() < new Date(lastAttempt).getTime() + delaySeconds * 1000) continue;
        const owner = `${process.pid}:${uuidv4()}`;
        const attemptCount = priorAttemptCount;
        const deliveryLeaseMs = Math.max(leaseMs, (Number(integration?.timeoutMs) || 0) + 30_000);
        // Claim and charge the attempt in one conditional write before any network call.
        const result = await db.collection('execution_logs').updateOne({
          _id: logDoc._id,
          status: logDoc.status,
          shouldRetry: true,
          attemptCount: logDoc.attemptCount,
        }, {
          $set: {
            status: 'PROCESSING',
            shouldRetry: false,
            attemptCount: attemptCount + 1,
            lastAttemptAt: now,
            deliveryLeaseOwner: owner,
            deliveryLeaseUntil: new Date(now.getTime() + deliveryLeaseMs),
            updatedAt: now,
          },
        }, { writeConcern: { w: 'majority' } });
        if (result.matchedCount !== 1) continue;
        claimed.push({ ...mapLogFromMongo({ ...logDoc, status: 'PROCESSING', attemptCount: attemptCount + 1, lastAttemptAt: now }), deliveryLeaseOwner: owner, deliveryLeaseMs });
      }
      return claimed;
    }
    return fallbackDisabledError('getFailedLogsForRetry:fallback');
  } catch (err) {
    logError(err, { scope: 'getFailedLogsForRetry' });
    throw err;
  }
}

async function renewRetryLease(logId, owner, leaseMs = 120_000) {
  const db = await mongodb.getDbSafe();
  const result = await db.collection('execution_logs').updateOne({
    _id: mongodb.toObjectId(logId) || logId,
    status: 'PROCESSING',
    deliveryLeaseOwner: owner,
  }, { $set: { deliveryLeaseUntil: new Date(Date.now() + leaseMs), updatedAt: new Date() } }, { writeConcern: { w: 'majority' } });
  return result.matchedCount === 1;
}

async function releaseRetryLease(logId, owner) {
  const db = await mongodb.getDbSafe();
  const collection = db.collection('execution_logs');
  const result = await collection.updateOne({
    _id: mongodb.toObjectId(logId) || logId,
    status: 'PROCESSING',
    deliveryLeaseOwner: owner,
  }, {
    $set: { status: 'RETRYING', shouldRetry: true, lastAttemptAt: new Date(), updatedAt: new Date() },
    $unset: { deliveryLeaseOwner: '', deliveryLeaseUntil: '' },
  }, { writeConcern: { w: 'majority' } });
  if (result.matchedCount === 0) {
    await collection.updateOne({ _id: mongodb.toObjectId(logId) || logId, deliveryLeaseOwner: owner }, {
      $unset: { deliveryLeaseOwner: '', deliveryLeaseUntil: '' }, $set: { updatedAt: new Date() },
    }, { writeConcern: { w: 'majority' } });
  }
}

async function deferRetryLease(logId, owner, reason) {
  const db = await mongodb.getDbSafe();
  const result = await db.collection('execution_logs').updateOne({
    _id: mongodb.toObjectId(logId) || logId,
    status: 'PROCESSING',
    deliveryLeaseOwner: owner,
  }, {
    $set: { status: 'RETRYING', shouldRetry: false, errorMessage: reason, lastAttemptAt: new Date(), updatedAt: new Date() },
    $unset: { deliveryLeaseOwner: '', deliveryLeaseUntil: '' },
  }, { writeConcern: { w: 'majority' } });
  return result.matchedCount === 1;
}

/**
 * A delivery whose destination can no longer be identified (it was removed, or an
 * old record cannot be matched safely): stop automatic retries and leave the reason
 * where people see it. The status stays as it was, so it can still be replayed once
 * someone has checked where it should go.
 */
async function markDestinationNeedsReview(logId, reason) {
  try {
    if (useMongo()) {
      const db = await mongodb.getDbSafe();
      await db.collection('execution_logs').updateOne(
        { _id: mongodb.toObjectId(logId) },
        {
          $set: {
            shouldRetry: false,
            destinationReview: { required: true, reason, at: new Date() },
            updatedAt: new Date(),
          },
          $unset: { deliveryLeaseOwner: '', deliveryLeaseUntil: '' },
        }
      );
    } else {
      return fallbackDisabledError('markDestinationNeedsReview:fallback');
    }
    log('info', 'Delivery marked for destination review', { logId, reason });
  } catch (err) {
    logError(err, { scope: 'markDestinationNeedsReview', logId });
    throw err;
  }
}

/**
 * A replay that sent the request and lost the answer: the partner may or may not have the message.
 * Stop automatic retries until someone has checked the partner (status unchanged, so it can still
 * be replayed deliberately after the check).
 */
async function markOutcomeUnknown(logId, reason = 'Check partner status') {
  try {
    if (useMongo()) {
      const db = await mongodb.getDbSafe();
      await db.collection('execution_logs').updateOne(
        { _id: mongodb.toObjectId(logId) },
        {
          $set: { shouldRetry: false, outcomeUnknown: { at: new Date(), reason }, updatedAt: new Date() },
          $unset: { deliveryLeaseOwner: '', deliveryLeaseUntil: '' },
        }
      );
    } else {
      return fallbackDisabledError('markOutcomeUnknown:fallback');
    }
    log('info', 'Delivery marked as outcome unknown', { logId, reason });
  } catch (err) {
    logError(err, { scope: 'markOutcomeUnknown', logId });
    throw err;
  }
}

async function markLogAsAbandoned(logId) {
  try {
    if (useMongo()) {
      const db = await mongodb.getDbSafe();
      await db
        .collection('execution_logs')
        .updateOne(
          { _id: mongodb.toObjectId(logId) },
          { $set: { status: 'ABANDONED', shouldRetry: false, updatedAt: new Date() } }
        );
    } else {
      return fallbackDisabledError('markLogAsAbandoned:fallback');
    }
    log('info', 'Log marked as abandoned', { logId });
  } catch (err) {
    logError(err, { scope: 'markLogAsAbandoned', logId });
    throw err;
  }
}

// Simple data cleanup function
async function cleanupOldData() {
  try {
    if (useMongo()) {
      // MongoDB handles cleanup automatically with TTL indexes
      // execution_logs: 90 days (7776000 seconds)
      // processed_events: 1 hour (3600 seconds)
      log('info', 'Data cleanup handled by MongoDB TTL indexes');
      return;
    }
    return fallbackDisabledError('cleanupOldData:fallback');
  } catch (err) {
    logError(err, { scope: 'cleanupOldData' });
    throw err;
  }
}

// Cleanup stuck RETRYING logs that are older than the retry window
async function cleanupStuckRetryingLogs(orgId, hoursThreshold = 4) {
  try {
    orgId = parsePositiveInt(orgId);
    if (!orgId) throw new Error('orgId is required to clean up stuck logs');
    if (useMongo()) {
      const db = await mongodb.getDbSafe();
      const thresholdTime = new Date(Date.now() - hoursThreshold * 60 * 60 * 1000);

      // Find logs stuck in RETRYING status beyond the retry window
      const result = await db.collection('execution_logs').updateMany(
        {
          orgId,
          status: 'RETRYING',
          $or: [
            // Old logs with lastAttemptAt field
            { lastAttemptAt: { $lt: thresholdTime } },
            // Legacy logs without lastAttemptAt but with updatedAt
            { lastAttemptAt: { $exists: false }, updatedAt: { $lt: thresholdTime } },
            // Very old logs without either field
            { lastAttemptAt: { $exists: false }, updatedAt: { $exists: false }, createdAt: { $lt: thresholdTime } },
          ],
        },
        {
          $set: {
            status: 'ABANDONED',
            shouldRetry: false,
            errorMessage: `Exceeded ${hoursThreshold}-hour retry window - automatically abandoned`,
            updatedAt: new Date(),
          },
        }
      );

      log('info', 'Cleaned up stuck RETRYING logs', {
        hoursThreshold,
        logsUpdated: result.modifiedCount,
      });

      return {
        success: true,
        logsUpdated: result.modifiedCount,
        hoursThreshold,
      };
    }
    return fallbackDisabledError('cleanupStuckRetryingLogs:fallback');
  } catch (err) {
    logError(err, { scope: 'cleanupStuckRetryingLogs' });
    throw err;
  }
}

/**
 * Check circuit breaker state for a integration
 * @param {string} integrationId - Integration configuration ID
 * @returns {Promise<{isOpen: boolean, state: string, reason: string}>}
 */
async function checkCircuitState(integrationId) {
  if (!useMongo()) {
    return { isOpen: false, state: 'CLOSED', reason: null };
  }

  try {
    const db = await mongodb.getDbSafe();
    const integration = await db.collection('integration_configs').findOne({ _id: mongodb.toObjectId(integrationId) });

    if (!integration) {
      return { isOpen: false, state: 'CLOSED', reason: 'Integration not found' };
    }

    // Allow per-integration circuit breaker opt-out
    if (integration.circuitBreakerEnabled === false) {
      return { isOpen: false, state: 'CLOSED', reason: null };
    }

    const circuitState = integration.circuitState || 'CLOSED';
    const consecutiveFailures = integration.consecutiveFailures || 0;
    const circuitBreakerThreshold = integration.circuitBreakerThreshold ?? 10;
    const circuitRecoveryTimeMs = integration.circuitRecoveryTimeMs ?? 5 * 60 * 1000; // 5 minutes
    const circuitOpenedAt = integration.circuitOpenedAt;

    // If circuit is OPEN, check if recovery time has passed
    if (circuitState === 'OPEN' && circuitOpenedAt) {
      const now = new Date();
      const timeSinceOpen = now - new Date(circuitOpenedAt);

      if (timeSinceOpen >= circuitRecoveryTimeMs) {
        // Try HALF_OPEN - allow one test request
        await db.collection('integration_configs').updateOne(
          { _id: mongodb.toObjectId(integrationId) },
          {
            $set: {
              circuitState: 'HALF_OPEN',
              updatedAt: now,
            },
          }
        );
        log('info', 'Circuit breaker moved to HALF_OPEN', {
          integrationId,
          integrationName: integration.name,
          timeSinceOpen: `${Math.round(timeSinceOpen / 1000)}s`,
        });
        return { isOpen: false, state: 'HALF_OPEN', reason: 'Testing recovery' };
      }

      const lastError = integration.lastCircuitError ? ` Last error: ${integration.lastCircuitError}.` : '';
      return {
        isOpen: true,
        state: 'OPEN',
        reason: `Circuit open after ${consecutiveFailures} consecutive failures.${lastError} Retry in ${Math.round((circuitRecoveryTimeMs - timeSinceOpen) / 1000)}s`,
        lastCircuitError: integration.lastCircuitError || null,
        retryAt: new Date(new Date(circuitOpenedAt).getTime() + circuitRecoveryTimeMs),
      };
    }

    // Circuit is CLOSED or HALF_OPEN - allow delivery
    return { isOpen: false, state: circuitState, reason: null };
  } catch (err) {
    logError(err, { scope: 'checkCircuitState', integrationId });
    // On error, allow delivery (fail open)
    return { isOpen: false, state: 'UNKNOWN', reason: 'Circuit check failed' };
  }
}

/**
 * Record successful delivery - reset circuit breaker
 * @param {string} integrationId - Integration configuration ID
 * @param {Object} options
 * @param {boolean} options.trackOutcome - false when nothing was delivered (skipped) or this is only one action of
 *   several: the circuit is reset, but the integration is not reported as working again
 */
async function recordDeliverySuccess(integrationId, { trackOutcome = true } = {}) {
  if (!useMongo()) return;

  try {
    const db = await mongodb.getDbSafe();
    const now = new Date();

    await db.collection('integration_configs').updateOne(
      { _id: mongodb.toObjectId(integrationId) },
      {
        $set: {
          circuitState: 'CLOSED',
          consecutiveFailures: 0,
          lastSuccessAt: now,
          circuitOpenedAt: null,
          updatedAt: now,
          ...(trackOutcome ? { failuresInARow: 0, failingSince: null, lastFailureMessage: null } : {}),
        },
      }
    );

    log('debug', 'Circuit breaker reset to CLOSED', { integrationId });
  } catch (err) {
    logError(err, { scope: 'recordDeliverySuccess', integrationId });
  }
}

async function resetCircuitState(integrationId, options = {}) {
  if (!useMongo()) {
    return {
      integrationId,
      before: { state: 'UNKNOWN' },
      after: { state: 'CLOSED', consecutiveFailures: 0 },
      modifiedCount: 0,
    };
  }

  const db = await mongodb.getDbSafe();
  const objectId = mongodb.toObjectId(integrationId);
  const integration = await db.collection('integration_configs').findOne({ _id: objectId });
  if (!integration) return null;

  const now = new Date();
  const before = {
    state: integration.circuitState || 'CLOSED',
    consecutiveFailures: integration.consecutiveFailures || 0,
    circuitOpenedAt: integration.circuitOpenedAt || null,
    lastCircuitError: integration.lastCircuitError || null,
  };

  const result = await db.collection('integration_configs').updateOne(
    { _id: objectId },
    {
      $set: {
        circuitState: 'CLOSED',
        consecutiveFailures: 0,
        circuitOpenedAt: null,
        lastCircuitError: null,
        updatedAt: now,
        circuitResetAt: now,
        circuitResetBy: options.userId || options.actor || null,
        circuitResetReason: options.reason || null,
      },
    }
  );

  return {
    integrationId,
    before,
    after: {
      state: 'CLOSED',
      consecutiveFailures: 0,
      circuitOpenedAt: null,
      lastCircuitError: null,
    },
    modifiedCount: result.modifiedCount || 0,
  };
}

/**
 * Record failed delivery - increment circuit breaker counter
 * @param {string} integrationId - Integration configuration ID
 * @param {Object} options - Options for failure recording
 * @param {boolean} options.shouldTripCircuit - Whether this failure should count toward circuit breaker (default: true for backward compatibility)
 * @param {boolean} options.trackOutcome - false for one action of several; the integration's failure is then recorded once for all
 */
async function recordDeliveryFailure(integrationId, options = {}) {
  if (!useMongo()) return;

  const { shouldTripCircuit = true, lastErrorMessage, trackOutcome = true } = options;
  // Every failed delivery counts for the failure alert (services/delivery-failure-health.js), whatever its cause.
  const outcome = {
    ...(trackOutcome
      ? {
          failuresInARow: { $add: [{ $ifNull: ['$failuresInARow', 0] }, 1] },
          failingSince: { $ifNull: ['$failingSince', '$$NOW'] },
        }
      : {}),
    ...(lastErrorMessage ? { lastFailureMessage: { $literal: String(lastErrorMessage).slice(0, 500) } } : {}),
  };

  // If this is a business logic failure (validation, transformation, 4xx), don't trip circuit breaker
  if (!shouldTripCircuit) {
    log('debug', 'Failure recorded but not counting toward circuit breaker (business logic failure)', {
      integrationId,
    });
    if (Object.keys(outcome).length === 0) return;
    try {
      const db = await mongodb.getDbSafe();
      await db.collection('integration_configs').updateOne({ _id: mongodb.toObjectId(integrationId) }, [{ $set: outcome }]);
    } catch (err) {
      logError(err, { scope: 'recordDeliveryFailure', integrationId });
    }
    return;
  }

  try {
    const db = await mongodb.getDbSafe();
    const now = new Date();

    // Single atomic aggregation-pipeline update (MongoDB 4.2+).
    // Computes the new failure count AND decides whether to open the circuit
    // in one write, eliminating the race where a concurrent recordDeliverySuccess
    // could reset the counter between two separate writes.
    const newCount = { $add: [{ $ifNull: ['$consecutiveFailures', 0] }, 1] };
    const threshold = { $ifNull: ['$circuitBreakerThreshold', 10] };
    const shouldOpen = {
      $or: [
        // HALF_OPEN → always reopen on failure
        { $eq: ['$circuitState', 'HALF_OPEN'] },
        // CLOSED → open if threshold reached
        {
          $and: [{ $eq: [{ $ifNull: ['$circuitState', 'CLOSED'] }, 'CLOSED'] }, { $gte: [newCount, threshold] }],
        },
      ],
    };

    const updated = await db.collection('integration_configs').findOneAndUpdate(
      { _id: mongodb.toObjectId(integrationId) },
      [
        {
          $set: {
            consecutiveFailures: newCount,
            lastFailureAt: now,
            updatedAt: now,
            lastCircuitError: lastErrorMessage
              ? { $substr: [{ $toString: String(lastErrorMessage) }, 0, 500] }
              : '$lastCircuitError',
            circuitState: {
              $switch: {
                branches: [
                  { case: { $eq: ['$circuitState', 'HALF_OPEN'] }, then: 'OPEN' },
                  {
                    case: {
                      $and: [{ $eq: [{ $ifNull: ['$circuitState', 'CLOSED'] }, 'CLOSED'] }, { $gte: [newCount, threshold] }],
                    },
                    then: 'OPEN',
                  },
                ],
                default: '$circuitState',
              },
            },
            circuitOpenedAt: {
              $cond: [shouldOpen, now, '$circuitOpenedAt'],
            },
            ...outcome,
          },
        },
      ],
      { returnDocument: 'after' }
    );

    if (!updated) return;

    log('debug', 'Circuit breaker failure recorded', {
      integrationId,
      integrationName: updated.name,
      consecutiveFailures: updated.consecutiveFailures,
      circuitState: updated.circuitState,
    });
  } catch (err) {
    logError(err, { scope: 'recordDeliveryFailure', integrationId });
  }
}

/**
 * Active outbound integrations for the delivery-failure watcher (services/delivery-failure-health.js):
 * every one whose last delivery failed, plus those with an open alert so it can see them recover.
 * An id with an open alert that is absent from the result was deactivated or deleted.
 * Throws when the database cannot be read, so the watcher never takes that for "nothing is failing".
 *
 * @param {string[]} alertedIds integrations with an open alert
 */
async function listFailingOrAlertedIntegrations(alertedIds = []) {
  if (!useMongo()) return fallbackDisabledError('listFailingOrAlertedIntegrations:fallback');
  const db = await mongodb.getDbSafe();
  const alertedObjectIds = alertedIds.map((id) => mongodb.toObjectId(id)).filter(Boolean);
  const docs = await db
    .collection('integration_configs')
    .find(
      {
        direction: 'OUTBOUND',
        isActive: true,
        $or: [{ failuresInARow: { $gt: 0 } }, ...(alertedObjectIds.length ? [{ _id: { $in: alertedObjectIds } }] : [])],
      },
      { projection: { name: 1, orgId: 1, failuresInARow: 1, failingSince: 1, lastFailureMessage: 1 } }
    )
    .toArray();

  return docs.map((doc) => ({
    id: doc._id.toString(),
    orgId: doc.orgId,
    name: doc.name,
    failuresInARow: doc.failuresInARow || 0,
    failingSince: doc.failingSince || null,
    lastFailureMessage: doc.lastFailureMessage || null,
  }));
}

module.exports = {
  getFailedLogsForRetry,
  fairRetryOrder,
  renewRetryLease,
  releaseRetryLease,
  deferRetryLease,
  markLogAsAbandoned,
  markDestinationNeedsReview,
  markOutcomeUnknown,
  cleanupOldData,
  cleanupStuckRetryingLogs,
  checkCircuitState,
  resetCircuitState,
  recordDeliverySuccess,
  recordDeliveryFailure,
  listFailingOrAlertedIntegrations,
};
