'use strict';

const crypto = require('crypto');
const mongodb = require('../mongodb');
const COLLECTION = 'integration_held_events';
const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

async function enqueue({ orgId, integration, event }) {
  const db = await mongodb.getDbSafe();
  const id = hash(`${orgId}:${integration.id}:${event.id || event.eventId || JSON.stringify(event)}`);
  const eventAt = new Date(event.createdAt || event.created_at || event.timestamp || Date.now());
  const createdAt = Number.isNaN(eventAt.getTime()) ? new Date() : eventAt;
  const sequenceResult = await db.collection('integration_hold_sequences').findOneAndUpdate(
    { _id: `${orgId}:${integration.id}` },
    { $inc: { sequence: 1 }, $setOnInsert: { orgId, integrationId: String(integration.id), createdAt: new Date() } },
    { upsert: true, returnDocument: 'after' }
  );
  const sequenceDoc = sequenceResult && Object.prototype.hasOwnProperty.call(sequenceResult, 'value') ? sequenceResult.value : sequenceResult;
  await db.collection(COLLECTION).updateOne({ _id: id }, { $setOnInsert: {
    orgId, integrationId: String(integration.id), sequence: sequenceDoc.sequence, eventId: event.id || event.eventId || null,
    eventType: event.event_type, payload: event.payload, state: 'HELD', createdAt, updatedAt: new Date(),
  } }, { upsert: true });
  return id;
}

async function count(orgId, integrationId) {
  const db = await mongodb.getDbSafe();
  return db.collection(COLLECTION).countDocuments({ orgId, integrationId: String(integrationId), state: { $in: ['HELD', 'RELEASING'] } });
}

async function ensureIndexes(db, safeCreateIndexes = (col, specs) => col.createIndexes(specs)) {
  await safeCreateIndexes(db.collection(COLLECTION), [
    { key: { orgId: 1, integrationId: 1, state: 1, createdAt: 1 }, name: 'org_integration_state_created_idx' },
    { key: { expiresAt: 1 }, expireAfterSeconds: 0, name: 'expires_ttl_idx' },
  ]);
}

module.exports = { COLLECTION, enqueue, count, ensureIndexes };
