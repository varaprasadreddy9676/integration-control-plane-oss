/**
 * Delivery Worker Manager
 *
 * Manages one event-source adapter instance per org.
 * Each org can have a different source type (mysql, kafka, http_push)
 * configured in the event_source_configs MongoDB collection.
 *
 * For orgs with no explicit config, a global default can be applied
 * only when config.eventSource.applyGlobalDefaultToAllOrgs === true.
 *
 * A MongoDB change stream keeps adapters aligned with organization and source
 * configuration changes.
 */

const crypto = require('crypto');
const config = require('../config');
const data = require('../data');
const db = require('../db'); // shared MySQL pool
const { log, logError } = require('../logger');
const { createEventHandler } = require('./event-handler');
const { MysqlEventSource } = require('../adapters/MysqlEventSource');
const { KafkaEventSource } = require('../adapters/KafkaEventSource');
const { HttpPushAdapter } = require('../adapters/HttpPushAdapter');
const { Hl7MllpEventSource } = require('../adapters/Hl7MllpEventSource');
const eventSourceData = require('../data/event-sources');
const mongodb = require('../mongodb');
const { raiseAlert } = require('../services/notifications/raise-alert');
const { createEventSourceHealthWatcher } = require('../services/event-source-health');
const { sanitizePoolConfig, sanitizeMysqlSourceConfig } = require('../utils/mysql-safety');

/** Tells whether a source's settings changed. One-way: the settings hold database passwords. */
const configFingerprint = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

class DeliveryWorkerManager {
  constructor() {
    // Map<orgId, { adapter, sourceType, configHash }>
    this.adapters = new Map();
    this.desiredState = new Map();
    this.adapterErrors = new Map();
    this.configStream = null;
    this.configReconnectTimer = null;
    this.configReconnectResolve = null;
    this.stopping = false;
    this.configWatchTask = null;
    this.globalSourceType = config.eventSource?.type || null;
    this.applyGlobalDefaultToAllOrgs = config.eventSource?.applyGlobalDefaultToAllOrgs === true;
    this.lastSyncStartedAt = null;
    this.lastSyncFinishedAt = null;
    this.lastSyncErrorAt = null;
    this.lastSyncErrorMessage = null;
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async start() {
    log('info', 'DeliveryWorkerManager starting', {
      globalSourceType: this.globalSourceType,
      applyGlobalDefaultToAllOrgs: this.applyGlobalDefaultToAllOrgs,
    });

    await this._syncAdapters();
    this.stopping = false;
    this.configWatchTask = this._watchConfigChanges();

    // Alert when a source keeps failing (org 783 failed silently for 19 days).
    this.healthWatcher = createEventSourceHealthWatcher({
      getStatus: () => this.getStatus(),
      // Alert Center plus the org's alert channels.
      recordAlert: raiseAlert,
      log,
    });
    this.healthWatcher.start();

    log('info', 'DeliveryWorkerManager started', { activeAdapters: this.adapters.size });
  }

  async stop() {
    log('info', 'DeliveryWorkerManager stopping...');

    this.stopping = true;
    if (this.configReconnectTimer) clearTimeout(this.configReconnectTimer);
    this.configReconnectTimer = null;
    this.configReconnectResolve?.();
    this.configReconnectResolve = null;
    if (this.configStream) await this.configStream.close().catch(() => {});
    this.configStream = null;
    await this.configWatchTask?.catch(() => {});
    this.configWatchTask = null;
    if (this.healthWatcher) {
      this.healthWatcher.stop();
      this.healthWatcher = null;
    }

    const stops = Array.from(this.adapters.values()).map(({ adapter }) =>
      adapter.stop().catch((err) => logError(err, { scope: 'DeliveryWorkerManager.stop' }))
    );
    await Promise.all(stops);
    this.adapters.clear();

    log('info', 'DeliveryWorkerManager stopped');
  }

  async _watchConfigChanges() {
    let delay = 1_000;
    while (!this.stopping) {
      try {
        const mongo = await mongodb.getDbSafe();
        this.configStream = mongo.watch([
          { $match: { 'ns.coll': { $in: ['event_source_configs', 'organizations'] } } },
        ], { fullDocument: 'updateLookup' });
        delay = 1_000;
        // Catch up on configuration changes between startup sync and stream open,
        // and after any stream interruption.
        await this._syncAdapters();
        for await (const _change of this.configStream) {
          if (this.stopping) break;
          await this._syncAdapters();
        }
      } catch (err) {
        if (!this.stopping) logError(err, { scope: 'DeliveryWorkerManager.configWatch' });
      } finally {
        if (this.configStream) await this.configStream.close().catch(() => {});
        this.configStream = null;
      }
      if (this.stopping) break;
      await new Promise((resolve) => {
        this.configReconnectResolve = resolve;
        this.configReconnectTimer = setTimeout(resolve, delay);
      });
      this.configReconnectTimer = null;
      this.configReconnectResolve = null;
      delay = Math.min(30_000, delay * 2);
    }
  }

  // ---------------------------------------------------------------------------
  // Sync: discover orgs and reconcile running adapters
  // ---------------------------------------------------------------------------

  async _syncAdapters() {
    this.lastSyncStartedAt = new Date();
    // 1. Load all active orgs from MongoDB
    let orgs = [];
    try {
      orgs = await data.listOrganizations();
    } catch (err) {
      this.lastSyncErrorAt = new Date();
      this.lastSyncErrorMessage = err.message;
      log('warn', 'Could not load organizations for adapter sync', { error: err.message });
      return;
    }

    if (orgs.length === 0) {
      this.desiredState.clear();
      this.adapterErrors.clear();
      log('info', 'No organizations found; no adapters to start');
      return;
    }

    // 2. Load explicit per-org source configs
    let explicitConfigs = [];
    try {
      explicitConfigs = await eventSourceData.listActiveConfigs();
    } catch (err) {
      this.lastSyncErrorAt = new Date();
      this.lastSyncErrorMessage = err.message;
      log('warn', 'Could not load event_source_configs; using global defaults', { error: err.message });
    }

    const configByOrg = new Map(explicitConfigs.map((c) => [c.orgId, c]));

    if (this.globalSourceType && !this.applyGlobalDefaultToAllOrgs) {
      log('debug', 'Global eventSource.type is configured but not auto-applied to orgs without explicit configs');
    }

    // 3. Determine desired state (orgId → effective config)
    const desired = new Map();
    for (const org of orgs) {
      const orgId = org.orgId;
      if (!orgId) continue;

      const explicit = configByOrg.get(orgId);
      if (explicit) {
        desired.set(orgId, {
          type: explicit.type,
          sourceConfig: explicit.config || {},
          configOrigin: 'explicit',
        });
      } else if (this.globalSourceType && this.applyGlobalDefaultToAllOrgs) {
        // Optional legacy behavior: auto-apply global default to orgs
        // without an explicit per-org config.
        desired.set(orgId, {
          type: this.globalSourceType,
          sourceConfig: this._globalSourceConfig(),
          configOrigin: 'global_default',
        });
      }
    }

    this.desiredState = desired;

    // 4. Stop adapters for orgs no longer desired
    for (const [orgId, entry] of this.adapters) {
      if (!desired.has(orgId)) {
        log('info', `Stopping adapter for removed org ${orgId}`);
        await entry.adapter.stop().catch((err) => logError(err, { scope: `DeliveryWorkerManager.stop[${orgId}]` }));
        this.adapters.delete(orgId);
        this.adapterErrors.delete(orgId);
      }
    }

    // 5. Start adapters for new orgs; restart on config change
    for (const [orgId, { type, sourceConfig, configOrigin }] of desired) {
      const existing = this.adapters.get(orgId);
      const usesSharedPool = type === 'mysql' && (sourceConfig?.useSharedPool !== false);
      const sharedPoolVersion = usesSharedPool ? db.getPoolVersion() : null;
      const hash = configFingerprint({ type, sourceConfig, sharedPoolVersion });

      if (existing && existing.configHash === hash) continue; // no change

      if (existing) {
        // Config changed — stop old, start new
        log('info', `Config changed for org ${orgId}, restarting adapter`);
        await existing.adapter
          .stop()
          .catch((err) => logError(err, { scope: `DeliveryWorkerManager.restart[${orgId}]` }));
        this.adapters.delete(orgId);
      }

      await this._startAdapterForOrg(orgId, type, sourceConfig, hash, configOrigin);
    }

    this.lastSyncFinishedAt = new Date();
    this.lastSyncErrorMessage = null;
    if (this.healthWatcher) await this.healthWatcher.check();
  }

  // ---------------------------------------------------------------------------
  // Adapter creation
  // ---------------------------------------------------------------------------

  async _startAdapterForOrg(orgId, type, sourceConfig, hash, configOrigin = 'explicit') {
    let adapter;

    try {
      adapter = this._createAdapter(orgId, type, sourceConfig);
    } catch (err) {
      this.adapterErrors.set(orgId, {
        orgId,
        sourceType: type,
        configOrigin,
        stage: 'create',
        errorMessage: err.message,
        updatedAt: new Date().toISOString(),
      });
      log('error', `Failed to create ${type} adapter for org ${orgId}`, { error: err.message });
      return;
    }

    const handler = createEventHandler(type);

    try {
      await adapter.start(handler);
      this.adapters.set(orgId, { adapter, sourceType: type, configHash: hash, configOrigin });
      this.adapterErrors.delete(orgId);
      log('info', `Started ${type} adapter for org ${orgId}`);
    } catch (err) {
      this.adapterErrors.set(orgId, {
        orgId,
        sourceType: type,
        configOrigin,
        stage: 'start',
        errorMessage: err.message,
        updatedAt: new Date().toISOString(),
      });
      logError(err, { scope: `DeliveryWorkerManager.start[${orgId}]` });
    }
  }

  _createAdapter(orgId, type, sourceConfig) {
    if (config.security?.demoMode && type !== 'http_push') {
      throw new Error(`Event source type "${type}" is disabled in demo mode`);
    }
    switch (type) {
      case 'mysql': {
        const safeSourceConfig = sanitizeMysqlSourceConfig(sourceConfig || {});
        const pool = safeSourceConfig.useSharedPool !== false ? db.getPool() : this._createMysqlPool(safeSourceConfig);

        if (!pool) {
          throw new Error(
            `MySQL not configured for org ${orgId}. Configure the shared pool or provide dedicated credentials.`
          );
        }

        return new MysqlEventSource({
          orgId,
          pool,
          poolProvider: safeSourceConfig.useSharedPool !== false ? () => db.getPool() : null,
          table: safeSourceConfig.table,
          columnMapping: safeSourceConfig.columnMapping, // fully declared by org via admin UI
          pollIntervalMs: safeSourceConfig.pollIntervalMs || config.worker?.intervalMs,
          batchSize: safeSourceConfig.batchSize || config.worker?.batchSize,
          concurrency: safeSourceConfig.concurrency,
          alerts: safeSourceConfig.alerts,
          sourceReadLagMs: safeSourceConfig.sourceReadLagMs,
          dbTimeoutMs: safeSourceConfig.dbTimeoutMs || config.worker?.dbOperationTimeoutMs,
        });
      }

      case 'kafka':
        return new KafkaEventSource({
          orgId,
          brokers: sourceConfig.brokers || config.kafka?.brokers,
          topic: sourceConfig.topic || config.kafka?.topic,
          groupId: sourceConfig.groupId || `ig-org-${orgId}`,
          clientId: sourceConfig.clientId || config.kafka?.clientId,
          fromBeginning: sourceConfig.fromBeginning ?? config.kafka?.fromBeginning,
          sessionTimeout: sourceConfig.sessionTimeout || config.kafka?.sessionTimeout,
          heartbeatInterval: sourceConfig.heartbeatInterval || config.kafka?.heartbeatInterval,
        });

      case 'http_push':
        return new HttpPushAdapter({ orgId, ...sourceConfig });

      case 'hl7_mllp':
        return new Hl7MllpEventSource({ orgId, ...sourceConfig });

      default:
        throw new Error(`Unknown event source type: "${type}"`);
    }
  }

  _globalSourceConfig() {
    // Build a config object from config.json globals for the default source type
    if (this.globalSourceType === 'mysql') {
      return { useSharedPool: true }; // Use the shared db.getPool()
    }
    if (this.globalSourceType === 'kafka') {
      return {
        brokers: config.kafka?.brokers,
        topic: config.kafka?.topic,
        clientId: config.kafka?.clientId,
        fromBeginning: config.kafka?.fromBeginning,
      };
    }
    if (this.globalSourceType === 'hl7_mllp') {
      return config.hl7Mllp || {};
    }
    return {};
  }

  _createMysqlPool(sourceConfig) {
    // Create a dedicated mysql2 pool for orgs with their own database credentials
    const mysql = require('mysql2/promise');
    const safePoolConfig = sanitizePoolConfig(sourceConfig, 'dedicated');

    return mysql.createPool({
      host: sourceConfig.host,
      port: sourceConfig.port || 3306,
      user: sourceConfig.user,
      password: sourceConfig.password,
      database: sourceConfig.database,
      waitForConnections: true,
      connectionLimit: safePoolConfig.connectionLimit,
      queueLimit: safePoolConfig.queueLimit,
      namedPlaceholders: true,
      connectTimeout: sourceConfig.dbTimeoutMs || config.worker?.dbOperationTimeoutMs || 30000,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
    });
  }

  // ---------------------------------------------------------------------------
  // Status (for health endpoint)
  // ---------------------------------------------------------------------------

  /**
   * Start an org's MySQL source from its newest row, recorded as a cut-over.
   * Works whether the source is running or not (for example while sending is
   * paused during a migration): a stopped source gets a short-lived adapter.
   */
  async cutoverSourceToLatest(orgId, { reason, by } = {}) {
    const running = this.adapters.get(orgId);
    if (running && running.sourceType === 'mysql') return running.adapter.cutoverToLatest({ reason, by });
    if (running) throw Object.assign(new Error(`Cut-over applies to MySQL sources; this org uses ${running.sourceType}`), { statusCode: 400 });
    const saved = await eventSourceData.getConfigForOrg(orgId);
    if (!saved || saved.type !== 'mysql') throw Object.assign(new Error('This org has no MySQL event source'), { statusCode: 404 });
    const adapter = this._createAdapter(orgId, 'mysql', saved.config);
    try {
      return await adapter.cutoverToLatest({ reason, by });
    } finally {
      if (!adapter.poolProvider && adapter.pool && typeof adapter.pool.end === 'function') await adapter.pool.end().catch(() => {});
    }
  }

  /** MySQL polls under way, read from memory: nothing is asked of any source. */
  getPollsInProgress() {
    return [...this.adapters]
      .filter(([, { adapter }]) => adapter instanceof MysqlEventSource && adapter.running && adapter.lastPollStartedAt)
      .map(([orgId, { adapter }]) => ({ orgId, polling: true, lastPollStartedAt: adapter.lastPollStartedAt.toISOString() }));
  }

  async getStatus() {
    const adapters = await Promise.all(
      Array.from(this.adapters.entries()).map(async ([orgId, { adapter, sourceType, configOrigin }]) => {
        let runtimeStatus;
        try {
          runtimeStatus =
            typeof adapter.getRuntimeStatus === 'function'
              ? await adapter.getRuntimeStatus()
              : { adapterName: adapter.getName(), connectionStatus: 'unknown' };
        } catch (error) {
          runtimeStatus = {
            adapterName: adapter.getName(),
            connectionStatus: 'error',
            statusError: error.message,
          };
        }

        return {
          orgId,
          sourceType,
          configOrigin,
          name: adapter.getName(),
          ...runtimeStatus,
        };
      })
    );

    const desiredConfigs = Array.from(this.desiredState.entries()).map(([orgId, desired]) => {
      const adapterError = this.adapterErrors.get(orgId) || null;
      const runningAdapter = adapters.find((adapter) => Number(adapter.orgId) === Number(orgId));
      return {
        orgId,
        sourceType: desired.type,
        configOrigin: desired.configOrigin || 'explicit',
        configured: true,
        state: runningAdapter ? 'running' : (adapterError ? 'error' : 'configured'),
        error: adapterError,
      };
    });

    return {
      count: this.adapters.size,
      lastSyncStartedAt: this.lastSyncStartedAt ? this.lastSyncStartedAt.toISOString() : null,
      lastSyncFinishedAt: this.lastSyncFinishedAt ? this.lastSyncFinishedAt.toISOString() : null,
      lastSyncErrorAt: this.lastSyncErrorAt ? this.lastSyncErrorAt.toISOString() : null,
      lastSyncErrorMessage: this.lastSyncErrorMessage,
      desiredConfigs,
      adapters,
    };
  }
}

// Singleton
let managerInstance = null;

function getDeliveryWorkerManager() {
  if (!managerInstance) {
    managerInstance = new DeliveryWorkerManager();
  }
  return managerInstance;
}

module.exports = { DeliveryWorkerManager, getDeliveryWorkerManager };
