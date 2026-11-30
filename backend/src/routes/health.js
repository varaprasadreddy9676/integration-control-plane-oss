'use strict';

const express = require('express');
const { resolveScopedOrgId } = require('../utils/org-context');

function createHealthRouter({ getDependencies, getDelivery, authMiddleware = (_req, _res, next) => next(), deliveryPermission = (_req, _res, next) => next() } = {}) {
  const router = express.Router();
  router.get('/health', async (_req, res) => {
    try {
      const result = await getDependencies();
      return res.status(result.statusCode || 200).json(result);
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
