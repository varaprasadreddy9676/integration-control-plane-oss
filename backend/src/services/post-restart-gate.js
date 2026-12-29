'use strict';

/**
 * Post-restart check: after every restart or deploy, prove the gateway really
 * works, not only that the process answers. Each check returns
 * { name, ok, detail } and the whole gate is ok only when all are.
 *
 *  1. workers       every worker running (or deliberately paused)
 *  2. sources       every active event source running, connected, at its configured concurrency
 *  3. checkpoints   sources with events waiting move past them while we watch
 *  4. credentials   every stored credential of every active integration decrypts
 *  5. delivery      a synthetic event goes through the real delivery engine to the
 *                   gateway's own in-process destination and is logged as delivered
 *  6. unfinished    no event left RECEIVED/PROCESSING past the limit (dropped mid-way)
 */

const crypto = require('crypto');
const mongodb = require('../mongodb');
const config = require('../config');
const { getWorkersStatus } = require('../worker-heartbeat');
const { isEncrypted, decryptSecrets } = require('../utils/secrets-at-rest');
const selfCheck = require('./self-check-target');

const OK_WORKER_STATES = new Set(['healthy', 'starting', 'disabled', 'paused']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isPaused() {
  return Boolean(config.sending && config.sending.paused);
}

function checkWorkers() {
  const workers = Object.values(getWorkersStatus() || {});
  const bad = workers.filter((w) => !OK_WORKER_STATES.has(w.status));
  return {
    name: 'workers',
    ok: bad.length === 0,
    detail: bad.length
      ? `Not running: ${bad.map((w) => `${w.workerName} (${w.status})`).join(', ')}`
      : `${workers.length} workers ${isPaused() ? 'running or paused' : 'running'}`,
  };
}

async function sourceSnapshot(manager) {
  const status = await manager.getStatus();
  const byOrg = new Map();
  for (const adapter of status?.adapters || []) byOrg.set(Number(adapter.orgId), adapter);
  return byOrg;
}

async function checkSources(manager, listActiveConfigs) {
  if (isPaused()) return { name: 'sources', ok: true, detail: 'Skipped: sending is paused, sources are not started' };
  const configs = await listActiveConfigs();
  const running = await sourceSnapshot(manager);
  const problems = [];
  for (const cfg of configs) {
    const orgId = Number(cfg.orgId);
    const adapter = running.get(orgId);
    // HTTP push has no connection of its own to check: 'not_applicable' is healthy.
    if (!adapter) { problems.push(`org ${orgId}: not running`); continue; }
    if (adapter.connectionStatus && !['connected', 'unknown', 'not_applicable'].includes(adapter.connectionStatus)) problems.push(`org ${orgId}: ${adapter.connectionStatus}`);
    if (adapter.configuredConcurrency != null && adapter.concurrency != null && Number(adapter.configuredConcurrency) !== Number(adapter.concurrency)) {
      problems.push(`org ${orgId}: concurrency ${adapter.concurrency}, configured ${adapter.configuredConcurrency}`);
    }
  }
  return { name: 'sources', ok: problems.length === 0, detail: problems.length ? problems.join('; ') : `${configs.length} active sources running` };
}

async function checkCheckpoints(manager, observeMs) {
  if (isPaused()) return { name: 'checkpoints', ok: true, detail: 'Skipped: sending is paused' };
  const before = await sourceSnapshot(manager);
  const waiting = [...before.values()].filter((a) => Number(a.lastRowsFetched) > 0);
  if (waiting.length === 0) return { name: 'checkpoints', ok: true, detail: 'No source has events waiting' };
  await sleep(observeMs);
  const after = await sourceSnapshot(manager);
  const stuck = waiting.filter((a) => {
    const later = after.get(Number(a.orgId));
    return !later || String(later.lastCheckpoint) === String(a.lastCheckpoint);
  });
  return {
    name: 'checkpoints',
    ok: stuck.length === 0,
    detail: stuck.length
      ? `Did not move in ${Math.round(observeMs / 1000)}s with events waiting: ${stuck.map((a) => `org ${a.orgId} at ${a.lastCheckpoint}`).join(', ')}`
      : `${waiting.length} busy sources moved in ${Math.round(observeMs / 1000)}s`,
  };
}

/** Raw read (a database command bypasses the decrypting layer), then try each secret. */
async function checkCredentials() {
  const db = await mongodb.getDbSafe();
  const docs = [];
  let reply = await db.command({ find: 'integration_configs', filter: { isActive: true }, batchSize: 500 });
  docs.push(...reply.cursor.firstBatch);
  while (reply.cursor.id && String(reply.cursor.id) !== '0') {
    reply = await db.command({ getMore: reply.cursor.id, collection: 'integration_configs', batchSize: 500 });
    docs.push(...reply.cursor.nextBatch);
  }
  let secrets = 0;
  const failing = new Set();
  const walk = (value, id) => {
    if (typeof value === 'string') {
      if (!isEncrypted(value)) return;
      secrets += 1;
      if (decryptSecrets(value) === null) failing.add(id);
      return;
    }
    if (value && typeof value === 'object') Object.values(value).forEach((child) => walk(child, id));
  };
  for (const doc of docs) walk(doc, `${doc.name || doc._id} (org ${doc.orgId})`);
  return {
    name: 'credentials',
    ok: failing.size === 0,
    detail: failing.size
      ? `Cannot decrypt credentials of: ${[...failing].slice(0, 10).join(', ')}${failing.size > 10 ? ` and ${failing.size - 10} more` : ''}`
      : `${secrets} stored credentials of ${docs.length} active integrations decrypt`,
  };
}

async function checkDelivery(orgId) {
  if (isPaused()) return { name: 'delivery', ok: true, detail: 'Skipped: sending is paused' };
  const { deliverSingleAction } = require('../processor/delivery-engine');
  const eventId = `gateway-self-check-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const integration = {
    id: 'gateway-self-check', name: 'Gateway self-check', orgId, direction: 'OUTBOUND',
    targetUrl: selfCheck.URL_ECHO, httpMethod: 'POST', outgoingAuthType: 'NONE', retryCount: 0, timeoutMs: 5000,
  };
  const action = { name: 'Self-check', targetUrl: selfCheck.URL_ECHO, httpMethod: 'POST' };
  const evt = { id: eventId, eventId, event_type: 'GATEWAY_SELF_CHECK', orgId, payload: { selfCheck: true, at: new Date().toISOString() }, attempt_count: 0 };
  const result = await deliverSingleAction(integration, action, evt, 0, 0, eventId, null, {
    extraHeaders: { [selfCheck.HEADER]: selfCheck.token },
    noDlq: true,
    skipDuplicateGuard: true,
  });
  if (!result || result.status !== 'SUCCESS') {
    return { name: 'delivery', ok: false, detail: `Synthetic delivery ended ${result ? result.status : 'without a result'}` };
  }
  const db = await mongodb.getDbSafe();
  const logged = result.logId
    ? await db.collection('execution_logs').findOne({ _id: mongodb.toObjectId(result.logId) || result.logId }, { projection: { status: 1 } })
    : null;
  return {
    name: 'delivery',
    ok: Boolean(logged && logged.status === 'SUCCESS'),
    detail: logged ? `Synthetic event delivered and logged (log ${result.logId})` : 'Synthetic event was sent but no delivery log was found',
  };
}

async function checkUnfinishedEvents() {
  const { findUnfinished, UNFINISHED_AFTER_MINUTES } = require('./unfinished-events');
  const db = await mongodb.getDbSafe();
  const groups = await findUnfinished(db, { olderThan: new Date(Date.now() - UNFINISHED_AFTER_MINUTES * 60000) });
  const total = groups.reduce((sum, g) => sum + g.count, 0);
  return {
    name: 'unfinished',
    ok: total === 0,
    detail: total
      ? `${total} event(s) never finished: ${groups.map((g) => `org ${g._id}: ${g.count}`).join(', ')}`
      : `No event left unfinished past ${UNFINISHED_AFTER_MINUTES} minutes`,
  };
}

async function pickSelfCheckOrg() {
  const configured = Number(process.env.SELF_CHECK_ORG_ID);
  if (Number.isFinite(configured) && configured > 0) return configured;
  const db = await mongodb.getDbSafe();
  const org = await db.collection('organizations').find({}, { projection: { orgId: 1 } }).sort({ orgId: 1 }).limit(1).next();
  return org ? Number(org.orgId) : null;
}

async function runPostRestartGate({ observeMs = 60000 } = {}) {
  const { getDeliveryWorkerManager } = require('../processor/delivery-worker-manager');
  const { listActiveConfigs } = require('../data/event-sources');
  const manager = getDeliveryWorkerManager();
  const guard = async (name, fn) => {
    try { return await fn(); } catch (error) { return { name, ok: false, detail: `Check failed to run: ${error.message}` }; }
  };
  const orgId = await pickSelfCheckOrg().catch(() => null);
  const checks = [
    await guard('workers', async () => checkWorkers()),
    await guard('sources', () => checkSources(manager, listActiveConfigs)),
    await guard('checkpoints', () => checkCheckpoints(manager, observeMs)),
    await guard('credentials', () => checkCredentials()),
    await guard('unfinished', () => checkUnfinishedEvents()),
    await guard('delivery', () => (orgId ? checkDelivery(orgId) : { name: 'delivery', ok: false, detail: 'No organization to run the synthetic delivery in (set SELF_CHECK_ORG_ID)' })),
  ];
  return { ok: checks.every((c) => c.ok), paused: isPaused(), at: new Date().toISOString(), checks };
}

module.exports = { runPostRestartGate, checkUnfinishedEvents, checkWorkers, checkSources, checkCheckpoints, checkCredentials, checkDelivery };
