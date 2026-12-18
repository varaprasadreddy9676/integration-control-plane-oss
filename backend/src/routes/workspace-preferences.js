'use strict';

/**
 * Workspace preferences routes (Issue #27)
 * Keyed strictly by (req.user.id, req.orgId, view).
 */

const express = require('express');
const asyncHandler = require('../utils/async-handler');
const { ForbiddenError, UnauthorizedError, ValidationError } = require('../utils/errors');
const { parsePositiveInt } = require('../utils/org-context');
const prefsData = require('../data/workspace-preferences');

const router = express.Router();
const CROSS_ORG_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);

function resolveCallerScope(req) {
  if (!req.user || !req.user.id) {
    throw new UnauthorizedError('Authentication required');
  }
  if (req.user.role === 'API_KEY') {
    throw new ForbiddenError('Workspace preferences are only available to console users');
  }

  const userId = String(req.user.id).trim();
  const isCrossOrg = CROSS_ORG_ROLES.has(req.user.role);
  const requestedBodyOrg = req.body?.orgId !== undefined ? parsePositiveInt(req.body.orgId) : null;
  const requestedQueryOrg = req.query?.orgId !== undefined ? parsePositiveInt(req.query.orgId) : null;

  if (!isCrossOrg) {
    const userOrgId = parsePositiveInt(req.user.orgId || req.orgId);
    if (!userOrgId) {
      throw new ValidationError('orgId is required');
    }
    if ((requestedQueryOrg && requestedQueryOrg !== userOrgId) || (requestedBodyOrg && requestedBodyOrg !== userOrgId)) {
      throw new ForbiddenError('You do not have access to this organization');
    }
    if (req.body?.orgId !== undefined && !requestedBodyOrg) {
      throw new ValidationError('orgId must be a positive integer');
    }
    return { userId, orgId: userOrgId };
  }

  const orgId = parsePositiveInt(req.orgId || requestedQueryOrg || requestedBodyOrg);
  if (!orgId) {
    throw new ValidationError('orgId is required');
  }

  return { userId, orgId };
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { userId, orgId } = resolveCallerScope(req);
    const views = await prefsData.listPreferencesForOrg(userId, orgId);
    res.json({ orgId, views });
  })
);

router.get(
  '/:view',
  asyncHandler(async (req, res) => {
    const { userId, orgId } = resolveCallerScope(req);
    const view = prefsData.normalizeView(req.params.view);
    const preferences = await prefsData.getPreferences(userId, orgId, view);
    res.json({ view, orgId, preferences });
  })
);

router.put(
  '/:view',
  asyncHandler(async (req, res) => {
    const { userId, orgId } = resolveCallerScope(req);
    const view = prefsData.normalizeView(req.params.view);
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const preferences = await prefsData.upsertPreferences(userId, orgId, view, body, { mergeSections: false });
    res.json({ view, orgId, preferences });
  })
);

router.patch(
  '/:view',
  asyncHandler(async (req, res) => {
    const { userId, orgId } = resolveCallerScope(req);
    const view = prefsData.normalizeView(req.params.view);
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const preferences = await prefsData.upsertPreferences(userId, orgId, view, body, { mergeSections: true });
    res.json({ view, orgId, preferences });
  })
);

router.post(
  '/:view/recent',
  asyncHandler(async (req, res) => {
    const { userId, orgId } = resolveCallerScope(req);
    const view = prefsData.normalizeView(req.params.view);
    const preferences = await prefsData.recordRecentlyViewed(userId, orgId, view, req.body);
    res.json({ view, orgId, preferences });
  })
);

router.delete(
  '/:view',
  asyncHandler(async (req, res) => {
    const { userId, orgId } = resolveCallerScope(req);
    const view = prefsData.normalizeView(req.params.view);
    const deleted = await prefsData.deletePreferences(userId, orgId, view);
    res.json({ view, orgId, deleted, preferences: prefsData.defaultPreferences() });
  })
);

module.exports = router;
