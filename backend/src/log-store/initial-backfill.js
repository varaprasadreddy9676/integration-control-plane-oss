'use strict';

/**
 * The first time the ClickHouse log copy is on, logs written before it existed are copied once, in the
 * background, so search and analytics cover the full history (and the copy is not reported as hours behind).
 * One instance claims the work through a marker document; it is never repeated once it completes.
 */
const MARKER_ID = 'initial-backfill';

async function runInitialBackfillOnce({ db, backfill, log, now = () => new Date(), attempts = 10, retryMs = 60_000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.()) }) {
  // ClickHouse may still be starting when the backend starts: try again a few times before giving up until the next start.
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const result = await runOnce({ db, backfill, log, now });
    if (!result.error) return result;
    if (attempt < attempts) await sleep(retryMs);
  }
  return { error: 'gave up for now' };
}

async function runOnce({ db, backfill, log, now }) {
  const markers = db.collection('log_store_checkpoint');
  const claimed = await markers
    .updateOne({ _id: MARKER_ID }, { $setOnInsert: { state: 'running', startedAt: now() } }, { upsert: true })
    .catch((error) => {
      if (error && error.code === 11000) return { upsertedCount: 0 };
      throw error;
    });
  if (!claimed.upsertedCount) return { skipped: true };
  try {
    log('info', 'Copying existing delivery logs into ClickHouse (one time)');
    const cutoff = now();
    const inserted = await backfill({ options: { batch: 200, rate: 500, dryRun: false }, logger: { log: (message) => log('info', message) } });
    // Everything up to the start of this copy is now in ClickHouse; later changes come through the live copy.
    // Without this bookmark the copy's lag was measured from the oldest log ever written.
    for (const name of ['execution_logs', 'delivery_attempts']) {
      await markers
        .updateOne({ _id: name, watermark: { $exists: false } }, { $set: { watermark: cutoff, savedAt: now() } }, { upsert: true })
        .catch((error) => { if (!error || error.code !== 11000) throw error; });
    }
    await markers.updateOne({ _id: MARKER_ID }, { $set: { state: 'done', completedAt: now(), inserted } });
    log('info', 'Existing delivery logs copied into ClickHouse', { inserted });
    return { inserted };
  } catch (error) {
    // Let a later start try again instead of leaving a stuck "running" marker.
    await markers.deleteOne({ _id: MARKER_ID, state: 'running' }).catch(() => {});
    log('warn', 'Copying existing delivery logs into ClickHouse failed; it will be retried on the next start', { error: error.message });
    return { error: error.message };
  }
}

module.exports = { runInitialBackfillOnce, MARKER_ID };
