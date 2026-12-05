'use strict';

const mongodb = require('../mongodb');
const realtime = require('./realtime');
const { hub, setStreamReady } = realtime;
const { log } = require('../logger');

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
  'scheduled_job_logs', 'error_logs', 'integration_revisions', 'org_units',
]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function viewForCollection(name) {
  if (name === 'scheduled_jobs' || name === 'stage_jobs' || name === 'scheduled_integrations' || name === 'scheduled_job_logs') return 'scheduled-jobs';
  if (name === 'pending_events' || name === 'pending_deliveries' || name === 'execution_logs') return 'logs';
  if (['failed_deliveries'].includes(name)) return 'dlq';
  if (['alert_center_logs', 'alert_channels'].includes(name)) return 'alerts';
  if (['lookups', 'lookup_types'].includes(name)) return 'lookups';
  if (['integration_templates'].includes(name)) return 'templates';
  if (['event_types'].includes(name)) return 'event-catalog';
  if (['audit_logs', 'admin_audit'].includes(name)) return 'audit';
  if (['user_activities'].includes(name)) return 'user-activity';
  if (['users', 'roles', 'api_keys', 'organizations', 'org_units'].includes(name)) return 'admin';
  if (['ui_config', 'instance_settings', 'instance_settings_history'].includes(name)) return 'settings';
  if (['error_logs'].includes(name)) return 'system-logs';
  if (['integration_configs', 'event_source_configs', 'inbound_integrations', 'integration_revisions'].includes(name)) return 'integrations';
  return 'all';
}

function orgIdFromChange(change) {
  const value = change.fullDocument?.orgId;
  const orgId = Number(value);
  return Number.isInteger(orgId) && orgId > 0 ? orgId : null;
}

function createRealtimeChangePublisher({ getDb = mongodb.getDbSafe, wait = sleep, logger = log } = {}) {
  let stopped = true;
  let task = null;
  let stream = null;
  let lastResumeToken = null;
  let cancelDelay = null;
  let delayTimer = null;
  const watermarks = new Map();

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
      const views = ['execution_logs', 'pending_events', 'pending_deliveries'].includes(collection)
        ? ['logs', 'dashboard'] : [viewForCollection(collection)];
      views.forEach((view) => hub.publish({ orgId, view, collection }));
    }
    await db.collection('realtime_checkpoints').updateOne(
      { _id: CHECKPOINT_ID },
      { $set: { resumeToken: lastResumeToken, updatedAt: new Date() } },
      { upsert: true }
    );
  }

  async function detectStandaloneChanges(db) {
    for (const collectionName of WATCHED_COLLECTIONS) {
      let latest;
      try {
        latest = await db.collection(collectionName).find({}, { projection: { _id: 1, orgId: 1, updatedAt: 1, createdAt: 1 } })
          .sort({ updatedAt: -1, createdAt: -1, _id: -1 }).limit(100).toArray();
      } catch (_error) { continue; }
      const watermark = latest.map((doc) => `${doc._id}:${doc.updatedAt?.getTime?.() || doc.updatedAt || doc.createdAt?.getTime?.() || ''}`).join('|');
      if (watermarks.has(collectionName) && watermarks.get(collectionName) !== watermark) {
        for (const doc of latest) {
          const orgId = Number(doc.orgId);
          if (Number.isInteger(orgId) && orgId > 0) hub.publish({ orgId, view: viewForCollection(collectionName), collection: collectionName });
        }
      }
      watermarks.set(collectionName, watermark);
    }
  }

  async function runStandalone() {
    const db = await getDb();
    setStreamReady(true, 'standalone');
    logger('info', 'Realtime standalone change detector active');
    while (!stopped) {
      await detectStandaloneChanges(db);
      await pause(2_000);
    }
  }

  async function run() {
    let backoffMs = 1_000;
    while (!stopped) {
      try {
        await consume();
        backoffMs = 1_000;
      } catch (error) {
        setStreamReady(false);
        const standalone = [40573, 20].includes(Number(error.code)) || /replica set|change stream.*not supported/i.test(error.message || '');
        if (standalone) {
          try { await runStandalone(); } catch (fallbackError) { logger('warn', 'Realtime standalone detector failed', { error: fallbackError.message }); }
          continue;
        }
        logger('warn', 'Realtime Mongo change stream unavailable; retrying', {
          error: error.message,
          code: error.code || null,
        });
        if ([260, 286].includes(Number(error.code)) || error.codeName === 'ChangeStreamHistoryLost') {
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
