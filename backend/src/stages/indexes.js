'use strict';

/** Every stage collection's indexes, created by mongodb.ensureIndexes (and tests). */

const { ensureStageIndexes } = require('./store');
const { ensureJobIndexes } = require('./store/jobs');
const { ensureOutboxIndexes } = require('./outbox');
const { ensureLimitIndexes } = require('./limits');
const { ensureShadowIndexes } = require('./migration/shadow');
const waiters = require('./waiters');
const integrationHold = require('./integration-hold');

async function ensureControlIndexes(db, safeCreateIndexes) {
  const create = safeCreateIndexes || ((col, specs) => col.createIndexes(specs));
  await create(db.collection('stage_throttle_windows'), [{ key: { expiresAt: 1 }, expireAfterSeconds: 0, name: 'expires_ttl_idx' }]);
  await create(db.collection('stage_dedupe_keys'), [{ key: { expiresAt: 1 }, expireAfterSeconds: 0, name: 'expires_ttl_idx' }]);
  await waiters.ensureIndexes(db, create);
  await integrationHold.ensureIndexes(db, create);
}

async function ensureAllStageIndexes(db, safeCreateIndexes) {
  await ensureStageIndexes(db, safeCreateIndexes);
  await ensureJobIndexes(db, safeCreateIndexes);
  await ensureOutboxIndexes(db, safeCreateIndexes);
  await ensureLimitIndexes(db, safeCreateIndexes);
  await ensureShadowIndexes(db, safeCreateIndexes);
  await ensureControlIndexes(db, safeCreateIndexes);
}

module.exports = { ensureAllStageIndexes };
