'use strict';

const mongodb = require('../mongodb');
const realtime = require('./realtime');
const { hub, setStreamReady } = realtime;
const { log } = require('../logger');

// The saved stream position is gone (oplog rolled over, or MongoDB cannot find the token: codes 260, 286, 280,
// 136). Keeping it would fail forever; drop it and let the catch-up scan on the next open find the work.
const isResumeTokenLost = (error) => Boolean(error && ([260, 286, 280, 136].includes(Number(error.code))
  || error.codeName === 'ChangeStreamHistoryLost' || /resume token|history lost|oplog.*rollover/i.test(error.message || '')));

const CHECKPOINT_ID = 'console-events';
const WATCHED_COLLECTIONS = new Set([
  'execution_logs',
  'delivery_follow_ups',
  'pending_events',
  'pending_deliveries',
  'scheduled_integrations',
  'scheduled_jobs',
  'stage_jobs',
  'integration_configs', 'event_source_configs', 'inbound_integrations',
  'failed_deliveries', 'alert_center_logs', 'alert_channels', 'lookups',
  'integration_templates', 'event_types', 'users', 'roles', 'api_keys',
  'organizations', 'audit_logs', 'admin_audit', 'user_activities', 'ui_config',
  'instance_settings', 'instance_settings_history', 'event_audit',
  'scheduled_job_logs', 'error_logs', 'integration_revisions', 'integration_drafts', 'org_units',
  'dashboard_analytics_rollups', 'dashboard_analytics_rollup_meta',
  'delivery_failure_health', 'dlq_backlog_health', 'sender_profiles', 'lookup_types',
  'operations', 'integration_hold_release_jobs', 'log_export_jobs', 'event_audit_export_jobs', 'alert_center_export_jobs',
  'system_log_export_jobs', 'admin_audit_export_jobs', 'ops_recovery_jobs',
]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function viewForCollection(name) {
  if (name === 'operations' || name === 'integration_hold_release_jobs') return 'operations';
  if (name === 'scheduled_jobs' || name === 'stage_jobs' || name === 'scheduled_integrations' || name === 'scheduled_job_logs') return 'scheduled-jobs';
  if (name === 'pending_events' || name === 'pending_deliveries' || name === 'execution_logs' || name === 'delivery_follow_ups') return 'logs';
  if (['failed_deliveries'].includes(name)) return 'dlq';
  if (['log_export_jobs', 'ops_recovery_jobs'].includes(name)) return 'logs';
  if (['event_audit_export_jobs', 'admin_audit_export_jobs'].includes(name)) return 'audit';
  if (name === 'alert_center_export_jobs') return 'alerts';
  if (name === 'system_log_export_jobs') return 'system-logs';
  if (['delivery_failure_health', 'dlq_backlog_health'].includes(name)) return 'dlq';
  if (['alert_center_logs', 'alert_channels'].includes(name)) return 'alerts';
  if (['lookups', 'lookup_types'].includes(name)) return 'lookups';
  if (['integration_templates'].includes(name)) return 'templates';
  if (['event_types'].includes(name)) return 'event-catalog';
  if (['audit_logs', 'admin_audit', 'event_audit'].includes(name)) return 'audit';
  if (['user_activities'].includes(name)) return 'user-activity';
  if (['users', 'roles', 'api_keys', 'organizations', 'org_units'].includes(name)) return 'admin';
  if (['ui_config', 'instance_settings', 'instance_settings_history'].includes(name)) return 'settings';
  if (name === 'sender_profiles') return 'settings';
  if (['error_logs'].includes(name)) return 'system-logs';
  if (['integration_configs', 'event_source_configs', 'inbound_integrations', 'integration_revisions', 'integration_drafts'].includes(name)) return 'integrations';
  if (['dashboard_analytics_rollups', 'dashboard_analytics_rollup_meta'].includes(name)) return 'dashboard';
  return 'all';
}

function orgIdFromChange(change) {
  const value = change.fullDocument?.orgId;
  const orgId = Number(value);
  return Number.isInteger(orgId) && orgId > 0 ? orgId : null;
}

function createRealtimeChangePublisher({ getDb = mongodb.getDbSafe, wait = sleep, logger = log } = {}) {
  const changeListeners = new Set();
  let stopped = true;
  let task = null;
  let stream = null;
  let lastResumeToken = null;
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

  function onChange(listener) {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
  }

  async function consume() {
    const db = await getDb();
    const checkpoint = await db.collection('realtime_checkpoints').findOne({ _id: CHECKPOINT_ID });
    if (!lastResumeToken && checkpoint?.resumeToken) lastResumeToken = checkpoint.resumeToken;
    const options = { fullDocument: 'updateLookup' };
    if (lastResumeToken) options.resumeAfter = lastResumeToken;
    stream = db.watch([
      { $match: { 'ns.coll': { $in: [...WATCHED_COLLECTIONS] } } },
    ], options);
    const firstChange = await stream.tryNext();
    setStreamReady(true, 'change-stream');
    logger('info', 'Realtime Mongo change stream connected', { mode: 'change-stream' });
    if (firstChange) await publishChange(db, firstChange);
    for await (const change of stream) {
      if (stopped) break;
      await publishChange(db, change);
    }
    if (stream) await stream.close();
    stream = null;
    if (!stopped) await pause(1_000);
  }

  async function publishChange(db, change) {
    lastResumeToken = change._id;
    const orgId = orgIdFromChange(change);
    if (orgId) {
      const collection = change.ns?.coll;
      let views = [viewForCollection(collection)];
      if (['execution_logs', 'pending_events', 'pending_deliveries', 'delivery_follow_ups'].includes(collection)) {
        views = ['logs', 'dashboard', 'system-status'];
      } else if (collection === 'stage_jobs') {
        views = ['scheduled-jobs', 'stages', 'system-status'];
      } else if (['integration_configs', 'event_types', 'event_source_configs', 'inbound_integrations'].includes(collection)) {
        views = [viewForCollection(collection), 'stages', 'system-status'];
      } else if (['scheduled_jobs', 'failed_deliveries', 'ops_recovery_jobs'].includes(collection)) {
        views = [viewForCollection(collection), 'system-status'];
      }
      views.forEach((view) => hub.publish({ orgId, view, collection }));
    }
    for (const listener of changeListeners) {
      try { listener({ collection: change.ns?.coll, orgId, operation: change.operationType, document: change.fullDocument }); }
      catch (error) { logger('warn', 'Realtime change listener failed', { error: error.message }); }
    }
    await db.collection('realtime_checkpoints').updateOne(
      { _id: CHECKPOINT_ID },
      { $set: { resumeToken: lastResumeToken, updatedAt: new Date() } },
      { upsert: true }
    );
  }

  async function run() {
    let backoffMs = 1_000;
    while (!stopped) {
      try {
        await consume();
        backoffMs = 1_000;
      } catch (error) {
        setStreamReady(false);
        logger('warn', 'Realtime Mongo change stream unavailable; retrying', {
          error: error.message,
          code: error.code || null,
        });
        if (isResumeTokenLost(error)) {
          try {
            const db = await getDb();
            await db.collection('realtime_checkpoints').updateOne(
              { _id: CHECKPOINT_ID },
              { $unset: { resumeToken: '' }, $set: { updatedAt: new Date() } }
            );
            lastResumeToken = null;
          } catch (_checkpointError) { /* clients refresh their current snapshots after reconnect */ }
        }
        await pause(backoffMs);
        backoffMs = Math.min(30_000, backoffMs * 2);
      }
    }
  }

  return {
    onChange,
    start() {
      if (!realtime.enabled || !stopped) return;
      stopped = false;
      task = run();
      return task;
    },
    async stop() {
      stopped = true;
      cancelDelay?.();
      setStreamReady(false);
      if (stream) await stream.close().catch(() => {});
      stream = null;
      await task;
      task = null;
    },
    get running() { return !stopped; },
  };
}

const realtimeChangePublisher = createRealtimeChangePublisher();
module.exports = { WATCHED_COLLECTIONS, orgIdFromChange, viewForCollection, createRealtimeChangePublisher, realtimeChangePublisher };
