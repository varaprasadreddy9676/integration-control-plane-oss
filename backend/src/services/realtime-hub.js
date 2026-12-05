'use strict';

const crypto = require('crypto');

const DEFAULT_TICKET_TTL_MS = 30_000;
const DEFAULT_COALESCE_MS = 1_000;
const DEFAULT_REPLAY_LIMIT = 2_000;
const DEFAULT_MAX_CONNECTIONS = 1_000;
const DEFAULT_MAX_CONNECTIONS_PER_ORG = 100;
const SUPER_ADMIN_COLLECTIONS = new Set(['users', 'roles', 'api_keys', 'organizations', 'org_units', 'audit_logs', 'admin_audit', 'admin_audit_export_jobs', 'system_log_export_jobs', 'user_activities', 'instance_settings', 'instance_settings_history']);

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

function createRealtimeHub(options = {}) {
  const now = options.now || Date.now;
  const ticketTtlMs = positiveInteger(options.ticketTtlMs, DEFAULT_TICKET_TTL_MS);
  const coalesceMs = positiveInteger(options.coalesceMs, DEFAULT_COALESCE_MS);
  const replayLimit = positiveInteger(options.replayLimit, DEFAULT_REPLAY_LIMIT);
  let maxConnections = positiveInteger(options.maxConnections, DEFAULT_MAX_CONNECTIONS);
  let maxConnectionsPerOrg = positiveInteger(options.maxConnectionsPerOrg, DEFAULT_MAX_CONNECTIONS_PER_ORG);
  const tickets = new Map();
  const replay = [];
  const connections = new Set();
  const connectionsByOrg = new Map();
  const pending = new Map();
  let nextEventId = 1;

  function issueTicket({ userId, orgId, sessionExpiresAt = null, superAdmin = false }) {
    if (!userId || !Number.isInteger(Number(orgId)) || Number(orgId) <= 0) {
      throw new TypeError('userId and a positive orgId are required');
    }
    for (const [token, claims] of tickets) if (claims.expiresAt <= now()) tickets.delete(token);
    const ticket = crypto.randomBytes(32).toString('base64url');
    tickets.set(ticket, { userId: String(userId), orgId: Number(orgId), superAdmin: superAdmin === true, sessionExpiresAt: Number(sessionExpiresAt) || null, expiresAt: now() + ticketTtlMs });
    return ticket;
  }

  function consumeTicket(ticket, identity) {
    if (typeof ticket !== 'string' || !ticket) return null;
    const claims = tickets.get(ticket);
    tickets.delete(ticket);
    if (!claims || claims.expiresAt <= now()) return null;
    if (identity && (claims.userId !== String(identity.userId) || claims.orgId !== Number(identity.orgId))) return null;
    return { userId: claims.userId, orgId: claims.orgId, superAdmin: claims.superAdmin, sessionExpiresAt: claims.sessionExpiresAt };
  }

  function remember(event) {
    replay.push(event);
    if (replay.length > replayLimit) replay.splice(0, replay.length - replayLimit);
  }

  function deliver(event) {
    remember(event);
    for (const connection of connections) {
      if (connection.orgId === event.orgId && !connection.closed
        && (!SUPER_ADMIN_COLLECTIONS.has(event.collection) || connection.superAdmin)) {
        try { connection.onEvent(event); } catch (_error) { /* a disconnected client cannot block other sessions */ }
      }
    }
  }

  function publish({ orgId, view = 'all', collection = null }) {
    const scopedOrgId = Number(orgId);
    if (!Number.isInteger(scopedOrgId) || scopedOrgId <= 0) return false;
    const scopedView = String(view || 'all').slice(0, 80);
    const scopedCollection = collection ? String(collection).slice(0, 100) : null;
    const key = `${scopedOrgId}:${scopedView}:${scopedCollection || ''}`;
    const existing = pending.get(key);
    if (existing) {
      existing.count += 1;
      return true;
    }
    const entry = { count: 1, timer: null };
    entry.timer = setTimeout(() => {
      pending.delete(key);
      deliver({
        id: String(nextEventId++),
        orgId: scopedOrgId,
        view: scopedView,
        collection: scopedCollection,
        count: entry.count,
        createdAt: now(),
      });
    }, coalesceMs);
    if (entry.timer.unref) entry.timer.unref();
    pending.set(key, entry);
    return true;
  }

  function openConnection({ orgId, lastEventId, onEvent, onClose, superAdmin = false }) {
    const scopedOrgId = Number(orgId);
    if (!Number.isInteger(scopedOrgId) || scopedOrgId <= 0 || typeof onEvent !== 'function') {
      throw new TypeError('orgId and onEvent are required');
    }
    if (connections.size >= maxConnections || (connectionsByOrg.get(scopedOrgId) || 0) >= maxConnectionsPerOrg) {
      throw new Error('connection limit reached');
    }
    const lastId = Number(lastEventId);
    const scopedReplay = replay.filter((event) => event.orgId === scopedOrgId
      && (!SUPER_ADMIN_COLLECTIONS.has(event.collection) || superAdmin));
    const oldestRetainedId = replay.length ? Number(replay[0].id) : null;
    const latestEventId = nextEventId - 1;
    const gap = Number.isFinite(lastId) && lastId > 0 && (
      (oldestRetainedId !== null && lastId < oldestRetainedId - 1)
      || (oldestRetainedId === null && lastId < latestEventId)
    );
    const replayEvents = !Number.isFinite(lastId) ? [] : gap
      ? [{ id: String(latestEventId), orgId: scopedOrgId, view: 'all', collection: null, count: 1, createdAt: now() }]
      : scopedReplay.filter((event) => Number(event.id) > lastId);
    const connection = { orgId: scopedOrgId, onEvent, onClose, superAdmin: superAdmin === true, closed: false };
    connections.add(connection);
    connectionsByOrg.set(scopedOrgId, (connectionsByOrg.get(scopedOrgId) || 0) + 1);
    return {
      replay: replayEvents,
      close() {
        if (connection.closed) return;
        connection.closed = true;
        connections.delete(connection);
        const remaining = (connectionsByOrg.get(scopedOrgId) || 1) - 1;
        if (remaining) connectionsByOrg.set(scopedOrgId, remaining);
        else connectionsByOrg.delete(scopedOrgId);
      },
    };
  }

  function closeAll() {
    for (const entry of pending.values()) clearTimeout(entry.timer);
    pending.clear();
    for (const connection of [...connections]) {
      connection.closed = true;
      connection.onClose?.();
    }
    connections.clear();
    connectionsByOrg.clear();
    tickets.clear();
  }

  function setLimits(limits = {}) {
    maxConnections = positiveInteger(limits.maxConnections, maxConnections);
    maxConnectionsPerOrg = positiveInteger(limits.maxConnectionsPerOrg, maxConnectionsPerOrg);
    if (connections.size > maxConnections || [...connectionsByOrg.values()].some((count) => count > maxConnectionsPerOrg)) closeAll();
  }

  return { issueTicket, consumeTicket, publish, openConnection, closeAll, setLimits };
}

module.exports = { createRealtimeHub };
