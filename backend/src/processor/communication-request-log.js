'use strict';

/**
 * An accepted email or SMS request has two delivery log rows: the request itself (INBOUND, left QUEUED by the
 * route) and one for each send. This closes the first one with the result of its job. It only writes the log.
 */

const executionLogs = require('../data/execution-logs');
const mongodb = require('../mongodb');
const { log } = require('../logger');

const WAITING = { direction: 'INBOUND', status: 'QUEUED' };
const FINISHED = ['COMPLETED', 'FAILED'];
const BATCH = 200;

async function closeRow(db, row, job) {
  const ref = { executionLogId: row._id, traceId: row.traceId, orgId: row.orgId, integrationConfigId: row.integrationConfigId };
  const finishedAt = job.completedAt || job.failedAt || job.lastAttemptAt || new Date();
  if (job.status === 'COMPLETED') {
    await executionLogs.updateExecutionLog(ref, { status: 'success', finishedAt });
    return;
  }
  const send = await db.collection('execution_logs').findOne(
    { traceId: job.traceId, orgId: job.orgId, direction: 'COMMUNICATION', status: 'FAILED' },
    { sort: { createdAt: -1 }, projection: { errorMessage: 1 } }
  );
  const errorMessage = job.error || send?.errorMessage || 'The message could not be sent';
  await executionLogs.updateExecutionLog(ref, { status: 'failed', finishedAt, errorMessage, error: { message: errorMessage }, shouldRetry: false });
}

/** Closes the request row of a job that has just finished. A problem here never affects the message itself. */
async function closeRequestLog(jobId) {
  try {
    const db = await mongodb.getDbSafe();
    const job = await db.collection('pending_deliveries').findOne({ _id: jobId, status: { $in: FINISHED } });
    if (!job?.traceId) return;
    const row = await db.collection('execution_logs').findOne({ ...WAITING, traceId: job.traceId, orgId: job.orgId });
    if (row) await closeRow(db, row, job);
  } catch (error) {
    log('warn', 'Could not close the request log of a finished message', { jobId: String(jobId), error: error.message });
  }
}

/** Closes request rows whose job finished without closing them: rows from before this existed, or after a crash. */
async function closeFinishedRequestLogs({ shouldStop = () => false } = {}) {
  const db = await mongodb.getDbSafe();
  let closed = 0;
  let after = null;
  while (!shouldStop()) {
    const rows = await db.collection('execution_logs')
      .find({ ...WAITING, ...(after ? { _id: { $gt: after } } : {}) }, { projection: { traceId: 1, orgId: 1, integrationConfigId: 1 } })
      .sort({ _id: 1 }).limit(BATCH).toArray();
    if (!rows.length) break;
    after = rows[rows.length - 1]._id;
    const jobs = await db.collection('pending_deliveries')
      .find({ traceId: { $in: rows.map((row) => row.traceId).filter(Boolean) }, status: { $in: FINISHED } }, { projection: { payload: 0, originalPayload: 0 } }).toArray();
    const byRequest = new Map(jobs.map((job) => [`${job.orgId}:${job.traceId}`, job]));
    for (const row of rows) {
      const job = byRequest.get(`${row.orgId}:${row.traceId}`);
      if (!job || shouldStop()) continue;
      await closeRow(db, row, job);
      closed += 1;
    }
  }
  if (closed) log('info', 'Closed the request logs of messages that had already finished', { closed });
  return closed;
}

module.exports = { closeRequestLog, closeFinishedRequestLogs };
