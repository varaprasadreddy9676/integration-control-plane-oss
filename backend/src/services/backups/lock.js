'use strict';

const crypto = require('crypto');

const DUPLICATE_KEY = 11000;

/** One backup at a time across all processes: a lease that expires if the holder dies. */
async function acquireLock(db, { now = new Date(), ttlMs = 6 * 3600 * 1000, owner = crypto.randomUUID() } = {}) {
  try {
    await db.collection('backup_state').findOneAndUpdate(
      { _id: 'lock', leaseUntil: { $lt: now } },
      { $set: { leaseUntil: new Date(now.getTime() + ttlMs), owner } },
      { upsert: true },
    );
  } catch (error) {
    if (error.code === DUPLICATE_KEY) return null;
    throw error;
  }
  return { owner, release: () => db.collection('backup_state').updateOne({ _id: 'lock', owner }, { $set: { leaseUntil: new Date(0) } }) };
}

module.exports = { acquireLock };
