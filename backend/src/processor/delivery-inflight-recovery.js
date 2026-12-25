'use strict';

const DEFAULT_STALE_AFTER_MS = 120_000;

/** Atomically make abandoned outbound attempts eligible for the existing retry worker. */
async function recoverStaleInFlightDeliveries(db, options = {}) {
  const now = options.now || new Date();
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const limit = options.limit ?? 100;
  const leaseExpiryFilter = Object.prototype.hasOwnProperty.call(options, 'now')
    ? { deliveryLeaseUntil: { $lte: now } }
    // A missing lease sorts before every date: without the type check, rows that never had one fill the batch.
    : { deliveryLeaseUntil: { $type: 'date' }, $expr: { $lte: ['$deliveryLeaseUntil', '$$NOW'] } };
  const staleBefore = new Date(now.getTime() - staleAfterMs);
  const logs = db.collection('execution_logs');
  const candidates = await logs.find({
    direction: 'OUTBOUND',
    status: { $in: ['PENDING', 'PROCESSING', 'QUEUED', 'pending', 'queued'] },
    $or: [
      leaseExpiryFilter,
      {
        $and: [
          { $or: [{ deliveryLeaseUntil: { $exists: false } }, { deliveryLeaseUntil: null }] },
          { $or: [{ startedAt: { $lte: staleBefore } }, { startedAt: { $exists: false }, createdAt: { $lte: staleBefore } }] },
          { $or: [{ errorMessage: null }, { errorMessage: '' }] },
        ],
      },
    ],
  }).sort({ startedAt: 1, _id: 1 }).limit(limit).toArray();

  let recovered = 0;
  for (const candidate of candidates) {
    const retryDelayMs = Math.min(10 * 2 ** Math.max(0, (Number(candidate.attemptCount) || 1) - 1), 240) * 1000;
    let leaseExpired;
    if (candidate.deliveryLeaseUntil) {
      leaseExpired = leaseExpiryFilter;
    } else {
      let requestTimeoutMs = 0;
      if (candidate.integrationConfigId) {
        const rawId = candidate.integrationConfigId;
        const integration = await db.collection('integration_configs').findOne({
          $or: [{ _id: rawId }, ...(typeof rawId === 'string' && /^[a-f\d]{24}$/i.test(rawId) ? [{ _id: require('../mongodb').toObjectId(rawId) }] : [])],
        });
        requestTimeoutMs = Number(integration?.timeoutMs) || 0;
      }
      const legacyStaleBefore = new Date(now.getTime() - Math.max(staleAfterMs, requestTimeoutMs + 30_000));
      const legacyStartedAt = candidate.startedAt || candidate.createdAt;
      if (!legacyStartedAt || legacyStartedAt > legacyStaleBefore) continue;
      leaseExpired = {
        $and: [
          { $or: [{ deliveryLeaseUntil: { $exists: false } }, { deliveryLeaseUntil: null }] },
          candidate.startedAt
            ? { startedAt: { $lte: legacyStaleBefore } }
            : { startedAt: { $exists: false }, createdAt: { $lte: legacyStaleBefore } },
          { $or: [{ errorMessage: null }, { errorMessage: '' }] },
        ],
      };
    }
    const result = await logs.updateOne({
      _id: candidate._id,
      status: candidate.status,
      direction: 'OUTBOUND',
      ...leaseExpired,
    }, {
      $set: {
        status: 'RETRYING',
        shouldRetry: true,
        recoveryReason: 'Delivery worker lease expired before the attempt was finalized; queued for retry with the original delivery identity.',
        errorCategory: 'WORKER_INTERRUPTED',
        errorMessage: 'Delivery worker lease expired before the attempt was finalized.',
        lastAttemptAt: new Date(now.getTime() - retryDelayMs),
        updatedAt: now,
      },
      $unset: { deliveryLeaseOwner: '', deliveryLeaseUntil: '' },
    }, { writeConcern: { w: 'majority' } });
    if (result.matchedCount === 1) recovered += 1;
  }
  return { examined: candidates.length, recovered };
}

module.exports = { DEFAULT_STALE_AFTER_MS, recoverStaleInFlightDeliveries };
