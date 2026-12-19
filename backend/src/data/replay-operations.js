'use strict';

/**
 * Replay operations: the memory behind an Idempotency-Key (issue #17).
 *
 * The same key for the same log within 24 hours returns the first answer and never sends
 * again. One record per (org, log, key): `running` while the first request is sending,
 * `done` with its stored answer once it has one. A request without a key is not
 * remembered (it still gets an operation id).
 */

const crypto = require('crypto');
const mongodb = require('../mongodb');

const COLLECTION = 'replay_operations';
const RETENTION_MS = 24 * 60 * 60 * 1000;

const idFor = (orgId, logId, key) => `${orgId}:${logId}:${key}`;
const newOperationId = () => `op_${crypto.randomBytes(9).toString('base64url')}`;

/** Start an operation. { started: true, operationId } or { started: false, operationId, state: 'running'|'done', response? }. */
async function beginReplay(orgId, logId, key, { now = new Date() } = {}) {
  const operationId = newOperationId();
  if (!key) return { started: true, tracked: false, operationId };
  const col = (await mongodb.getDbSafe()).collection(COLLECTION);
  const _id = idFor(orgId, logId, key);
  try {
    await col.insertOne({ _id, operationId, orgId, logId: String(logId), state: 'running', startedAt: now, expireAt: new Date(now.getTime() + RETENTION_MS) });
    return { started: true, tracked: true, operationId };
  } catch (error) {
    if (!error || error.code !== 11000) throw error;
  }
  const existing = await col.findOne({ _id });
  if (!existing) return beginReplay(orgId, logId, key, { now }); // released between the two reads
  return { started: false, operationId: existing.operationId, state: existing.state, ...(existing.response ? { response: existing.response } : {}) };
}

/** Store the answer so the same key gets it back. */
async function completeReplay(orgId, logId, key, response) {
  if (!key) return;
  const col = (await mongodb.getDbSafe()).collection(COLLECTION);
  await col.updateOne({ _id: idFor(orgId, logId, key) }, { $set: { state: 'done', response, completedAt: new Date() } });
}

/** Forget an operation that sent nothing (it failed before any request), so the key can be used again. */
async function abandonReplay(orgId, logId, key) {
  if (!key) return;
  const col = (await mongodb.getDbSafe()).collection(COLLECTION);
  await col.deleteOne({ _id: idFor(orgId, logId, key) });
}

/** Read a scoped operation receipt without exposing internal command fields. */
async function getReplayReceipt(orgId, logId, operationId) {
  const col = (await mongodb.getDbSafe()).collection(COLLECTION);
  return col.findOne({ orgId, logId: String(logId), operationId: String(operationId) });
}

module.exports = { COLLECTION, RETENTION_MS, beginReplay, completeReplay, abandonReplay, getReplayReceipt };
