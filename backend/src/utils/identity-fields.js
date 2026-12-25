'use strict';

/**
 * Fields that say which record this is, whose it is and what kind it is. The server
 * sets them; a save from the console or the API never changes them, whatever it sends.
 */
const IDENTITY_FIELDS = new Set(['_id', 'orgId', 'direction', 'createdAt', 'createdBy']);

/** Copy of `patch` without identity fields (also when written as a dotted path). */
function withoutIdentityFields(patch) {
  return Object.fromEntries(Object.entries(patch || {}).filter(([key]) => !isIdentityPath(key)));
}

const isIdentityPath = (path) => IDENTITY_FIELDS.has(String(path).split('.')[0]);

// Settings of a scheduled job that decide which database it reads or writes. Only the job
// routes save them, after services/scheduled-job-guard has checked who is asking.
const JOB_TARGET_FIELDS = new Set(['dataSource', 'destination', 'destinationType']);
const isJobTargetPath = (path) => JOB_TARGET_FIELDS.has(String(path).split('.')[0]);

/** Copy of a general integration patch without those settings. */
function withoutJobTargets(patch) {
  return Object.fromEntries(Object.entries(patch || {}).filter(([key]) => !isJobTargetPath(key)));
}

module.exports = { withoutIdentityFields, isIdentityPath, withoutJobTargets, isJobTargetPath };
