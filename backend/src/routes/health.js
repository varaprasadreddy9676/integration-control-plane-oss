'use strict';

const express = require('express');
const config = require('../config');
const { resolveScopedOrgId } = require('../utils/org-context');
const { withTimeoutFallback } = require('../services/dependency-health');

function createHealthRouter({ apiPrefix = '/api/v1', healthTimeoutMs = 5000, getDependencies, getDelivery, authMiddleware = (_req, _res, next) => next(), deliveryPermission = (_req, _res, next) => next() } = {}) {
  const router = express.Router();
  router.get('/health', async (_req, res) => {
    try {
      const result = await getDependencies();
      return res.status(result.statusCode || 200).json({ ...result, sending: { paused: config.sending.paused } });
    } catch (_error) {
      return res.status(503).json({ status: 'critical', timestamp: new Date().toISOString(), error: 'Dependency health check failed' });
    }
  });
  const scopedHealthPath = `${String(apiPrefix).replace(/\/$/, '')}/health`;
  const timedOutHealth = () => ({
    status: 'critical',
    statusCode: 503,
    timestamp: new Date().toISOString(),
    checks: {
      mongodb: { status: 'critical', reason: 'Health check timed out' },
      clickhouse: { status: 'unknown' },
      stageRunner: { status: 'unknown' },
      queueLag: { status: 'unknown', seconds: null },
      workers: {},
      sending: { paused: config.sending.paused },
    },
    workers: {},
    sending: { paused: config.sending.paused },
    logShipper: { queued: null, lagSeconds: null },
  });
  router.get(scopedHealthPath, authMiddleware, async (_req, res) => {
    try {
      const result = await withTimeoutFallback(getDependencies(), healthTimeoutMs, timedOutHealth());
      const uptimeSeconds = Number(result.metrics?.system?.uptime?.seconds);
      const isStarting = ['critical', 'warning'].includes(String(result.status || '').toLowerCase()) && Number.isFinite(uptimeSeconds) && uptimeSeconds < 120;
      return res.status(result.statusCode || 200).json({
        status: isStarting ? 'starting' : result.status || 'unknown',
        timestamp: result.timestamp || new Date().toISOString(),
        sending: { paused: config.sending.paused },
      });
    } catch (_error) {
      return res.status(503).json({ status: 'critical', timestamp: new Date().toISOString() });
    }
  });
  router.get(`${scopedHealthPath}/details`, authMiddleware, deliveryPermission, async (_req, res) => {
    try {
      const result = await withTimeoutFallback(getDependencies(), healthTimeoutMs, timedOutHealth());
      return res.status(result.statusCode || 200).json({ ...result, sending: { paused: config.sending.paused } });
    } catch (_error) {
      return res.status(503).json({ status: 'critical', timestamp: new Date().toISOString(), error: 'Dependency health check failed' });
    }
  });
  router.get('/health/delivery', authMiddleware, deliveryPermission, async (req, res) => {
    try {
      const orgId = resolveScopedOrgId(req, req.query.orgId || req.orgId);
      const result = await getDelivery(orgId);
      return res.status(200).json({ scope: 'delivery', informational: true, orgId: Number(orgId), ...result });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ error: error.message });
    }
  });
  return router;
}

module.exports = { createHealthRouter };
