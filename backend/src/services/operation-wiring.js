'use strict';

/**
 * How each kind of background operation reads its own job record and cancels (issue #39). The record in
 * `operations` is the shared list; the job collections stay the source of truth for what happened.
 */

const mongodb = require('../mongodb');
const operations = require('../data/operations');

const EXPORT_STATE = { QUEUED: 'requested', PROCESSING: 'running', COMPLETED: 'completed', FAILED: 'failed' };

// An export: its own job collection holds the status and progress; the file link is the download path.
operations.registerSource('export', async (row) => {
  const collection = row.scope && row.scope.collection;
  if (!collection) return null;
  const job = await (await mongodb.getDbSafe()).collection(collection).findOne({ jobId: row._id, orgId: row.orgId });
  if (!job) return { state: 'outcome_unknown', message: 'The export job is no longer there.' };
  return {
    state: EXPORT_STATE[job.status] || 'running',
    done: job.processedRecords ?? 0,
    total: job.totalRecords || null,
    message: job.status === 'FAILED' ? String(job.errorMessage || 'The export failed').slice(0, 200) : null,
  };
});

// Held events being released: a job that sends them at a set rate.
const RELEASE_STATE = { QUEUED: 'requested', RUNNING: 'running', COMPLETED: 'completed', CANCELLED: 'cancelled', FAILED: 'failed' };
operations.registerSource('held_release', async (row) => {
  const jobs = require('../stages/integration-hold-release-jobs');
  const job = await jobs.get(row._id, row.orgId, row.scope && row.scope.integrationId);
  if (!job) return { state: 'outcome_unknown', message: 'The release job is no longer there.' };
  const failed = Number(job.failed) || 0;
  const base = RELEASE_STATE[job.status] || 'running';
  const state = base === 'completed' && failed > 0 ? 'partially_completed' : base;
  const parts = [];
  if (Number(job.released)) parts.push(`${job.released} sent`);
  if (failed) parts.push(`${failed} failed`);
  if (Number(job.skipped)) parts.push(`${job.skipped} skipped`);
  return { state, done: job.done ?? 0, total: job.total ?? null, message: parts.length ? parts.join(', ') : null };
});
operations.registerCanceller('held_release', async (row) => {
  const jobs = require('../stages/integration-hold-release-jobs');
  const scopeId = row.scope && row.scope.integrationId;
  await jobs.cancel(row._id, row.orgId, scopeId);
  const job = await jobs.get(row._id, row.orgId, scopeId);
  return { done: job ? job.done : row.done };
});

module.exports = {};
