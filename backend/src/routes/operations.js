'use strict';

/**
 * Background activity (issue #39): what is running and what finished recently, for the person who asked, or
 * for the whole organization for those who may see it. Reading never starts or changes anything; only
 * cancelling does, and only for kinds that can really be cancelled.
 */

const express = require('express');
const operations = require('../data/operations');
const asyncHandler = require('../utils/async-handler');
const { userHasPermission } = require('../rbac/permissions');
require('../services/operation-wiring');

const router = express.Router();

const scopeOf = (req) => ({
  orgId: req.orgId,
  userId: req.user && req.user.id,
  seeAll: userHasPermission(req.user, 'operations:view_all'),
});

const refuse = (req, res) => {
  if (!req.orgId || !req.user || req.user.role === 'API_KEY') {
    res.status(403).json({ error: 'Background activity is not available for this sign-in', code: 'FORBIDDEN' });
    return true;
  }
  return false;
};

router.get('/', asyncHandler(async (req, res) => {
  if (refuse(req, res)) return undefined;
  res.set('Cache-Control', 'no-store');
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
  return res.json({ ...(await operations.list({ ...scopeOf(req), limit })), asOf: new Date().toISOString() });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  if (refuse(req, res)) return undefined;
  const op = await operations.get({ ...scopeOf(req), id: req.params.id });
  if (!op) return res.status(404).json({ error: 'Operation not found', code: 'NOT_FOUND' });
  return res.json(op);
}));

router.post('/:id/cancel', asyncHandler(async (req, res) => {
  if (refuse(req, res)) return undefined;
  const result = await operations.cancel({ ...scopeOf(req), id: req.params.id });
  if (!result.found) return res.status(404).json({ error: 'Operation not found', code: 'NOT_FOUND' });
  if (!result.cancelled) {
    const text = result.reason === 'ALREADY_FINISHED' ? 'It already finished, so there is nothing to cancel.' : 'This kind of operation cannot be cancelled.';
    return res.status(409).json({ error: text, code: result.reason, operation: result.operation });
  }
  return res.json({ cancelled: true, done: result.done, total: result.total, operation: result.operation });
}));

module.exports = router;
