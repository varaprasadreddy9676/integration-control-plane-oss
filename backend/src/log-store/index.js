'use strict';

const { createClickHouseClient } = require('./clickhouse/client');
const { ensureVersionedSchema } = require('./clickhouse/schema');
const { createDeliveryLogWriter } = require('./clickhouse/writer');
const { createLogShipper } = require('./shipper');
const { createMongoStore, createClickHouseStore } = require('./store');

let state = null;
function logEvent(event, detail) {
  try { require('../logger').log(event === 'failed' ? 'warn' : 'debug', 'ClickHouse log shipper', { event, ...detail }); } catch (_e) {}
}

function initLogsStore({ config = require('../config'), reset = false, deps = {} } = {}) {
  if (state && !reset) return state;
  const logsConfig = config.logs || {};
  const clickhouse = logsConfig.clickhouse || {};
  const wantsClickHouse = String(logsConfig.store || '').toLowerCase() === 'clickhouse';
  if (wantsClickHouse && !clickhouse.url) throw new Error('LOGS_STORE=clickhouse requires CLICKHOUSE_URL');
  const mongo = deps.mongoStore || createMongoStore({ logs: deps.logs, health: deps.health });
  let clickhouseStore = null; let writer = null; let client = null; let shipper = null;
  // The shipper and client exist whenever ClickHouse is configured, so the copy
  // fills while reads still use MongoDB (the documented cutover step 2).
  if (clickhouse.url) {
    client = deps.client || createClickHouseClient(clickhouse);
    clickhouseStore = deps.clickhouseStore || createClickHouseStore({ client, table: clickhouse.table });
    writer = deps.writer || createDeliveryLogWriter({ client, table: clickhouse.table, batchSize: clickhouse.batchSize, flushIntervalMs: clickhouse.flushIntervalMs, onEvent: logEvent });
    shipper = deps.shipper || createLogShipper({ db: deps.db, client, writer, table: clickhouse.table, batchSize: clickhouse.batchSize, pollIntervalMs: clickhouse.shipperIntervalMs, leaseMs: clickhouse.shipperLeaseMs, mode: clickhouse.shipperMode, log: (level, message, detail) => logEvent(level === 'warn' ? 'failed' : 'queued', { message, ...detail }) });
  }
  const active = wantsClickHouse && clickhouseStore ? clickhouseStore : mongo;
  async function readStore() {
    if (!wantsClickHouse || !clickhouseStore) return mongo;
    try { return await client.ping() ? clickhouseStore : mongo; }
    catch (_error) { return mongo; }
  }
  const shipperEnabled = Boolean(shipper);
  state = {
    kind: active.kind,
    trace: async (id, orgId) => (await readStore()).trace(id, orgId),
    health: async (orgId) => (await readStore()).health(orgId),
    summary: async (orgId, filters) => (await readStore()).summary(orgId, filters),
    stats: async (orgId, options) => { const selected = await readStore(); return selected.stats ? selected.stats(orgId, options) : null; },
    async ensureSchema() {
      if (!client) return { ok: false, reason: 'ClickHouse disabled' };
      try { await ensureVersionedSchema(client, clickhouse.database, clickhouse.table); return { ok: true }; }
      catch (error) { logEvent('failed', { stage: 'schema', error: error.message }); return { ok: false, error: error.message }; }
    },
    async startShipper() {
      if (!shipper) return null;
      const schema = await this.ensureSchema();
      if (!schema.ok) logEvent('failed', { stage: 'shipper-schema', error: schema.error || schema.reason });
      return shipper.start();
    },
    shipperEnabled,
    ready: async () => (await readStore()).ready(),
    status: async () => shipper ? shipper.status() : { queued: 0, written: 0, failed: 0, lagSeconds: null, mode: 'disabled', leaseOwner: null, lastError: null },
    async shutdown() { if (shipper) await shipper.stop(); if (writer) await writer.stop(); },
    _writer: writer, _shipper: shipper, _client: client, _mongo: mongo, _clickhouse: clickhouseStore,
  };
  return state;
}

function getLogsStore() { return initLogsStore(); }
function resetLogsStore() { state = null; }
module.exports = { initLogsStore, getLogsStore, resetLogsStore };
