'use strict';

const crypto = require('crypto');
const mongodb = require('../mongodb');
const COLLECTION = 'integration_held_events';
const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

const DAY_MS = 24 * 3600 * 1000;
const KEEP_RECORD_MS = 90 * DAY_MS;
const WARN_FRACTION = 0.8;

/**
 * How much one integration may hold, and for how long. The cap is the same as one release job can
 * carry (10,000), so everything held can always be sent. Read on each call so a change applies at once.
 */
function limits() {
  const cap = Number.parseInt(process.env.HOLD_MAX_EVENTS, 10);
  const ttl = Number.parseInt(process.env.HOLD_TTL_HOURS, 10);
  return { cap: cap > 0 ? cap : 10000, ttlHours: ttl > 0 ? ttl : 168 };
}

const scope = (orgId, integrationId) => ({ orgId, integrationId: String(integrationId) });
const defaultClock = () => new Date();

/** Held events past their time to live stop waiting. They are kept, marked EXPIRED, for the record. */
async function expireDue(orgId, integrationId, clock = defaultClock) {
  const db = await mongodb.getDbSafe();
  const at = clock();
  const result = await db.collection(COLLECTION).updateMany(
    { ...scope(orgId, integrationId), state: 'HELD', holdUntil: { $lte: at } },
    { $set: { state: 'EXPIRED', expiredAt: at, expiresAt: new Date(at.getTime() + KEEP_RECORD_MS), updatedAt: at } }
  );
  return result.modifiedCount || 0;
}

const waitingFilter = (orgId, integrationId) => ({ ...scope(orgId, integrationId), state: { $in: ['HELD', 'RELEASING'] } });

/**
 * Store an event for a held integration. Answers { stored, id } or { stored: false, reason: 'HOLD_FULL' }
 * when the integration already holds its cap: nothing already held is ever dropped to make room.
 */
async function enqueue({ orgId, integration, event, clock = defaultClock }) {
  const db = await mongodb.getDbSafe();
  const integrationId = String(integration.id);
  const id = hash(`${orgId}:${integrationId}:${event.id || event.eventId || JSON.stringify(event)}`);
  await expireDue(orgId, integrationId, clock);
  const collection = db.collection(COLLECTION);
  if (await collection.findOne({ _id: id })) return { stored: true, id };
  const { cap, ttlHours } = limits();
  if ((await collection.countDocuments(waitingFilter(orgId, integrationId))) >= cap) return { stored: false, reason: 'HOLD_FULL', cap };

  const eventAt = new Date(event.createdAt || event.created_at || event.timestamp || Date.now());
  const createdAt = Number.isNaN(eventAt.getTime()) ? new Date() : eventAt;
  const heldAt = clock();
  const sequenceResult = await db.collection('integration_hold_sequences').findOneAndUpdate(
    { _id: `${orgId}:${integrationId}` },
    { $inc: { sequence: 1 }, $setOnInsert: { orgId, integrationId, createdAt: new Date() } },
    { upsert: true, returnDocument: 'after' }
  );
  const sequenceDoc = sequenceResult && Object.prototype.hasOwnProperty.call(sequenceResult, 'value') ? sequenceResult.value : sequenceResult;
  await collection.updateOne({ _id: id }, { $setOnInsert: {
    orgId, integrationId, sequence: sequenceDoc.sequence, eventId: event.id || event.eventId || null,
    eventType: event.event_type, payload: event.payload, state: 'HELD', createdAt,
    heldAt, holdUntil: new Date(heldAt.getTime() + ttlHours * 3600 * 1000), updatedAt: heldAt,
  } }, { upsert: true });
  return { stored: true, id };
}

async function count(orgId, integrationId) {
  const db = await mongodb.getDbSafe();
  return db.collection(COLLECTION).countDocuments(waitingFilter(orgId, integrationId));
}

/** What is waiting, against the cap and time to live. */
async function summary(orgId, integrationId, { clock = defaultClock } = {}) {
  await expireDue(orgId, integrationId, clock);
  const waiting = await count(orgId, integrationId);
  const { cap, ttlHours } = limits();
  return { waiting, cap, ttlHours, nearCap: waiting >= cap * WARN_FRACTION, full: waiting >= cap };
}

/** What cancelling would discard: how many, which kinds, and from when. */
async function preview(orgId, integrationId, { clock = defaultClock } = {}) {
  const base = await summary(orgId, integrationId, { clock });
  const db = await mongodb.getDbSafe();
  const rows = await db.collection(COLLECTION).find({ ...scope(orgId, integrationId), state: 'HELD' }).limit(base.cap + 1).toArray();
  const byType = new Map();
  let oldest = null;
  let newest = null;
  for (const row of rows) {
    byType.set(row.eventType, (byType.get(row.eventType) || 0) + 1);
    if (!oldest || row.heldAt < oldest) oldest = row.heldAt;
    if (!newest || row.heldAt > newest) newest = row.heldAt;
  }
  return {
    ...base,
    byEventType: [...byType].map(([eventType, n]) => ({ eventType, count: n })).sort((a, b) => b.count - a.count),
    oldestHeldAt: oldest,
    newestHeldAt: newest,
  };
}

/**
 * Discard held events, keeping a record (state CANCELLED, who and when). `expectedCount` is the number the
 * person saw in the preview: if the held events changed since, nothing is discarded.
 */
async function discard({ orgId, integrationId, actor, expectedCount, clock = defaultClock }) {
  await expireDue(orgId, integrationId, clock);
  const db = await mongodb.getDbSafe();
  const collection = db.collection(COLLECTION);
  const waiting = await collection.countDocuments({ ...scope(orgId, integrationId), state: 'HELD' });
  if (expectedCount !== undefined && Number(expectedCount) !== waiting) return { ok: false, reason: 'COUNT_CHANGED', waiting };
  const at = clock();
  const result = await collection.updateMany(
    { ...scope(orgId, integrationId), state: 'HELD' },
    { $set: { state: 'CANCELLED', cancelledAt: at, cancelledBy: actor ? String(actor) : null, expiresAt: new Date(at.getTime() + KEEP_RECORD_MS), updatedAt: at } }
  );
  return { ok: true, cancelled: result.modifiedCount || 0 };
}

async function ensureIndexes(db, safeCreateIndexes = (col, specs) => col.createIndexes(specs)) {
  await safeCreateIndexes(db.collection(COLLECTION), [
    { key: { orgId: 1, integrationId: 1, state: 1, createdAt: 1 }, name: 'org_integration_state_created_idx' },
    { key: { expiresAt: 1 }, expireAfterSeconds: 0, name: 'expires_ttl_idx' },
  ]);
}

module.exports = { COLLECTION, enqueue, count, summary, preview, discard, expireDue, limits, ensureIndexes };
