/**
 * MySQL Event Source Adapter (per-org, generic)
 *
 * One instance per org. Knows nothing about the source schema — everything
 * is driven by a columnMapping that maps standard envelope fields to actual
 * column names in whatever table the org uses.
 *
 * Standard event envelope fields (all adapters produce this):
 *   id        — monotonic cursor field (must be auto-increment / sortable)
 *   orgId     — organization identifier used to scope the query
 *   orgUnitId — optional sub-entity identifier
 *   eventType — event type string
 *   payload   — JSON payload object
 *   timestamp — event creation time
 *
 * columnMapping example:
 *   {
 *     id:        "id",
 *     orgId:     "tenant_id",
 *     orgUnitId: "branch_id",
 *     eventType: "event_name",
 *     payload:   "event_data",
 *     timestamp: "created_at"
 *   }
 *
 * Open-source users configure this per-org in event_source_configs:
 *   {
 *     type: "mysql",
 *     config: {
 *       table: "my_events",
 *       columnMapping: {
 *         id:        "event_id",
 *         orgId:     "tenant_id",
 *         eventType: "event_name",
 *         payload:   "event_data"
 *       }
 *     }
 *   }
 */

const { EventSourceAdapter } = require('./EventSourceAdapter');
const mongodb = require('../mongodb');
const { log, logError } = require('../logger');
const { withTimeout } = require('../utils/timeout');
const { updateHeartbeat } = require('../worker-heartbeat');

// Required fields every columnMapping must define.
// There are no hardcoded defaults — each org declares their own schema
// via event_source_configs, configured through the admin UI.
const REQUIRED_MAPPING_FIELDS = ['id', 'orgId', 'eventType', 'payload'];

/**
 * Normalise a filter list config value to a clean string array.
 * Accepts: undefined/null → [], string → split on comma, array → used as-is.
 */
function _parseFilterList(value) {
  if (!value) return [];
  if (Array.isArray(value))
    return value
      .map(String)
      .map((s) => s.trim())
      .filter(Boolean);
  return String(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

class MysqlEventSource extends EventSourceAdapter {
  /**
   * @param {Object} config
   * @param {number}  config.orgId            - Required. The org this adapter serves.
   * @param {Object}  config.pool             - mysql2 pool instance.
   * @param {string}  [config.table]          - Table to poll. Default: 'notification_queue'
   * @param {Object}  [config.columnMapping]  - Maps standard fields to actual column names.
   *                                            Merged with DEFAULT_COLUMN_MAPPING.
   * @param {number}  [config.pollIntervalMs] - Poll interval ms. Default: 5000
   * @param {number}  [config.batchSize]      - Rows per poll. Default: 10
   * @param {number}  [config.concurrency]    - Events processed concurrently. Default: 1
   * @param {number}  [config.dbTimeoutMs]    - Query timeout ms. Default: 30000
   * @param {number}  [config.sourceReadLagMs] - Delay before reading timestamped rows. Default: 0
   */
  constructor(config = {}) {
    super();

    if (!config.orgId) throw new Error('MysqlEventSource: orgId is required');
    if (!config.pool) throw new Error('MysqlEventSource: pool is required');

    this.orgId = config.orgId;
    this.pool = config.pool;
    this.poolProvider = typeof config.poolProvider === 'function' ? config.poolProvider : null;
    this.pollIntervalMs = config.pollIntervalMs || 5000;
    this.batchSize = config.batchSize || 10;
    this.concurrency = Math.max(1, Math.min(20, Number(config.concurrency) || 1));
    // What the source was configured with (before the 1-20 cap), for the health watcher.
    this.configuredConcurrency = config.concurrency == null ? 1 : Number(config.concurrency);
    // Optional per-source alert limits: { stallAfterMinutes, lagAlertMinutes }.
    this.alertSettings = config.alerts && typeof config.alerts === 'object' ? config.alerts : {};
    // Oldest row still waiting: its id and since when (row timestamp, else first seen).
    this.pendingHeadId = null;
    this.pendingSince = null;
    this.dbTimeoutMs = config.dbTimeoutMs || 30000;
    this.sourceReadLagMs = Math.max(0, Math.min(120000, Number(config.sourceReadLagMs) || 0));

    // columnMapping comes entirely from event_source_configs (set per org via admin UI).
    // No hardcoded fallback — each org must declare their own schema.
    this.table = config.table;
    this.mapping = config.columnMapping || {};

    // Optional row filters — if set, appended as IN(...) clauses to _fetchRows.
    // Stored as arrays; accept comma-separated strings for backwards compat.
    this.orgUnitIdFilter = _parseFilterList(config.orgUnitIdFilter);
    this.eventTypeFilter = _parseFilterList(config.eventTypeFilter);

    this._validateMapping();

    // Stable key for source_checkpoints lookup (table + orgId)
    this.sourceIdentifier = `${this.table}:${this.orgId}`;

    this.timer = null;
    this.running = false;
    this.stopped = false;
    this.pollCount = 0;
    this.lastPollStartedAt = null;
    this.lastPollFinishedAt = null;
    this.lastSuccessAt = null;
    this.lastErrorAt = null;
    this.lastErrorMessage = null;
    this.lastRowsFetched = 0;
    this.lastCheckpoint = null;
    this.activeEventId = null;
    this.activeEventStartedAt = null;
    this.consecutiveErrors = 0;
    this.retryBlockedUntil = 0;
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async start(handler) {
    if (this.timer) {
      log('warn', `[MySQL:${this.orgId}] Already started`);
      return;
    }

    this.stopped = false;
    this.pollCount = 0;

    log('info', `[MySQL:${this.orgId}] Starting`, {
      table: this.table,
      mapping: this.mapping,
      pollIntervalMs: this.pollIntervalMs,
      batchSize: this.batchSize,
      concurrency: this.concurrency,
      sourceReadLagMs: this.sourceReadLagMs,
    });

    this.timer = setInterval(async () => {
      if (this.running || this.stopped || Date.now() < this.retryBlockedUntil) return;

      this.running = true;
      this.pollCount++;
      updateHeartbeat('deliveryWorker');
      this.lastPollStartedAt = new Date();

      try {
        await this._pollCycle(handler);
        this.lastPollFinishedAt = new Date();
        this.lastSuccessAt = this.lastPollFinishedAt;
        this.lastErrorMessage = null;
        this.consecutiveErrors = 0;
      } catch (err) {
        this.lastPollFinishedAt = new Date();
        this.lastErrorAt = this.lastPollFinishedAt;
        this.lastErrorMessage = err.message;
        this.consecutiveErrors += 1;
        logError(err, { scope: `MysqlEventSource[${this.orgId}].pollCycle` });
      } finally {
        this.running = false;
      }
    }, this.pollIntervalMs);

    log('info', `[MySQL:${this.orgId}] Started`);
  }

  async stop() {
    if (!this.timer) return;

    log('info', `[MySQL:${this.orgId}] Stopping...`);
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = null;

    const deadline = Date.now() + 30_000;
    while (this.running && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }

    if (this.running) {
      log('warn', `[MySQL:${this.orgId}] Force-stopped while processing`);
    } else {
      log('info', `[MySQL:${this.orgId}] Stopped gracefully`);
    }

    // Orgs with useSharedPool: false get a dedicated pool from
    // DeliveryWorkerManager._createMysqlPool() that only this adapter owns —
    // nothing else closes it, so its idle connections outlive process shutdown
    // (visible as sockets to the DB that stay ESTABLISHED after "MySQL pool
    // closed" has already logged for the *shared* pool). poolProvider is only
    // set for the shared-pool case, so its absence here means this.pool is ours.
    if (!this.poolProvider && this.pool && typeof this.pool.end === 'function') {
      try {
        await this.pool.end();
        log('info', `[MySQL:${this.orgId}] Dedicated pool closed`);
      } catch (err) {
        log('warn', `[MySQL:${this.orgId}] Failed to close dedicated pool`, { error: err.message });
      }
    }
  }

  getName() {
    return `MysqlEventSource[org=${this.orgId}, table=${this.table}]`;
  }

  async getRuntimeStatus() {
    const health = {
      adapterName: this.getName(),
      orgId: this.orgId,
      sourceType: 'mysql',
      table: this.table,
      running: !!this.timer && !this.stopped,
      polling: this.running,
      pollIntervalMs: this.pollIntervalMs,
      batchSize: this.batchSize,
      concurrency: this.concurrency,
      sourceReadLagMs: this.sourceReadLagMs,
      pollCount: this.pollCount,
      lastPollStartedAt: this.lastPollStartedAt ? this.lastPollStartedAt.toISOString() : null,
      lastPollFinishedAt: this.lastPollFinishedAt ? this.lastPollFinishedAt.toISOString() : null,
      lastSuccessAt: this.lastSuccessAt ? this.lastSuccessAt.toISOString() : null,
      lastErrorAt: this.lastErrorAt ? this.lastErrorAt.toISOString() : null,
      lastErrorMessage: this.lastErrorMessage,
      lastRowsFetched: this.lastRowsFetched,
      lastCheckpoint: this.lastCheckpoint,
      activeEventId: this.activeEventId,
      activeEventStartedAt: this.activeEventStartedAt ? this.activeEventStartedAt.toISOString() : null,
      activeEventDurationMs: this.activeEventStartedAt ? Date.now() - this.activeEventStartedAt.getTime() : null,
      consecutiveErrors: this.consecutiveErrors,
      configuredConcurrency: this.configuredConcurrency,
      alertSettings: this.alertSettings,
      pendingSince: this.pendingSince ? this.pendingSince.toISOString() : null,
      connectionStatus: 'unknown',
      connectionProbe: null,
      filters: {
        orgUnitIds: this.orgUnitIdFilter,
        eventTypes: this.eventTypeFilter,
      },
    };

    try {
      const activePool = this.poolProvider ? this.poolProvider() : this.pool;
      if (!activePool || typeof activePool.query !== 'function') {
        health.connectionStatus = 'unavailable';
        health.connectionProbe = { ok: false, error: 'MySQL pool unavailable' };
        return health;
      }

      const startedAt = Date.now();
      await activePool.query('SELECT 1');
      health.connectionStatus = 'connected';
      health.connectionProbe = {
        ok: true,
        responseTimeMs: Date.now() - startedAt,
      };
    } catch (error) {
      health.connectionStatus = 'error';
      health.connectionProbe = {
        ok: false,
        error: error.message,
      };
    }

    return health;
  }

  // ---------------------------------------------------------------------------
  // Poll cycle
  // ---------------------------------------------------------------------------

  async _pollCycle(handler) {
    const checkpoint = await withTimeout(this._getCheckpoint(), this.dbTimeoutMs, `getCheckpoint[${this.orgId}]`);
    this.lastCheckpoint = checkpoint;

    const rows = await withTimeout(this._fetchRows(checkpoint), this.dbTimeoutMs, `fetchRows[${this.orgId}]`);
    this.lastRowsFetched = rows.length;
    this._trackPendingHead(rows);

    if (rows.length === 0) {
      // Detect DB reset: checkpoint ahead of current max id means the source DB
      // was truncated/recreated without resetting the checkpoint. Auto-recover.
      if (checkpoint > 0) {
        const maxId = await withTimeout(this._fetchMaxId(), this.dbTimeoutMs, `fetchMaxId[${this.orgId}]`);
        if (maxId !== null && checkpoint > maxId) {
          log(
            'warn',
            `[MySQL:${this.orgId}] Checkpoint (${checkpoint}) exceeds DB max id (${maxId}) — source DB reset detected. Auto-resetting checkpoint to 0.`
          );
          await this._setCheckpoint(0);
          await this._recordCutover({
            fromId: checkpoint, toId: 0, by: 'system', kind: 'SOURCE_RESET',
            reason: `Source table was reset (newest id ${maxId} is below checkpoint ${checkpoint}): reading again from the start`,
          });
        }
      }
      return;
    }

    log('info', `[MySQL:${this.orgId}] Poll #${this.pollCount}: ${rows.length} events`, {
      checkpoint,
      batchSize: this.batchSize,
    });

    if (this.concurrency <= 1 || rows.length <= 1) {
      for (const row of rows) {
        if (this.stopped) break;
        await this._processRow(row, handler);
      }
      return;
    }

    // Process a bounded number of rows concurrently, but advance the source
    // checkpoint only through the contiguous completed prefix of this batch.
    // This preserves replay safety when a later event finishes before an
    // earlier event or when an earlier event requests a retry.
    const batchState = {
      ids: rows.map((row) => String(row._id)),
      completed: new Set(),
      nextIndex: 0,
      advancePromise: Promise.resolve(),
      error: null,
    };
    let nextIndex = 0;
    const workerCount = Math.min(this.concurrency, rows.length);

    const runWorker = async () => {
      while (!this.stopped && !batchState.error) {
        const index = nextIndex++;
        if (index >= rows.length) return;
        try {
          await this._processRow(rows[index], handler, batchState);
        } catch (error) {
          batchState.error = batchState.error || error;
        }
      }
    };

    // A held row ends the batch only when its neighbours have finished, so the
    // next poll cannot read a row that is still being delivered.
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    if (batchState.error) throw batchState.error;
  }

  async _processRow(row, handler, batchState = null) {
    const event = this._normalizeRow(row);
    if (batchState) event.sourceConcurrency = this.concurrency;
    const ctx = this._createContext(event, batchState);
    this.activeEventId = String(event.id);
    this.activeEventStartedAt = new Date();
    try {
      await handler(event, ctx);
    } finally {
      if (this.activeEventId === String(event.id)) {
        this.activeEventId = null;
        this.activeEventStartedAt = null;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // MySQL query — built entirely from columnMapping, no hardcoded column names
  // ---------------------------------------------------------------------------

  async _fetchRows(checkpoint) {
    const m = this.mapping;

    // Only select columns that exist in the mapping.
    // Optional fields (orgUnitId, timestamp) are selected only if mapped.
    const selects = [
      `${m.id}        AS _id`,
      `${m.orgId}     AS _orgId`,
      `${m.eventType} AS _eventType`,
      `${m.payload}   AS _payload`,
    ];
    if (m.orgUnitId) selects.push(`${m.orgUnitId} AS _orgUnitId`);
    if (m.timestamp) selects.push(`${m.timestamp} AS _timestamp`);

    // Named params (:checkpoint, :orgId) for compatibility with namedPlaceholders pools.
    // LIMIT is inlined as a trusted integer (comes from our own config, never user input).
    const params = { checkpoint, orgId: this.orgId };
    const extraClauses = [];

    // Optional org unit filter: AND orgUnitId_col IN (:ouFilter0, :ouFilter1, ...)
    if (m.orgUnitId && this.orgUnitIdFilter.length > 0) {
      const names = this.orgUnitIdFilter.map((_, i) => `:ouFilter${i}`);
      extraClauses.push(`${m.orgUnitId} IN (${names.join(', ')})`);
      this.orgUnitIdFilter.forEach((v, i) => {
        params[`ouFilter${i}`] = v;
      });
    }

    // Optional event type filter: AND eventType_col IN (:etFilter0, :etFilter1, ...)
    if (m.eventType && this.eventTypeFilter.length > 0) {
      const names = this.eventTypeFilter.map((_, i) => `:etFilter${i}`);
      extraClauses.push(`${m.eventType} IN (${names.join(', ')})`);
      this.eventTypeFilter.forEach((v, i) => {
        params[`etFilter${i}`] = v;
      });
    }

    // Auto-increment IDs can be allocated before their transactions commit.
    // A later ID may therefore become visible before an earlier one. Delay
    // reading timestamped rows so advancing the ID checkpoint cannot skip
    // an earlier transaction that is still committing.
    if (m.timestamp && this.sourceReadLagMs > 0) {
      extraClauses.push(`${m.timestamp} <= :availableBefore`);
      params.availableBefore = new Date(Date.now() - this.sourceReadLagMs);
    }

    const whereExtra = extraClauses.length > 0 ? `\n        AND  ${extraClauses.join('\n        AND  ')}` : '';

    const sql = `
      SELECT ${selects.join(', ')}
      FROM   ${this.table}
      WHERE  ${m.id} > :checkpoint
        AND  ${m.orgId} = :orgId${whereExtra}
      ORDER BY ${m.id} ASC
      LIMIT ${this.batchSize}
    `;

    const executeWithPool = async () => {
      const activePool = this.poolProvider ? this.poolProvider() : this.pool;
      if (!activePool || typeof activePool.execute !== 'function') {
        throw new Error('MySQL pool is not available');
      }
      this.pool = activePool;
      const [rows] = await activePool.execute(sql, params);
      return rows;
    };

    try {
      return await executeWithPool();
    } catch (err) {
      const msg = String(err?.message || '');
      if (msg.includes('Pool is closed') && this.poolProvider) {
        // Shared pool may have been reinitialized; retry once with latest pool.
        return executeWithPool();
      }
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Row → standard event envelope
  // ---------------------------------------------------------------------------

  _trackPendingHead(rows) {
    if (!rows.length) { this.pendingHeadId = null; this.pendingSince = null; return; }
    const head = rows[0];
    if (String(head._id) === String(this.pendingHeadId)) return;
    this.pendingHeadId = head._id;
    const stamped = head._timestamp ? new Date(head._timestamp) : null;
    this.pendingSince = stamped && !Number.isNaN(stamped.getTime()) ? stamped : new Date();
  }

  _normalizeRow(row) {
    const id = row._id;
    const orgId = row._orgId;
    const eventType = row._eventType || '';
    const payload = this._parsePayload(row._payload);

    return {
      id,
      orgId,
      orgUnitRid: row._orgUnitId ?? null,
      event_type: eventType,
      payload,
      eventId: `mysql-${orgId}-${eventType}-${id}`,
      source: 'mysql',
      created_at: row._timestamp ?? new Date(),
    };
  }

  _parsePayload(raw) {
    if (raw === null || raw === undefined) return {};
    if (typeof raw === 'object') return raw;
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }

  // ---------------------------------------------------------------------------
  // Per-org checkpoint in source_checkpoints
  // ---------------------------------------------------------------------------

  async _getCheckpoint() {
    const db = await mongodb.getDbSafe();
    const doc = await db.collection('source_checkpoints').findOne({
      source: 'mysql',
      sourceIdentifier: this.sourceIdentifier,
      orgId: this.orgId,
    });

    if (doc) return doc.lastProcessedId ?? 0;

    // Bootstrap on first run: start from current max so we don't replay history.
    // Recorded as a cut-over so the skipped history is visible, not silent.
    const maxId = await this._fetchMaxId();
    await this._setCheckpoint(maxId);
    log('info', `[MySQL:${this.orgId}] Bootstrapped checkpoint at id=${maxId}`);
    this.lastCheckpoint = maxId;
    await this._recordCutover({ fromId: null, toId: maxId, reason: 'First start: began from the newest row', by: 'system', kind: 'FIRST_START' });
    return maxId;
  }

  async _setCheckpoint(lastProcessedId) {
    const db = await mongodb.getDbSafe();
    this.lastCheckpoint = lastProcessedId;
    await db.collection('source_checkpoints').updateOne(
      { source: 'mysql', sourceIdentifier: this.sourceIdentifier, orgId: this.orgId },
      {
        $set: { lastProcessedId, updatedAt: new Date() },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );
  }

  /**
   * Cut-over: start from the newest row on purpose (for example at go-live).
   * Every row between the old checkpoint and the newest one is skipped, and the
   * skip is recorded with who, when, why and how many rows, never silently.
   */
  async cutoverToLatest({ reason, by } = {}) {
    if (!reason || !String(reason).trim()) throw new Error('A reason is required for a cut-over');
    const db = await mongodb.getDbSafe();
    const existing = await db.collection('source_checkpoints').findOne({
      source: 'mysql', sourceIdentifier: this.sourceIdentifier, orgId: this.orgId,
    });
    const fromId = existing ? existing.lastProcessedId ?? 0 : null;
    const toId = await this._fetchMaxId();
    await this._setCheckpoint(toId);
    return this._recordCutover({ fromId, toId, reason: String(reason).trim(), by: by || 'unknown', kind: 'MANUAL' });
  }

  async _countBetween(fromId, toId) {
    if (fromId == null || !(Number(toId) > Number(fromId))) return 0;
    try {
      const m = this.mapping;
      const sql = `SELECT COUNT(*) AS n FROM ${this.table} WHERE ${m.orgId} = :orgId AND ${m.id} > :fromId AND ${m.id} <= :toId`;
      const [rows] = await withTimeout(this.pool.execute(sql, { orgId: this.orgId, fromId, toId }), this.dbTimeoutMs, `countBetween[${this.orgId}]`);
      return Number(rows[0]?.n ?? 0);
    } catch (error) {
      log('warn', `[MySQL:${this.orgId}] Could not count skipped rows`, { error: error.message });
      return null;
    }
  }

  async _recordCutover({ fromId, toId, reason, by, kind }) {
    const skippedRows = kind === 'SOURCE_RESET' ? 0 : await this._countBetween(fromId, toId);
    const record = {
      source: 'mysql', sourceIdentifier: this.sourceIdentifier, orgId: this.orgId,
      kind, fromId, toId, skippedRows, reason, by, at: new Date(),
    };
    try {
      const db = await mongodb.getDbSafe();
      await db.collection('source_cutovers').insertOne({ ...record });
      await db.collection('source_checkpoints').updateOne(
        { source: 'mysql', sourceIdentifier: this.sourceIdentifier, orgId: this.orgId },
        { $set: { lastCutover: record } }
      );
    } catch (error) {
      log('error', `[MySQL:${this.orgId}] Could not record cut-over`, { error: error.message, record });
    }
    log(kind === 'SOURCE_RESET' ? 'error' : 'warn', `[MySQL:${this.orgId}] Cut-over recorded`, record);
    return record;
  }

  async _fetchMaxId() {
    const m = this.mapping;
    const sql = `SELECT MAX(${m.id}) AS maxId FROM ${this.table} WHERE ${m.orgId} = :orgId`;
    const [rows] = await this.pool.execute(sql, { orgId: this.orgId });
    return rows[0]?.maxId ?? 0;
  }

  // ---------------------------------------------------------------------------
  // Context (ack / nack)
  // ---------------------------------------------------------------------------

  _createContext(event, batchState = null) {
    const checkpointEvent = async () => {
      if (!batchState) return this._setCheckpoint(event.id);

      batchState.completed.add(String(event.id));
      batchState.advancePromise = batchState.advancePromise.then(async () => {
        while (
          batchState.nextIndex < batchState.ids.length &&
          batchState.completed.has(batchState.ids[batchState.nextIndex])
        ) {
          await this._setCheckpoint(batchState.ids[batchState.nextIndex]);
          batchState.nextIndex += 1;
        }
      });
      return batchState.advancePromise;
    };

    return {
      retryCurrent: async (error) => {
        // Stop this batch without advancing its checkpoint past an event nothing durable stands for yet.
        const delay = Math.min(60000, Math.max(this.pollIntervalMs, 1000) * 2 ** Math.min(this.consecutiveErrors, 6));
        this.retryBlockedUntil = Date.now() + delay;
        throw error;
      },
      ack: async () => {
        await checkpointEvent();
        log('debug', `[MySQL:${this.orgId}] Acked event id=${event.id}`);
      },

      nack: async (_retryDelayMs = 60000) => {
        // The handler calls this only when the event is durable elsewhere: its delivery rows
        // retry on their own, or it was recorded as failed for operators.
        await checkpointEvent();
        log('warn', `[MySQL:${this.orgId}] Nacked event id=${event.id} (recorded; checkpoint moves on)`);
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Validation
  // ---------------------------------------------------------------------------

  _validateMapping() {
    for (const field of REQUIRED_MAPPING_FIELDS) {
      if (!this.mapping[field]) {
        throw new Error(
          `MysqlEventSource: columnMapping.${field} is required. ` + `Got mapping: ${JSON.stringify(this.mapping)}`
        );
      }
    }
  }
}

module.exports = { MysqlEventSource };
