/**
 * Delivery Worker
 *
 * Thin entry point — delegates all per-org adapter management to
 * DeliveryWorkerManager. The retry processor and watchdog run here
 * once (not per-org) since they operate on MongoDB execution_logs.
 */

const { retryDelaySeconds } = require('../utils/retry-config');
const config = require('../config');
const _data = require('../data');
const mongodb = require('../mongodb');
const { log, logError } = require('../logger');
const {
  markWorkerRunError,
  markWorkerRunStart,
  markWorkerRunSuccess,
  setWorkerState,
  stopWorker,
} = require('../worker-heartbeat');
const { beginRun } = require('../services/self-restart');
const { getDeliveryWorkerManager } = require('./delivery-worker-manager');
const { processRetries } = require('./retry-handler');
const { startBase64RedactScheduler, stopBase64RedactScheduler } = require('../services/base64-redact-scheduler');
const { createDueTimer } = require('../services/due-timer');
const { createMongoChangeWakeup } = require('../services/mongo-change-wakeup');

// Re-export for backward compatibility
const { startPendingDeliveriesWorker } = require('./pending-deliveries-worker');
const { replayEvent } = require('./retry-handler');
const { recoverStaleInFlightDeliveries } = require('./delivery-inflight-recovery');

function startDeliveryWorker() {
  const enabled = config.worker?.enabled ?? true;

  if (!enabled) {
    log('info', 'Delivery worker disabled via config');
    setWorkerState('deliveryWorker', {
      enabled: false,
      running: false,
      intervalMs: null,
      meta: {
        retryIntervalMs: null,
      },
    });
    return async () => {};
  }

  // Start per-org adapter manager (MySQL / Kafka / HTTP Push)
  const manager = getDeliveryWorkerManager();
  manager.start().catch((err) => {
    logError(err, { scope: 'DeliveryWorkerManager.start' });
  });

  // Retry processor — runs once, processes all orgs' failed deliveries
  const retryIntervalMs = config.worker?.retryIntervalMs || 60_000;
  const dbTimeout = config.worker?.dbOperationTimeoutMs || 30_000;
  let retryRunning = false;
  let retryDueTimer = null;

  let lastPassClaimed = null;
  const armRetryDueTimer = async () => {
    if (retryDueTimer) clearTimeout(retryDueTimer);
    retryDueTimer = null;
    const db = await mongodb.getDbSafe();
    // Same rows, order and window the retry claim looks at (data/delivery.js getFailedLogsForRetry), so the
    // timer never waits for a row the claim would not take.
    const batchSize = config.worker?.retryBatchSize || 3;
    const candidates = await db.collection('execution_logs').find({
      status: { $in: ['RETRYING', 'FAILED'] }, shouldRetry: true,
      triggerType: { $nin: ['SCHEDULE', 'SCHEDULED'] },
    }).sort({ lastAttemptAt: 1, _id: 1 }).limit(Math.min(1000, Math.max(batchSize * 4, batchSize * 16))).toArray();
    // Each integration may set its own wait; the timer must use the same one as the claim.
    const ids = [...new Set(candidates.map((row) => row.integrationConfigId).filter(Boolean).map(String))];
    const settings = new Map((await db.collection('integration_configs')
      .find({ _id: { $in: ids.map((id) => mongodb.toObjectId(id) || id) } }, { projection: { retryDelaySeconds: 1 } })
      .toArray()).map((doc) => [String(doc._id), doc]));
    const now = Date.now();
    const dueAt = candidates.reduce((earliest, row) => {
      const last = row.lastAttemptAt || row.updatedAt || row.createdAt || new Date();
      const delay = retryDelaySeconds(row.attemptCount, settings.get(String(row.integrationConfigId))) * 1000;
      const at = new Date(last).getTime() + delay;
      // A pass that claimed nothing must not re-fire at once (another instance holds the row, or it raced):
      // only a time still ahead counts, so the timer can never spin.
      if (lastPassClaimed === 0 && at <= now) return earliest;
      return Number.isFinite(at) && (earliest === null || at < earliest) ? at : earliest;
    }, null);
    if (dueAt !== null) {
      retryDueTimer = setTimeout(() => { retryDueTimer = null; runRetries(); }, Math.max(0, dueAt - Date.now()));
      retryDueTimer.unref?.();
    }
  };

  const runRetries = async () => {
    if (retryRunning) return;
    retryRunning = true;
    const endRun = beginRun('deliveryWorker');
    try {
      markWorkerRunStart('deliveryWorker');
      try {
        const db = await mongodb.getDbSafe();
        const recovery = await recoverStaleInFlightDeliveries(db, {
          staleAfterMs: config.worker?.inFlightRecoveryAfterMs || 120_000,
        });
        if (recovery.recovered > 0) log('warn', 'Recovered stale outbound deliveries for retry', recovery);
      } catch (recoveryError) {
        log('error', 'Stale delivery recovery scan failed; continuing retry processing', { error: recoveryError.message });
      }
      const retryCount = await processRetries(0, dbTimeout);
      lastPassClaimed = retryCount;
      markWorkerRunSuccess('deliveryWorker', { meta: { lastRetryBatchCount: retryCount } });
      if (retryCount > 0) log('info', 'Processed retry attempts', { retryCount });
    } catch (err) {
      markWorkerRunError('deliveryWorker', err);
      log('error', 'Retry processing failed', { error: err.message });
    } finally {
      endRun();
      retryRunning = false;
      armRetryDueTimer().catch((error) => log('warn', 'Could not arm retry due-time timer', { error: error.message }));
    }
  };

  setWorkerState('deliveryWorker', {
    enabled: true,
    eventDriven: true,
    running: true,
    startedAt: new Date(),
    intervalMs: retryIntervalMs,
    meta: {
      retryIntervalMs,
      dbTimeout,
    },
  });

  const retryWakeup = createMongoChangeWakeup({
    collection: 'execution_logs',
    checkpointId: 'delivery-retry-worker', workerName: 'deliveryWorker',
    pipeline: [{ $match: {
      operationType: { $in: ['insert', 'update', 'replace'] },
      'fullDocument.status': { $in: ['RETRYING', 'FAILED'] },
      'fullDocument.shouldRetry': true,
      'fullDocument.triggerType': { $nin: ['SCHEDULE', 'SCHEDULED'] },
    } }],
    onChange: runRetries,
  });
  retryWakeup.start();
  // First pass at startup arms the due-time timer even if the change stream is slow to open.
  void runRetries();

  // Watchdog — marks events STUCK once they have been in PROCESSING longer than the threshold. One timer fires when
  // the oldest in-progress event crosses the line; a newly started event only arms it when nothing is armed (it can
  // never become stuck before an older one).
  let watchdog = null;
  let watchdogWakeup = null;
  if (config.eventAudit?.enabled && config.eventAudit?.watchdogEnabled) {
    const stuckThresholdMs = config.eventAudit?.stuckThresholdMs ?? 300_000;

    const markStuck = async () => {
      try {
        const stuckThreshold = new Date(Date.now() - stuckThresholdMs);
        const dbClient = await mongodb.getDbSafe();

        const stuckFilter = { status: 'PROCESSING', processingStartedAt: { $lt: stuckThreshold } };
        const stuckEvents = await dbClient.collection('event_audit').find(stuckFilter).limit(100).toArray();

        if (stuckEvents.length === 0) return;

        log('warn', 'Detected STUCK events', { count: stuckEvents.length });

        const stuckIds = stuckEvents.map((e) => e._id);
        await dbClient.collection('event_audit').updateMany(
          { _id: { $in: stuckIds } },
          {
            $set: {
              status: 'STUCK',
              skipCategory: 'WORKER_ERROR',
              skipReason: `Stuck in PROCESSING for more than ${stuckThresholdMs / 1000}s`,
              errorMessage: `Stuck in PROCESSING for more than ${stuckThresholdMs / 1000} seconds`,
              processingCompletedAt: new Date(),
            },
            $push: {
              timeline: {
                ts: new Date(),
                stage: 'STUCK',
                details: `Stuck in PROCESSING for more than ${stuckThresholdMs / 1000} seconds`,
              },
            },
          }
        );

        log('info', 'Marked STUCK events', { count: stuckEvents.length });
      } catch (err) {
        log('error', 'Watchdog failed', { error: err.message });
      }
    };

    watchdog = createDueTimer({
      name: 'event_audit_stuck',
      nextDueAt: async () => {
        const dbClient = await mongodb.getDbSafe();
        const [oldest] = await dbClient.collection('event_audit')
          .find({ status: 'PROCESSING', processingStartedAt: { $ne: null } }, { projection: { processingStartedAt: 1 } })
          .sort({ processingStartedAt: 1 }).limit(1).toArray();
        return oldest ? new Date(oldest.processingStartedAt).getTime() + stuckThresholdMs : null;
      },
      onDue: () => { markStuck().finally(() => void watchdog.arm()); },
    });
    watchdogWakeup = createMongoChangeWakeup({
      collection: 'event_audit',
      checkpointId: 'event-audit-stuck-watchdog',
      pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] }, 'fullDocument.status': 'PROCESSING' } }],
      onChange: async () => { if (!watchdog.armed) await watchdog.arm(); },
    });
    watchdogWakeup.start();
    markStuck().finally(() => void watchdog.arm());

    log('info', `Watchdog started (threshold: ${stuckThresholdMs}ms, due-time driven)`);
  }

  // Base64 redact — daily at 23:00, keeps last 7 days unredacted
  startBase64RedactScheduler();

  log('info', 'Delivery worker started');

  return async () => {
    log('info', 'Stopping delivery worker...');
    if (retryDueTimer) clearTimeout(retryDueTimer);
    await retryWakeup.stop();
    watchdog?.stop();
    if (watchdogWakeup) await watchdogWakeup.stop();
    stopBase64RedactScheduler();
    await manager.stop();
    stopWorker('deliveryWorker');
    log('info', 'Delivery worker stopped');
  };
}

module.exports = {
  startDeliveryWorker,
  replayEvent,
  startPendingDeliveriesWorker,
};

// Exported for tests only
const eventUtils = require('../utils/event-utils');
const eventDedup = require('./event-deduplication');

module.exports.__test = {
  generateEventKey: eventUtils.generateEventKey,
  isEventProcessed: eventDedup.isEventProcessed,
  markEventProcessed: eventDedup.markEventProcessed,
  cleanupDedupCache: eventDedup.cleanupDedupCache,
  _processedEvents: eventDedup.getProcessedEventsMap(),
};
