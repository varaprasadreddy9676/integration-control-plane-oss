'use strict';

/**
 * Gateway-owned duplicate protection: one record per (org, integration, action,
 * delivery key). A send claims the record before it goes out and marks it SENT
 * when the destination accepts it, so a retry, a restart or a second worker can
 * never send the same event to the same destination twice, whether or not the
 * destination honours Idempotency-Key.
 *
 * States:
 *   CLAIMED  a worker is sending now; the claim expires at leaseUntil so a
 *            crashed worker does not block the event for ever
 *   SENT     the destination accepted it; later sends are skipped
 * A failed send deletes its claim, so the normal retry can claim again.
 */

const mongodb = require('../mongodb');
const { log } = require('../logger');

const COLLECTION = 'delivery_keys';
const DEFAULT_LEASE_MS = 10 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 30;

function buildDeliveryKey({ orgId, integrationId, actionIndex, idempotencyKey }) {
  if (orgId == null || !integrationId || !idempotencyKey) return null;
  const action = actionIndex != null && Number.isFinite(Number(actionIndex)) ? Number(actionIndex) : 'single';
  return `${orgId}:${integrationId}:${action}:${idempotencyKey}`;
}

/**
 * Claim the right to send. Returns
 *   { claimed: true, token }                    go ahead and send
 *   { claimed: false, reason: 'ALREADY_SENT', logId }
 *   { claimed: false, reason: 'IN_PROGRESS' }   another worker holds a live claim
 */
async function claimDelivery(key, { leaseMs = DEFAULT_LEASE_MS, retentionDays = DEFAULT_RETENTION_DAYS, now = new Date() } = {}) {
  const db = await mongodb.getDbSafe();
  const col = db.collection(COLLECTION);
  const token = `${process.pid}-${now.getTime()}-${Math.random().toString(36).slice(2, 10)}`;
  const leaseUntil = new Date(now.getTime() + leaseMs);
  const expireAt = new Date(now.getTime() + retentionDays * 24 * 60 * 60 * 1000);
  try {
    await col.insertOne({ _id: key, state: 'CLAIMED', token, claimedAt: now, leaseUntil, expireAt });
    return { claimed: true, token };
  } catch (error) {
    if (error && error.code !== 11000) throw error;
  }
  // Someone has it. Take over only a claim whose worker went away.
  const takeover = await col.findOneAndUpdate(
    { _id: key, state: 'CLAIMED', leaseUntil: { $lte: now } },
    { $set: { token, claimedAt: now, leaseUntil, expireAt }, $inc: { takeovers: 1 } },
    { returnDocument: 'after' }
  );
  const taken = takeover && (takeover.value !== undefined ? takeover.value : takeover);
  if (taken && taken.token === token) {
    log('warn', 'Delivery claim taken over from a worker that did not finish', { key });
    return { claimed: true, token, takenOver: true };
  }
  const existing = await col.findOne({ _id: key });
  if (existing && existing.state === 'SENT') return { claimed: false, reason: 'ALREADY_SENT', logId: existing.logId || null };
  if (!existing) return claimDelivery(key, { leaseMs, retentionDays, now }); // released between our two reads
  return { claimed: false, reason: 'IN_PROGRESS' };
}

async function markDeliverySent(key, token, { logId = null, now = new Date() } = {}) {
  const db = await mongodb.getDbSafe();
  await db.collection(COLLECTION).updateOne(
    { _id: key, token },
    { $set: { state: 'SENT', sentAt: now, logId: logId ? String(logId) : null }, $unset: { leaseUntil: '' } }
  );
}

async function releaseDelivery(key, token) {
  const db = await mongodb.getDbSafe();
  await db.collection(COLLECTION).deleteOne({ _id: key, token, state: 'CLAIMED' });
}

module.exports = {
  COLLECTION,
  buildDeliveryKey,
  claimDelivery,
  markDeliverySent,
  releaseDelivery,
};
