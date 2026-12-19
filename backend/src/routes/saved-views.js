'use strict';

/**
 * Saved views (issue #38). Always scoped to the caller's user and organization; a private view is
 * not found for anyone else, and a view in another organization is never reachable.
 */

const express = require('express');
const asyncHandler = require('../utils/async-handler');
const { ForbiddenError, UnauthorizedError, ValidationError } = require('../utils/errors');
const { parsePositiveInt } = require('../utils/org-context');
const { userHasPermission } = require('../rbac/permissions');
const views = require('../data/saved-views');

const router = express.Router();

function scopeOf(req) {
  if (!req.user || !req.user.id) throw new UnauthorizedError('Authentication required');
  if (req.user.role === 'API_KEY') throw new ForbiddenError('Saved views are only available to console users');
  const orgId = parsePositiveInt(req.orgId || req.user.orgId);
  if (!orgId) throw new ValidationError('orgId is required');
  return { orgId, userId: String(req.user.id), canShare: userHasPermission(req.user, 'views:share') };
}

router.get('/', asyncHandler(async (req, res) => {
  const { orgId, userId, canShare } = scopeOf(req);
  const list = String(req.query.list || '').trim();
  if (!list) throw new ValidationError('list is required');
  res.json({ orgId, canShare, views: await views.list({ orgId, userId, list }) });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const { orgId, userId } = scopeOf(req);
  res.json(await views.get({ orgId, userId, id: req.params.id }));
}));

router.post('/', asyncHandler(async (req, res) => {
  const { orgId, userId, canShare } = scopeOf(req);
  res.status(201).json(await views.create({ orgId, userId, input: req.body || {}, canShare }));
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  const { orgId, userId, canShare } = scopeOf(req);
  res.json(await views.update({ orgId, userId, id: req.params.id, input: req.body || {}, canShare }));
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  const { orgId, userId } = scopeOf(req);
  res.json(await views.remove({ orgId, userId, id: req.params.id }));
}));

module.exports = router;
