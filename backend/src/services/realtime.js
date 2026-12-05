'use strict';

const { createRealtimeHub } = require('./realtime-hub');
const auth = require('../middleware/auth');

let enabled = !['false', '0'].includes(String(process.env.REALTIME_SSE || '').toLowerCase());
let mode = 'starting';
const hub = createRealtimeHub({
  ticketTtlMs: Number(process.env.REALTIME_TICKET_TTL_MS) || 30_000,
  coalesceMs: 1_000,
  maxConnections: Number(process.env.REALTIME_MAX_CONNECTIONS) || 1_000,
  maxConnectionsPerOrg: Number(process.env.REALTIME_MAX_CONNECTIONS_PER_ORG) || 100,
});
function configureInstanceSettings(settings = {}) {
  enabled = settings.realtimeEnabled !== false;
  hub.setLimits({ maxConnections: settings.realtimeMaxConnections, maxConnectionsPerOrg: settings.realtimeMaxConnectionsPerOrg });
  const publisher = require('./realtime-change-publisher').realtimeChangePublisher;
  if (enabled) publisher.start()?.catch((error) => require('../logger').log('warn', 'Realtime change publisher failed to start', { error: error.message }));
  else {
    hub.closeAll();
    void publisher.stop();
  }
}
let streamReady = false;

function setStreamReady(value, nextMode) {
  streamReady = Boolean(value);
  if (nextMode) mode = nextMode;
  if (!streamReady) hub.closeAll();
}

function requestOrgId(req) {
  if (req.orgId) return Number(req.orgId);
  if (req.user?.orgId) return Number(req.user.orgId);
  return null;
}

function closeStream(res, connection, heartbeat, expiryTimer) {
  clearInterval(heartbeat);
  clearTimeout(expiryTimer);
  connection.close();
  if (!res.writableEnded) res.end();
}

function createRealtimeRouter({ authMiddleware = auth } = {}) {
  const express = require('express');
  const router = express.Router();

  router.post('/ticket', authMiddleware, (req, res) => {
    if (!enabled) return res.status(404).json({ error: 'Realtime stream is disabled' });
    if (!streamReady) return res.status(503).json({ error: 'Realtime stream is unavailable' });
    const orgId = requestOrgId(req);
    if (!orgId || !req.user?.id) return res.status(403).json({ error: 'An organization session is required' });
    const ticket = hub.issueTicket({ userId: req.user.id, orgId, superAdmin: req.user.role === 'SUPER_ADMIN', sessionExpiresAt: req.user.tokenExpiresAt });
    return res.json({ ticket, expiresInMs: Number(process.env.REALTIME_TICKET_TTL_MS) || 30_000 });
  });

  router.get('/stream', (req, res) => {
    if (!enabled) return res.status(404).end();
    const claims = hub.consumeTicket(req.query.ticket);
    if (!claims) return res.status(401).end();

    let connection;
    try {
      connection = hub.openConnection({
        orgId: claims.orgId,
        superAdmin: claims.superAdmin,
        lastEventId: req.get('Last-Event-ID') || req.query.lastEventId,
        onEvent: (event) => {
          if (res.writableEnded) return;
          res.write(`id: ${event.id}\nevent: invalidate\ndata: ${JSON.stringify({ view: event.view, collection: event.collection, count: event.count })}\n\n`);
        },
        onClose: () => { if (!res.writableEnded) res.end(); },
      });
    } catch (_error) {
      return res.status(503).json({ error: 'Realtime connection limit reached' });
    }

    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    for (const event of connection.replay) {
      res.write(`id: ${event.id}\nevent: invalidate\ndata: ${JSON.stringify({ view: event.view, collection: event.collection, count: event.count })}\n\n`);
    }
    res.write(': connected\n\n');

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(`: heartbeat ${Date.now()}\n\n`);
    }, 15_000);
    if (heartbeat.unref) heartbeat.unref();
    const sessionExpiresAt = claims.sessionExpiresAt;
    const expiresIn = sessionExpiresAt > 0 ? Math.max(0, sessionExpiresAt - Date.now()) : 15 * 60_000;
    const expiryTimer = setTimeout(() => closeStream(res, connection, heartbeat, expiryTimer), expiresIn);
    if (expiryTimer.unref) expiryTimer.unref();
    res.on('close', () => closeStream(res, connection, heartbeat, expiryTimer));
  });

  return router;
}

module.exports = { get enabled() { return enabled; }, get mode() { return mode; }, hub, setStreamReady, configureInstanceSettings, createRealtimeRouter, requestOrgId };
