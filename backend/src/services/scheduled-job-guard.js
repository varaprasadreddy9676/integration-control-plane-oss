'use strict';

/**
 * What a scheduled job may be saved with.
 *
 * Some job settings reach databases the gateway itself is connected to: a SQL source without
 * a host runs on the gateway's shared MySQL connection, SQL_WRITE and MONGODB_WRITE write
 * through the gateway's own connections, and allowUnsafeQuery lifts the read-only check. None
 * of them is limited to one organization, so only a super admin may set them. The gateway's
 * own collections are refused for everyone.
 *
 * Checked when a job is saved or a data source is tested, never when a job runs. A setting
 * that is the same as the stored one passes, so an existing job stays editable.
 */

const config = require('../config');
const { stableStringify } = require('../stages/store/definitions');
const { isJobTargetPath } = require('../utils/identity-fields');
const { resolveSecretReferences, replaceVariables } = require('./data-source-executor');

// Every collection the gateway keeps for itself. scheduled-job-guard.test.js fails when the
// code starts using a collection that is not listed here.
const SYSTEM_COLLECTIONS = new Set([
  'activity_rate_limits', 'admin_audit', 'admin_audit_export_jobs', 'alert_center_export_jobs', 'alert_center_logs',
  'alert_channels', 'alert_episodes', 'api_keys', 'api_rate_limits', 'audit_export_jobs', 'audit_logs', 'backup_cleanups',
  'backup_restores', 'backup_runs', 'backup_settings', 'backup_state', 'communication_sender_profiles',
  'connection_profiles', 'counters', 'credential_placeholders', 'daily_report_config', 'daily_report_logs',
  'dashboard_analytics_rollup_locks', 'dashboard_analytics_rollup_meta', 'dashboard_analytics_rollups',
  'delivery_attempts', 'delivery_follow_ups', 'delivery_keys', 'error_logs', 'event_audit', 'event_audit_export_jobs',
  'event_source_configs', 'event_types', 'execution_logs', 'failed_deliveries', 'failure_report_state',
  'gateway_secrets', 'held_outbound_deliveries', 'inbound_request_dedup', 'instance_settings',
  'instance_settings_history', 'integration_configs', 'integration_drafts', 'integration_held_events',
  'integration_hold_sequences', 'integration_providers', 'integration_revisions', 'integration_templates',
  'log_export_jobs', 'log_store_checkpoint', 'log_store_lease', 'lookup_export_jobs', 'lookups', 'oidc_exchange_codes',
  'oidc_login_states', 'operations', 'ops_recover_replays', 'ops_recovery_jobs', 'org_units', 'organizations',
  'overview_acknowledgements', 'pending_deliveries', 'pending_events', 'portal_access_profiles',
  'post_restart_check_runs', 'processed_events', 'rate_limits', 'realtime_checkpoints', 'replay_operations', 'roles',
  'saved_views', 'scheduled_cancel_tombstones', 'scheduled_integrations', 'scheduled_job_locks', 'scheduled_job_logs', 'scheduled_job_state', 'scheduled_job_ticks',
  'scheduler_locks', 'scheduler_state', 'setup_audit', 'setup_locks', 'source_checkpoints', 'source_cutovers',
  'sso_providers', 'stage_dedupe_keys', 'stage_definitions', 'stage_event_waiters', 'stage_jobs', 'stage_limits',
  'stage_runs', 'stage_shadow', 'stage_state', 'stage_throttle_windows', 'system_config', 'system_log_export_jobs',
  'ui_config', 'user_activities', 'users', 'worker_checkpoint', 'workspace_preferences',
]);
// Copies the maintenance scripts make of the collections above (…_plaintext_backup_<time>, …_backup_<time>).
const isSystemCollection = (name) => {
  const value = String(name || '').trim();
  if (value.startsWith('system.')) return true;
  if (SYSTEM_COLLECTIONS.has(value)) return true;
  return /backup/i.test(value) && [...SYSTEM_COLLECTIONS].some((owned) => value.startsWith(`${owned}_`));
};

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0']);

function mongoHosts(uri) {
  const match = /^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)/i.exec(String(uri || '').trim());
  if (!match) return [];
  return match[1].split(',').map((entry) => {
    const [, host, port] = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(entry.trim()) || [null, entry.trim(), null];
    const name = host.toLowerCase();
    return `${LOOPBACK.has(name) ? 'localhost' : name}:${port || '27017'}`;
  });
}

const upper = (value) => String(value || '').trim().toUpperCase();
const orNull = (value) => (value === undefined || value === '' ? null : value);

// Only what changes where the query goes and what it does; a form that resubmits the same
// source with an empty field added or dropped has not changed it.
function sourceIdentity(source) {
  if (!source || typeof source !== 'object') return null;
  return {
    type: { MYSQL: 'SQL', MONGO: 'MONGODB', HTTP: 'API' }[upper(source.type)] || upper(source.type),
    connectionString: orNull(source.connectionString),
    host: orNull(source.host || source.hostname),
    port: orNull(source.port) === null ? null : String(source.port),
    username: orNull(source.username || source.user),
    password: orNull(source.password),
    database: orNull(source.database),
    collection: orNull(source.collection),
    query: orNull(source.query),
    pipeline: orNull(source.pipeline),
    allowUnsafeQuery: source.allowUnsafeQuery === true,
  };
}

function destinationIdentity(job) {
  const destination = job?.destination || {};
  return {
    type: upper(job?.destinationType) || 'HTTP_API',
    query: orNull(destination.query),
    params: orNull(destination.params),
    collection: orNull(destination.collection),
    operation: String(destination.operation || 'insert').toLowerCase(),
    filter: orNull(destination.filter),
  };
}

const same = (a, b) => stableStringify(a) === stableStringify(b);

/** Collection names an aggregation reads or writes besides its own. */
function pipelineCollections(value, out = []) {
  if (Array.isArray(value)) value.forEach((item) => pipelineCollections(item, out));
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (['from', 'coll', 'into', '$out', '$merge', '$unionWith'].includes(key) && typeof child === 'string') out.push(child);
      pipelineCollections(child, out);
    }
  }
  return out;
}

async function isGatewayDatabase(source, orgId) {
  // The real address can sit in a secret; an unreadable secret cannot run either.
  let uri = source.connectionString;
  try {
    uri = await resolveSecretReferences(uri, orgId);
  } catch (_error) {
    // Judge the text as written.
  }
  uri = replaceVariables(uri, { config: { orgId } });
  const own = new Set(mongoHosts(config.mongodb?.uri));
  return mongoHosts(uri).some((host) => own.has(host));
}

const refusal = (statusCode, code, message, path) => ({ statusCode, code, message, path });
const superAdminOnly = (what, path) =>
  refusal(403, 'SUPER_ADMIN_REQUIRED', `Only a super admin can ${what}.`, path);
const ownCollection = (path) =>
  refusal(400, 'SYSTEM_COLLECTION', 'This collection belongs to the gateway itself. Choose another collection.', path);

async function sourceProblem(source, { orgId, isSuperAdmin }) {
  const type = sourceIdentity(source).type;
  if (type === 'SQL') {
    if (isSuperAdmin) return null;
    if (source.allowUnsafeQuery === true) return superAdminOnly('turn off the read-only check of a SQL query', 'dataSource');
    if (!source.connectionString && !source.host && !source.hostname) {
      return superAdminOnly('use the shared database connection. Enter the connection details of your own database', 'dataSource');
    }
  }
  if (type === 'MONGODB' && source.connectionString && (await isGatewayDatabase(source, orgId))) {
    if ([source.collection, ...pipelineCollections(source.pipeline)].some(isSystemCollection)) return ownCollection('dataSource');
    if (!isSuperAdmin) return superAdminOnly("read from the gateway's own database", 'dataSource');
  }
  return null;
}

function destinationProblem(job, { isSuperAdmin }) {
  const type = destinationIdentity(job).type;
  if (type === 'MONGODB_WRITE') {
    const collection = job.destination?.collection;
    if (collection !== undefined && collection !== null && typeof collection !== 'string') {
      return refusal(400, 'VALIDATION_ERROR', 'The destination collection must be a name.', 'destination');
    }
    if (isSystemCollection(collection)) return ownCollection('destination');
  }
  if (!isSuperAdmin && (type === 'MONGODB_WRITE' || type === 'SQL_WRITE')) {
    return superAdminOnly('send job results straight into a database', 'destination');
  }
  return null;
}

/**
 * The reason `job` may not be saved by `user`, or null.
 * @param {object} job the whole job as it would be stored
 * @param {{ orgId: number, user: object, before?: object|null }} context `before` is the stored job
 * @returns {Promise<{statusCode:number, code:string, message:string, path:string}|null>}
 */
async function findJobProblem(job, { orgId, user, before = null }) {
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  if (job.dataSource && !(before && same(sourceIdentity(job.dataSource), sourceIdentity(before.dataSource)))) {
    const problem = await sourceProblem(job.dataSource, { orgId, isSuperAdmin });
    if (problem) return problem;
  }
  if (!(before && same(destinationIdentity(job), destinationIdentity(before)))) {
    return destinationProblem(job, { isSuperAdmin });
  }
  return null;
}

/** True when a patch reaches inside a guarded setting with a dotted path instead of sending it whole. */
const hasPartialJobTarget = (patch) => Object.keys(patch || {}).some((key) => key.includes('.') && isJobTargetPath(key));

module.exports = { SYSTEM_COLLECTIONS, isSystemCollection, findJobProblem, hasPartialJobTarget };
