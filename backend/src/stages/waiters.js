'use strict';

const mongodb = require('../mongodb');
const { parseCondition } = require('../processor/condition-evaluator');
const COLLECTION = 'stage_event_waiters';

const collection = async () => (await mongodb.getDbSafe()).collection(COLLECTION);

async function createOrRead({ id, orgId, integrationId, stageId, jobId, subjectKey, subjectPath, events, timeoutAt }) {
  const col = await collection();
  await col.updateOne({ _id: id }, { $setOnInsert: {
    orgId, integrationId: String(integrationId), stageId, jobId: String(jobId), subjectKey: String(subjectKey), subjectPath, events,
    state: 'WAITING', timeoutAt, createdAt: new Date(),
  } }, { upsert: true });
  return col.findOne({ _id: id });
}

async function finishTimeout(id, now = new Date()) {
  const col = await collection();
  const result = await col.findOneAndUpdate({ _id: id, state: 'WAITING', timeoutAt: { $lte: now } }, { $set: { state: 'TIMED_OUT', matched: false, completedAt: now } }, { returnDocument: 'after' });
  return result && Object.prototype.hasOwnProperty.call(result, 'value') ? result.value : result;
}

async function claimEvent(event, orgId) {
  const col = await collection();
  const { pathValue } = require('./runners/wait-time');
  const claimed = [];
  const cursor = col.find({ orgId, state: 'WAITING', timeoutAt: { $gt: new Date() }, 'events.eventType': event.event_type }).batchSize(200);
  for await (const waiter of cursor) {
    if (String(pathValue(event.payload || {}, waiter.subjectPath)) !== waiter.subjectKey) continue;
    const rule = (waiter.events || []).find((item) => item.eventType === event.event_type);
    if (!rule) continue;
    let matched = false;
    try {
      matched = !rule.match || Boolean(parseCondition(rule.match, { event: event.payload || {}, ctx: { event: event.payload || {}, eventType: event.event_type } }));
    } catch (_error) { continue; }
    if (!matched) continue;
    const now = new Date();
    const result = await col.findOneAndUpdate({ _id: waiter._id, state: 'WAITING', timeoutAt: { $gt: now } }, { $set: { state: 'MATCHED', matched: true, eventType: event.event_type, event: event.payload || {}, eventId: event.id || event.eventId || null, completedAt: now } }, { returnDocument: 'after' });
    const winner = result && Object.prototype.hasOwnProperty.call(result, 'value') ? result.value : result;
    if (!winner) continue;
    await (await mongodb.getDbSafe()).collection('stage_jobs').updateOne({ _id: new mongodb.ObjectId(waiter.jobId), orgId, state: { $in: ['PENDING', 'RUNNING'] } }, { $set: { state: 'PENDING', nextRunAt: now, waitUntilAt: now, lease: null, updatedAt: now } });
    claimed.push(String(waiter._id));
  }
  return claimed;
}

async function cancelForStage(orgId, integrationId, stageId, now = new Date()) {
  const col = await collection();
  const rows = await col.find({ orgId, integrationId: String(integrationId), stageId, state: 'WAITING' }).toArray();
  const db = await mongodb.getDbSafe();
  for (const waiter of rows) {
    await col.updateOne({ _id: waiter._id, state: 'WAITING' }, { $set: { state: 'CANCELLED', completedAt: now } });
    await db.collection('stage_jobs').updateOne({ _id: new mongodb.ObjectId(waiter.jobId), orgId, state: { $in: ['PENDING', 'RUNNING'] } }, { $set: { state: 'CANCELLED', input: null, lease: null, finishedAt: now, updatedAt: now } });
  }
  return { modifiedCount: rows.length };
}

async function ensureIndexes(db, safeCreateIndexes = (col, specs) => col.createIndexes(specs)) {
  await safeCreateIndexes(db.collection(COLLECTION), [
    { key: { orgId: 1, subjectKey: 1, state: 1, timeoutAt: 1 }, name: 'org_subject_state_timeout_idx' },
    { key: { jobId: 1 }, name: 'job_idx' },
    { key: { timeoutAt: 1 }, expireAfterSeconds: 30 * 24 * 3600, name: 'timeout_ttl_idx' },
  ]);
}

module.exports = { COLLECTION, createOrRead, finishTimeout, claimEvent, cancelForStage, ensureIndexes };
