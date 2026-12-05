'use strict';

const mongodb = require('../mongodb');
const { log } = require('../logger');

// The saved stream position is gone (oplog rolled over, or MongoDB cannot find the token: codes 260, 286, 280,
// 136). Keeping it would fail forever; drop it and let the catch-up scan on the next open find the work.
const isResumeTokenLost = (error) => Boolean(error && ([260, 286, 280, 136].includes(Number(error.code))
  || error.codeName === 'ChangeStreamHistoryLost' || /resume token|history lost|oplog.*rollover/i.test(error.message || '')));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A change stream is only a wake signal. The durable queue remains the source
 * of truth and callers must claim work atomically after each notification.
 */
function createMongoChangeWakeup({
  collection,
  checkpointId,
  pipeline = [],
  onChange,
  onState = () => {},
  workerName = null,
  getDb = mongodb.getDbSafe,
  wait = sleep,
  logger = log,
  initialBackoffMs = 1_000,
  maxBackoffMs = 30_000,
  enabled = process.env.NODE_ENV !== 'test'
    && !['false', '0'].includes(String(process.env.REALTIME_CHANGE_STREAMS || '').toLowerCase()),
}) {
  const reportState = onState;
  // Event-driven workers are healthy while they listen; health reads this instead of "ran recently".
  onState = (active, error) => {
    if (workerName) require('../worker-heartbeat').setWorkerState(workerName, { listening: Boolean(active) });
    return reportState(active, error);
  };
  let stopped = true;
  let task = null;
  let stream = null;
  let cancelDelay = null;
  let delayTimer = null;

  function pause(ms) {
    if (stopped) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (delayTimer) clearTimeout(delayTimer);
        delayTimer = null;
        if (cancelDelay === finish) cancelDelay = null;
        resolve();
      };
      cancelDelay = finish;
      if (wait === sleep) delayTimer = setTimeout(finish, ms);
      else Promise.resolve(wait(ms)).then(finish, finish);
    });
  }

  async function run() {
    let backoffMs = initialBackoffMs;
    let resumeToken = null;
    while (!stopped) {
      try {
        const db = await getDb();
        const checkpoint = await db.collection('realtime_checkpoints').findOne({ _id: checkpointId });
        resumeToken = checkpoint?.resumeToken || resumeToken;
        const options = { fullDocument: 'updateLookup' };
        if (resumeToken) options.resumeAfter = resumeToken;
        stream = db.collection(collection).watch(pipeline, options);
        const firstChange = await stream.tryNext();
        onState(true);
        backoffMs = initialBackoffMs;
        // The durable collection is authoritative. Scan it after every stream
        // open so work written during an outage cannot be stranded.
        await onChange(null, { catchUp: true });
        if (firstChange) {
          resumeToken = firstChange._id;
          await onChange(firstChange);
          await db.collection('realtime_checkpoints').updateOne(
            { _id: checkpointId },
            { $set: { resumeToken, updatedAt: new Date() } },
            { upsert: true }
          );
        }
        for await (const change of stream) {
          if (stopped) break;
          resumeToken = change._id;
          await onChange(change);
          await db.collection('realtime_checkpoints').updateOne(
            { _id: checkpointId },
            { $set: { resumeToken, updatedAt: new Date() } },
            { upsert: true }
          );
        }
        if (stream) await stream.close();
        stream = null;
        if (!stopped) {
          onState(false, new Error('Mongo change stream ended unexpectedly'));
          await pause(backoffMs);
          backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
        }
      } catch (error) {
        onState(false, error);
        logger('warn', 'Mongo change-stream wakeup unavailable; retrying', {
          collection,
          error: error.message,
          code: error.code || null,
        });
        if (stream) await stream.close().catch(() => {});
        stream = null;
        if (isResumeTokenLost(error)) {
          try {
            const db = await getDb();
            await db.collection('realtime_checkpoints').updateOne(
              { _id: checkpointId },
              { $unset: { resumeToken: '' }, $set: { updatedAt: new Date() } }
            );
            resumeToken = null;
            } catch (_checkpointError) { /* next stream open retries the catch-up scan */ }
        }
        await pause(backoffMs);
        backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
      }
    }
    onState(false);
  }

  return {
    start() {
      if (!enabled || !stopped) return;
      stopped = false;
      task = run();
      return task;
    },
    async stop() {
      stopped = true;
      cancelDelay?.();
      if (stream) await stream.close().catch(() => {});
      stream = null;
      await task;
      task = null;
    },
    async interrupt() {
      if (stream) await stream.close().catch(() => {});
    },
    get running() { return !stopped; },
  };
}

module.exports = { createMongoChangeWakeup };
