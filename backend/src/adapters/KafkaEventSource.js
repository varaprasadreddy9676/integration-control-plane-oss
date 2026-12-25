/**
 * Kafka Event Source Adapter (per-org)
 *
 * One instance per org. Consumes events from a Kafka topic using a
 * per-org consumer group so different orgs progress independently.
 *
 * Requires kafkajs: npm install kafkajs
 *
 * Expected message format (JSON in message.value):
 *   {
 *     eventType: string,          // or event_type / transaction_type / type
 *     payload:   object,          // or data
 *     orgId:     number,          // or org_id / entity_parent_rid
 *     orgUnitId: number,          // optional; or entity_rid / org_unit_rid
 *     eventId:   string           // optional; stable idempotency key
 *   }
 *
 * The Kafka message key should be the orgId (string) for ordered per-org delivery.
 */

const { Kafka } = require('kafkajs');
const { EventSourceAdapter } = require('./EventSourceAdapter');
const { log, logError } = require('../logger');

class KafkaEventSource extends EventSourceAdapter {
  /**
   * @param {Object} config
   * @param {number}   config.orgId             - Required. The org this adapter serves.
   * @param {string[]} config.brokers           - Kafka brokers. Default: ['localhost:9092']
   * @param {string}   config.topic             - Topic to consume. Default: 'integration-events'
   * @param {string}   [config.groupId]         - Consumer group. Default: 'ig-org-{orgId}'
   * @param {string}   [config.clientId]        - Kafka client ID. Default: 'integration-gateway'
   * @param {boolean}  [config.fromBeginning]   - Consume from beginning. Default: false
   * @param {number}   [config.sessionTimeout]  - ms. Default: 30000
   * @param {number}   [config.heartbeatInterval] - ms. Default: 3000
   */
  constructor(config = {}) {
    super();

    if (!config.orgId) throw new Error('KafkaEventSource: orgId is required');

    this.orgId = config.orgId;
    this.brokers = config.brokers || ['localhost:9092'];
    this.topic = config.topic || 'integration-events';
    this.groupId = config.groupId || `ig-org-${config.orgId}`;
    this.clientId = config.clientId || 'integration-gateway';
    this.fromBeginning = config.fromBeginning ?? false;
    this.sessionTimeout = config.sessionTimeout || 30_000;
    this.heartbeatInterval = config.heartbeatInterval || 3_000;

    this.stopped = false;
    this.reconnecting = false;
    this.consumer = null;
    this.handler = null;
    this.connected = false;
    this.lastConnectAt = null;
    this.lastDisconnectAt = null;
    this.lastMessageAt = null;
    this.lastErrorAt = null;
    this.lastErrorMessage = null;
    this.lastOffset = null;
    this.lastTopic = null;
    this.lastPartition = null;
    this.reconnectAttempt = 0;
    this.lastReconnectReason = null;
    this.lastBackoffMs = null;
    this.nextReconnectAt = null;
    this.reconnectTimer = null;
    // Partitions waiting to read the same message again: `${topic}:${partition}` -> { attempt, timer }
    this.holds = new Map();
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async start(handler) {
    this.handler = handler;
    log('info', `[Kafka:${this.orgId}] Starting`, { brokers: this.brokers, topic: this.topic, groupId: this.groupId });
    await this._connect();
  }

  async stop() {
    log('info', `[Kafka:${this.orgId}] Stopping`);
    this.stopped = true;
    this.connected = false;
    this.lastDisconnectAt = new Date();
    this.nextReconnectAt = null;
    this.lastBackoffMs = null;
    this.reconnectAttempt = 0;
    this.lastReconnectReason = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this._clearHolds();

    if (this.consumer) {
      try {
        await this.consumer.disconnect();
        log('info', `[Kafka:${this.orgId}] Disconnected gracefully`);
      } catch (err) {
        logError(err, { scope: `KafkaEventSource[${this.orgId}].stop` });
      }
      this.consumer = null;
    }
  }

  getName() {
    return `KafkaEventSource[org=${this.orgId}]`;
  }

  getRuntimeStatus() {
    return {
      adapterName: this.getName(),
      orgId: this.orgId,
      sourceType: 'kafka',
      running: !this.stopped,
      connectionStatus: this.connected ? 'connected' : (this.reconnecting ? 'reconnecting' : (this.stopped ? 'stopped' : 'disconnected')),
      brokers: this.brokers,
      topic: this.topic,
      groupId: this.groupId,
      clientId: this.clientId,
      reconnecting: this.reconnecting,
      connected: this.connected,
      reconnectAttempt: this.reconnectAttempt,
      lastReconnectReason: this.lastReconnectReason,
      lastBackoffMs: this.lastBackoffMs,
      nextReconnectAt: this.nextReconnectAt ? this.nextReconnectAt.toISOString() : null,
      lastConnectAt: this.lastConnectAt ? this.lastConnectAt.toISOString() : null,
      lastDisconnectAt: this.lastDisconnectAt ? this.lastDisconnectAt.toISOString() : null,
      lastMessageAt: this.lastMessageAt ? this.lastMessageAt.toISOString() : null,
      lastErrorAt: this.lastErrorAt ? this.lastErrorAt.toISOString() : null,
      lastErrorMessage: this.lastErrorMessage,
      lastOffset: this.lastOffset,
      lastTopic: this.lastTopic,
      lastPartition: this.lastPartition,
    };
  }

  // ---------------------------------------------------------------------------
  // Connection & consumption
  // ---------------------------------------------------------------------------

  async _connect() {
    if (this.stopped) return;

    this._clearHolds(); // a new consumer starts at the committed offset

    try {
      const kafka = new Kafka({
        clientId: this.clientId,
        brokers: this.brokers,
        logLevel: 2, // INFO
        retry: { initialRetryTime: 100, retries: 8, maxRetryTime: 30_000, multiplier: 2 },
        connectionTimeout: 10_000,
        requestTimeout: 30_000,
      });

      this.consumer = kafka.consumer({
        groupId: this.groupId,
        sessionTimeout: this.sessionTimeout,
        heartbeatInterval: this.heartbeatInterval,
        retry: { retries: 5, initialRetryTime: 300 },
      });

      this._setupErrorHandlers();

      await this.consumer.connect();
      await this.consumer.subscribe({ topic: this.topic, fromBeginning: this.fromBeginning });
      this.connected = true;
      this.lastConnectAt = new Date();
      this.lastErrorMessage = null;
      this.reconnectAttempt = 0;
      this.lastReconnectReason = null;
      this.lastBackoffMs = null;
      this.nextReconnectAt = null;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }

      log('info', `[Kafka:${this.orgId}] Connected and subscribed`, { topic: this.topic });

      await this.consumer.run({
        autoCommit: false, // Manual commit for at-least-once delivery
        eachMessage: async ({ topic, partition, message }) => {
          await this._handleMessage(topic, partition, message);
        },
      });

      this.reconnecting = false;
    } catch (err) {
      this.connected = false;
      this.lastErrorAt = new Date();
      this.lastErrorMessage = err.message;
      logError(err, { scope: `KafkaEventSource[${this.orgId}].connect` });

      if (!this.stopped) {
        this._scheduleReconnect(10_000, `connect_failed:${err.message}`);
      }
    }
  }

  _scheduleReconnect(delayMs, reason) {
    if (this.stopped) return;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.reconnecting = true;
    this.reconnectAttempt += 1;
    this.lastReconnectReason = reason;
    this.lastBackoffMs = delayMs;
    this.nextReconnectAt = new Date(Date.now() + delayMs);

    log('warn', `[Kafka:${this.orgId}] Reconnecting scheduled`, {
      delayMs,
      reconnectAttempt: this.reconnectAttempt,
      reason,
    });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._connect();
    }, delayMs);
  }

  _setupErrorHandlers() {
    this.consumer.on('consumer.crash', ({ error }) => {
      this.connected = false;
      this.lastDisconnectAt = new Date();
      this.lastErrorAt = new Date();
      this.lastErrorMessage = error?.message || 'Kafka consumer crash';
      logError(error, { scope: `KafkaEventSource[${this.orgId}].crash` });
      if (!this.stopped && !this.reconnecting) {
        this._scheduleReconnect(5_000, `consumer_crash:${error?.message || 'unknown'}`);
      }
    });

    this.consumer.on('consumer.disconnect', () => {
      this.connected = false;
      this.lastDisconnectAt = new Date();
      log('warn', `[Kafka:${this.orgId}] Disconnected`);
      if (!this.stopped && !this.reconnecting) {
        this._scheduleReconnect(5_000, 'consumer_disconnect');
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Message processing
  // ---------------------------------------------------------------------------

  async _handleMessage(topic, partition, message) {
    if (this.stopped) return;

    let event = null;
    const ctx = this._createContext(topic, partition, message.offset);
    try {
      event = this._readMessage(topic, partition, message);

      log('info', `[Kafka:${this.orgId}] Received message`, {
        topic,
        partition,
        offset: message.offset,
        eventId: event.eventId,
        eventType: event.event_type,
      });
      this.lastMessageAt = new Date();
      this.lastOffset = message.offset;
      this.lastTopic = topic;
      this.lastPartition = partition;

      await this.handler(event, ctx);
    } catch (err) {
      this.lastErrorAt = new Date();
      this.lastErrorMessage = err.message;
      logError(err, {
        scope: `KafkaEventSource[${this.orgId}].handleMessage`,
        topic,
        partition,
        offset: message.offset,
        eventId: event?.eventId,
        eventType: event?.event_type,
      });
      // The next message's commit would pass over this one: read it again instead.
      await ctx.retryCurrent(err);
    }
  }

  /** A message that is not valid JSON still becomes an event, so the handler can record it as failed. */
  _readMessage(topic, partition, message) {
    try {
      return this._parseMessage(topic, partition, message);
    } catch (error) {
      const id = `kafka-${topic}-${partition}-${message.offset}`;
      return {
        id, eventId: id, orgId: this.orgId, event_type: 'UNREADABLE_MESSAGE', payload: { topic, partition, offset: message.offset },
        source: 'kafka', created_at: new Date().toISOString(), unreadable: new Error(`Message could not be read: ${error.message}`),
      };
    }
  }

  _clearHolds() {
    for (const hold of this.holds.values()) clearTimeout(hold.timer);
    this.holds.clear();
  }

  _parseMessage(topic, partition, message) {
    const raw = JSON.parse(message.value.toString());

    // Resolve orgId: prefer explicit field, fall back to message key
    const orgId =
      raw.orgId ??
      raw.org_id ??
      raw.entity_parent_rid ??
      raw.entityParentRid ??
      (message.key ? parseInt(message.key.toString(), 10) : null) ??
      this.orgId; // final fallback — this adapter is already scoped to orgId

    const eventType = raw.eventType ?? raw.event_type ?? raw.transaction_type ?? raw.type ?? '';
    const payload = raw.payload ?? raw.data ?? raw;
    // An offset counts within one partition of one topic: only the three together name a message.
    const position = `${topic}-${partition}-${message.offset}`;
    const id = raw.id ?? `kafka-${position}`;
    const eventId = raw.eventId ?? `kafka-${orgId}-${eventType}-${position}`;

    return {
      id,
      orgId,
      orgUnitRid: raw.orgUnitId ?? raw.org_unit_rid ?? raw.orgUnitRid ?? raw.entity_rid ?? null,
      event_type: eventType,
      payload,
      eventId,
      // The id without topic and partition that earlier versions recorded (processed events are kept 6 hours).
      ...(raw.eventId ? {} : { legacyEventId: `kafka-${orgId}-${eventType}-${message.offset}` }),
      source: 'kafka',
      created_at: raw.createdAt ?? raw.created_at ?? new Date().toISOString(),
    };
  }

  // ---------------------------------------------------------------------------
  // Context (ack / nack)
  // ---------------------------------------------------------------------------

  _createContext(topic, partition, offset) {
    const holdKey = `${topic}:${partition}`;
    const consumer = this.consumer;
    const commitPast = async () => {
      this.holds.delete(holdKey);
      try {
        await this.consumer.commitOffsets([{ topic, partition, offset: (parseInt(offset, 10) + 1).toString() }]);
        log('debug', `[Kafka:${this.orgId}] Committed offset`, { partition, offset });
      } catch (err) {
        logError(err, { scope: `KafkaEventSource[${this.orgId}].ack`, partition, offset });
        // Non-fatal: offset will be recommitted on next successful ack
      }
    };

    return {
      ack: commitPast,

      // The handler calls this only when the event is durable elsewhere (its delivery rows
      // retry on their own, or it was recorded as failed), so the offset moves on.
      nack: async (_retryDelayMs = 0) => {
        await commitPast();
        log('warn', `[Kafka:${this.orgId}] Nacked offset (recorded; offset moves on)`, { partition, offset });
      },

      // Hold this partition at the message and read it again after a growing delay. Not thrown:
      // an error out of eachMessage crashes the consumer and every other partition with it.
      retryCurrent: async (error) => {
        if (this.stopped || !consumer || consumer !== this.consumer) return;
        const attempt = this.holds.get(holdKey)?.attempt || 0;
        const delayMs = Math.min(60_000, 1000 * 2 ** Math.min(attempt, 6));
        const partitions = [{ topic, partitions: [partition] }];
        consumer.pause(partitions);
        consumer.seek({ topic, partition, offset: String(offset) });
        const timer = setTimeout(() => {
          if (!this.stopped && consumer === this.consumer) consumer.resume(partitions);
        }, delayMs);
        timer.unref?.();
        this.holds.set(holdKey, { attempt: attempt + 1, timer });
        this.lastErrorAt = new Date();
        this.lastErrorMessage = error?.message || 'Event processing failed';
        log('warn', `[Kafka:${this.orgId}] Holding partition to read the message again`, { partition, offset, delayMs, error: this.lastErrorMessage });
        // A group without a committed offset would start at the newest message after a restart.
        await consumer.commitOffsets([{ topic, partition, offset: String(offset) }])
          .catch((err) => logError(err, { scope: `KafkaEventSource[${this.orgId}].hold`, partition, offset }));
      },
    };
  }
}

module.exports = { KafkaEventSource };
