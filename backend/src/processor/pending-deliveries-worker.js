const config = require('../config');
const data = require('../data');
const mongodb = require('../mongodb');
const { createMongoChangeWakeup } = require('../services/mongo-change-wakeup');
const { log } = require('../logger');
const { uuidv4 } = require('../utils/runtime');
const { deliverSingleAction } = require('./delivery-engine');
const {
  markWorkerRunError,
  markWorkerRunStart,
  markWorkerRunSuccess,
  setWorkerState,
  stopWorker,
} = require('../worker-heartbeat');
const { beginRun } = require('../services/self-restart');
const { closeRequestLog, closeFinishedRequestLogs } = require('./communication-request-log');

let workerTimer = null;
let workerRunning = false;
let wakePending = false;
let stopping = false;
let currentBatch = Promise.resolve();
const BATCH_SIZE = 10;
const LEASE_MS = 2 * 60 * 1000;
const LEASE_RENEW_MS = 30 * 1000;
// A PROCESSING row from before leases existed: its worker is certainly gone after this long.
const NO_LEASE_EXPIRY_MS = 30 * 60 * 1000;
const STOP_WAIT_MS = 30 * 1000;
const RELEASE_LEASE = { leaseToken: '', leaseUntil: '', sendingAction: '' };
const wakeup = createMongoChangeWakeup({
  collection: 'pending_deliveries',
  checkpointId: 'pending-deliveries-worker', workerName: 'pendingDeliveriesWorker',
  pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] }, 'fullDocument.status': 'PENDING' } }],
  onChange: async () => schedule(0),
  onState: (active) => {
    if (active) schedule(0);
  },
});

function schedule(delayMs) {
  if (stopping) return;
  if (workerTimer) clearTimeout(workerTimer);
  workerTimer = setTimeout(() => {
    workerTimer = null;
    if (workerRunning) {
      wakePending = true;
      return;
    }
    currentBatch = runBatch();
  }, delayMs);
  if (workerTimer.unref) workerTimer.unref();
}

async function runBatch() {
  workerRunning = true;
  let processedCount = 0;
  const endRun = beginRun('pendingDeliveriesWorker');
  try {
    markWorkerRunStart('pendingDeliveriesWorker');
    processedCount = await processPendingDeliveries();
    markWorkerRunSuccess('pendingDeliveriesWorker', { meta: { lastProcessedCount: processedCount } });
  } catch (error) {
    markWorkerRunError('pendingDeliveriesWorker', error);
    log('error', 'Pending deliveries worker error', { error: error.message });
  } finally {
    endRun();
    workerRunning = false;
    // Drain another batch only when the previous batch was full. New writes
    // and retry state changes wake this worker through the change stream.
    if (processedCount >= BATCH_SIZE || wakePending) {
      wakePending = false;
      schedule(0);
    } else {
      await wakeAtNextLeaseExpiry();
    }
  }
}

/** No change event announces a claim whose worker died, so wake once when the earliest lease runs out. */
async function wakeAtNextLeaseExpiry() {
  if (stopping) return;
  try {
    const jobs = (await mongodb.getDbSafe()).collection('pending_deliveries');
    const [leased, unleased] = await Promise.all([
      jobs.find({ status: 'PROCESSING', leaseUntil: { $exists: true } }).sort({ leaseUntil: 1 }).limit(1).next(),
      jobs.find({ status: 'PROCESSING', leaseUntil: { $exists: false } }).sort({ processedAt: 1 }).limit(1).next(),
    ]);
    const dueAt = Math.min(
      leased ? leased.leaseUntil.getTime() : Infinity,
      unleased?.processedAt ? unleased.processedAt.getTime() + NO_LEASE_EXPIRY_MS : Infinity
    );
    // A change event may have scheduled an earlier run meanwhile: keep it.
    if (dueAt !== Infinity && !workerTimer && !workerRunning) schedule(Math.max(1000, dueAt - Date.now()));
  } catch (error) {
    log('warn', 'Could not arm the pending delivery lease timer', { error: error.message });
  }
}

const actionPosition = (actions, record) => (record.actionId
  ? actions.findIndex((action) => action?.id === record.actionId)
  : record.actionIndex);

/** Positions of the actions already recorded as sent, by the job itself or by a success log of this job. */
async function sentActionPositions(db, job, actions) {
  const logs = job.traceId
    ? await db.collection('execution_logs').find(
        { traceId: job.traceId, eventId: job._id.toString(), status: 'SUCCESS' },
        { projection: { actionId: 1, actionIndex: 1 } }
      ).toArray()
    : [];
  const recorded = (job.actionResults || []).filter((result) => result.status === 'SUCCESS');
  return new Set([...recorded, ...logs].map((record) => actionPosition(actions, record)));
}

/** Nobody can tell whether this action went out: stop, say so in the delivery log, and never resend it alone. */
async function markForReview(db, job, sending, reason, actionResults = job.actionResults || []) {
  const errorMessage = `${sending.actionName || 'This message'} may already have been sent: ${reason}. Check before sending it again.`;
  await data.recordLog(job.orgId, {
    id: job.traceId,
    traceId: job.traceId,
    correlationId: job.traceId,
    integrationConfigId: job.integrationConfigId,
    eventId: job._id.toString(),
    eventType: job.eventType,
    direction: 'COMMUNICATION',
    triggerType: 'MANUAL',
    ...(Number.isInteger(sending.actionIndex) ? { actionIndex: sending.actionIndex } : {}),
    ...(sending.actionName ? { actionName: sending.actionName } : {}),
    ...(sending.actionId ? { actionId: sending.actionId } : {}),
    status: 'FAILED',
    gatewayOutcome: 'sent',
    partnerOutcome: 'unknown',
    shouldRetry: false,
    originalPayload: job.payload,
    errorMessage,
  }).catch((error) => log('error', 'Could not log a job that needs review', { jobId: job._id.toString(), error: error.message }));
  await db.collection('pending_deliveries').updateOne(
    { _id: job._id, leaseToken: job.leaseToken },
    {
      $set: { status: 'FAILED', reviewRequired: true, error: errorMessage, lastAttemptAt: new Date(), actionResults },
      $unset: RELEASE_LEASE,
    }
  );
  await closeRequestLog(job._id);
  log('error', 'INBOUND COMMUNICATION job needs review', { jobId: job._id.toString(), traceId: job.traceId, error: errorMessage });
}

/** Take back claims whose worker stopped: PENDING again, or for review when a send was under way. */
async function recoverExpiredJobs(db) {
  const jobs = db.collection('pending_deliveries');
  const now = new Date();
  // Rows from before leases do not say what was being sent.
  await jobs.updateMany(
    { status: 'PROCESSING', leaseUntil: { $exists: false }, processedAt: { $lte: new Date(now.getTime() - NO_LEASE_EXPIRY_MS) } },
    { $set: { leaseUntil: now, sendingAction: { unknown: true } } }
  );
  for (;;) {
    const { value: job } = await jobs.findOneAndUpdate(
      { status: 'PROCESSING', leaseUntil: { $lte: now } },
      { $set: { leaseToken: uuidv4(), leaseUntil: new Date(Date.now() + LEASE_MS) } },
      { sort: { leaseUntil: 1 }, returnDocument: 'after' }
    );
    if (!job) return;
    if (job.sendingAction) {
      const integration = await db.collection('integration_configs').findOne({ _id: job.integrationConfigId });
      const actions = integration?.actions || [];
      const sent = await sentActionPositions(db, job, actions);
      const interrupted = job.sendingAction.unknown
        ? actions.map((action, actionIndex) => ({ actionIndex, actionId: action.id, actionName: action.name })).find(({ actionIndex }) => !sent.has(actionIndex))
        : job.sendingAction;
      if (!integration || (interrupted && !sent.has(actionPosition(actions, interrupted)))) {
        await markForReview(db, job, interrupted || {}, 'the gateway stopped while sending it');
        continue;
      }
    }
    await jobs.updateOne(
      { _id: job._id, leaseToken: job.leaseToken },
      { $set: { status: 'PENDING', recoveredAt: new Date() }, $unset: RELEASE_LEASE }
    );
    log('warn', 'INBOUND COMMUNICATION job returned to the queue after its worker stopped', { jobId: job._id.toString(), traceId: job.traceId });
  }
}

/**
 * Process pending INBOUND COMMUNICATION jobs
 * Polls pending_deliveries collection and processes jobs asynchronously
 */
async function processPendingDeliveries() {
  try {
    const db = await mongodb.getDbSafe();
    const batchSize = BATCH_SIZE;
    let processedCount = 0;

    // A problem with an old claim must not hold up new work.
    await recoverExpiredJobs(db).catch((error) => log('error', 'Could not recover expired pending delivery claims', { error: error.message }));

    // Process jobs one at a time with atomic claiming to avoid race conditions
    for (let i = 0; i < batchSize && !stopping; i++) {
      // Atomically claim a single job by updating status to PROCESSING
      const result = await db.collection('pending_deliveries').findOneAndUpdate(
        { status: 'PENDING' },
        {
          $set: {
            status: 'PROCESSING',
            processedAt: new Date(),
            leaseToken: uuidv4(),
            leaseUntil: new Date(Date.now() + LEASE_MS),
          },
        },
        {
          sort: { createdAt: 1 }, // Process oldest first
          returnDocument: 'after', // Return the updated document
        }
      );

      // No more pending jobs
      if (!result.value) {
        break;
      }

      const job = result.value;
      processedCount++;
      // Every write below is conditional on still owning the claim.
      const owned = { _id: job._id, leaseToken: job.leaseToken };
      const actionResults = [];
      const renewal = setInterval(() => {
        db.collection('pending_deliveries')
          .updateOne(owned, { $set: { leaseUntil: new Date(Date.now() + LEASE_MS) } })
          .catch((error) => log('warn', 'Could not renew a pending delivery lease', { jobId: job._id.toString(), error: error.message }));
      }, LEASE_RENEW_MS);
      if (renewal.unref) renewal.unref();

      try {
        // Fetch integration config.
        // integrationOrgId is the org the config belongs to — may differ from job.orgId
        // when a fallback org config was used to handle a request from an unconfigured org.
        const jobOrgId = job.orgId;
        const configOrgId = job.integrationOrgId ?? jobOrgId;
        const integration = await db.collection('integration_configs').findOne({
          _id: job.integrationConfigId,
          orgId: configOrgId,
          direction: 'INBOUND',
          isActive: true,
        });

        if (!integration) {
          log('warn', 'Integration not found for pending job', {
            jobId: job._id.toString(),
            integrationConfigId: job.integrationConfigId.toString(),
          });

          await db
            .collection('pending_deliveries')
            .updateOne(
              owned,
              { $set: { status: 'FAILED', completedAt: new Date(), error: 'Integration not found or inactive' }, $unset: RELEASE_LEASE }
            );
          continue;
        }

        // Process each action in the integration
        const actions = integration.actions || [];
        const integrationMapped = {
          id: integration._id.toString(),
          _id: integration._id.toString(),
          ...integration,
        };

        const evt = {
          id: job._id.toString(),
          eventId: job._id.toString(),
          event_type: job.eventType,
          payload: job.payload,
          orgId: jobOrgId,
          attempt_count: job.retryCount || 0,
        };

        let allActionsSucceeded = true;
        let settled = false;
        const attemptedBefore = Boolean(job.lastAttemptAt || job.recoveredAt);
        const alreadySent = attemptedBefore ? await sentActionPositions(db, job, actions) : new Set();

        for (let i = 0; i < actions.length; i++) {
          const action = actions[i];
          const identity = { actionIndex: i, actionId: action.id || null, actionName: action.name };
          if (alreadySent.has(i)) {
            actionResults.push({ ...identity, status: 'SUCCESS', alreadySent: true });
            continue;
          }

          // Written before the send: a claim found with it later may have gone out.
          const claim = await db.collection('pending_deliveries').updateOne(owned, { $set: { sendingAction: identity } });
          if (claim.matchedCount === 0) {
            log('warn', 'Pending job is no longer owned by this worker; stopping', { jobId: job._id.toString() });
            settled = true;
            break;
          }

          try {
            const result = await deliverSingleAction(
              integrationMapped,
              action,
              evt,
              0, // pollCount
              i, // actionIndex
              job.traceId, // correlationId
              null, // executionLogger
              // Reuse the existing trace execution log to avoid duplicate rows per request
              {
                triggerType: 'MANUAL',
                existingLogId: job.traceId || null,
                // This job retries by itself: a dead letter before its last attempt would send the message twice.
                noDlq: (job.retryCount || 0) + 1 < (job.maxRetries ?? 3),
              }
            );

            // The duplicate guard refuses what an earlier attempt already sent.
            const status = result.duplicate && !result.inProgress ? 'SUCCESS' : result.status;
            actionResults.push({ ...identity, status, logId: result.logId });

            if (status !== 'SUCCESS') {
              allActionsSucceeded = false;
            }
          } catch (error) {
            log('error', 'Action delivery failed for pending job', {
              jobId: job._id.toString(),
              actionIndex: i,
              actionName: action.name,
              error: error.message,
            });

            // A failed send is a result; an exception says nothing about whether it went out.
            await markForReview(db, job, identity, error.message, actionResults);
            settled = true;
            break;
          }

          await db.collection('pending_deliveries').updateOne(owned, { $set: { actionResults }, $unset: { sendingAction: '' } });
        }
        if (settled) continue;

        // Update job status
        if (allActionsSucceeded) {
          await db.collection('pending_deliveries').updateOne(
            owned,
            {
              $set: {
                status: 'COMPLETED',
                completedAt: new Date(),
                actionResults,
              },
              $unset: RELEASE_LEASE,
            }
          );

          log('info', 'INBOUND COMMUNICATION job completed successfully', {
            jobId: job._id.toString(),
            traceId: job.traceId,
            actionCount: actions.length,
          });
        } else {
          // Increment retry count and set back to PENDING (or FAILED if max retries reached)
          const newRetryCount = (job.retryCount || 0) + 1;
          const maxRetries = job.maxRetries ?? 3;
          const newStatus = newRetryCount >= maxRetries ? 'FAILED' : 'PENDING';

          await db.collection('pending_deliveries').updateOne(
            owned,
            {
              $set: {
                status: newStatus,
                retryCount: newRetryCount,
                lastAttemptAt: new Date(),
                ...(newStatus === 'FAILED' ? { completedAt: new Date(), failedAt: new Date() } : {}),
                actionResults,
              },
              $unset: RELEASE_LEASE,
            }
          );

          log('warn', `INBOUND COMMUNICATION job ${newStatus === 'FAILED' ? 'failed permanently' : 'will retry'}`, {
            jobId: job._id.toString(),
            traceId: job.traceId,
            retryCount: newRetryCount,
            maxRetries,
          });
        }
      } catch (error) {
        log('error', 'Failed to process pending job', {
          jobId: job._id.toString(),
          error: error.message,
          stack: error.stack,
        });

        // Mark job as PENDING for retry (unless max retries reached)
        try {
          const newRetryCount = (job.retryCount || 0) + 1;
          const maxRetries = job.maxRetries ?? 3;
          const newStatus = newRetryCount >= maxRetries ? 'FAILED' : 'PENDING';

          await db.collection('pending_deliveries').updateOne(
            owned,
            {
              $set: {
                status: newStatus,
                retryCount: newRetryCount,
                lastAttemptAt: new Date(),
                error: error.message,
                ...(newStatus === 'FAILED' ? { completedAt: new Date(), failedAt: new Date() } : {}),
                ...(actionResults.length ? { actionResults } : {}),
              },
              $unset: RELEASE_LEASE,
            }
          );
        } catch (updateError) {
          log('error', 'Failed to update job status after error', {
            jobId: job._id.toString(),
            updateError: updateError.message,
          });
        }
      } finally {
        clearInterval(renewal);
        await closeRequestLog(job._id); // does nothing while the job is still to be retried
      }
    }

    if (processedCount > 0) {
      log('info', `Processed ${processedCount} INBOUND COMMUNICATION job(s)`);
    }
    return processedCount;
  } catch (error) {
    log('error', 'Failed to process pending deliveries', {
      error: error.message,
      stack: error.stack,
    });
    throw error;
  }
}

/**
 * Start the change-stream driven INBOUND COMMUNICATION queue worker.
 */
function startPendingDeliveriesWorker() {
  const enabled = config.worker?.enabled ?? true;

  if (!enabled) {
    log('info', 'Pending deliveries worker disabled via config');
    setWorkerState('pendingDeliveriesWorker', {
      enabled: false,
      running: false,
      intervalMs: null,
    });
    return;
  }

  log('info', 'Starting pending deliveries worker');

  if (workerTimer) {
    clearTimeout(workerTimer);
    workerTimer = null;
  }

  setWorkerState('pendingDeliveriesWorker', {
    enabled: true,
    eventDriven: true,
    running: true,
    startedAt: new Date(),
    intervalMs: null,
    meta: {
      batchSize: 10,
    },
  });

  stopping = false;
  wakeup.start();
  schedule(0);
  closeFinishedRequestLogs({ shouldStop: () => stopping })
    .catch((error) => log('warn', 'Could not close old message request logs', { error: error.message }));
}

async function stopPendingDeliveriesWorker() {
  stopping = true; // no new claims; the job being sent finishes
  await wakeup.stop();
  if (workerTimer) {
    clearTimeout(workerTimer);
    workerTimer = null;
  }
  let waitTimer;
  const finished = await Promise.race([
    currentBatch.then(() => true),
    new Promise((resolve) => { waitTimer = setTimeout(() => resolve(false), STOP_WAIT_MS); }),
  ]);
  clearTimeout(waitTimer);
  if (!finished) log('warn', 'Pending deliveries worker stopped while a job was still running; its lease will expire');
  stopWorker('pendingDeliveriesWorker');
  log('info', 'Pending deliveries worker stopped');
}

module.exports = {
  processPendingDeliveries,
  startPendingDeliveriesWorker,
  stopPendingDeliveriesWorker,
};
