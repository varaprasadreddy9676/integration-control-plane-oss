'use strict';
const express = require('express');
const router = express.Router();
require('./route-authorization').authorizeRouter(router, {
  GET: 'credentials:view', POST: 'credentials:manage', PUT: 'credentials:manage', PATCH: 'credentials:manage', DELETE: 'credentials:manage',
});
const { requirePermission } = require('../middleware/permission');
const { setSecret, listSecrets, deleteSecret } = require('../services/gateway-secrets');
const { ForbiddenError } = require('../utils/errors');

function resourceOrgId(req, requestedGlobal) {
  if (requestedGlobal) {
    if (req.user?.role !== 'SUPER_ADMIN') throw new ForbiddenError('Only SUPER_ADMIN may access global secrets');
    return null;
  }
  if (!req.orgId) return undefined;
  return req.orgId;
}

// GET /gateway-secrets — list keys only, never values
router.get('/', requirePermission('credentials:view'), async (req, res) => {
  try {
    const globalScope = req.query.scope === 'global';
    const orgId = resourceOrgId(req, globalScope);
    if (orgId === undefined) return res.status(400).json({ success: false, error: 'orgId is required', code: 'VALIDATION_ERROR' });
    const secrets = await listSecrets(orgId, { includeGlobal: globalScope });
    res.json({ success: true, data: secrets });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ success: false, error: err.message, code: err.code });
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /gateway-secrets — create or update a secret
router.post('/', requirePermission('credentials:manage'), async (req, res) => {
  try {
    const globalScope = req.body?.scope === 'global';
    const orgId = resourceOrgId(req, globalScope);
    if (orgId === undefined) return res.status(400).json({ success: false, error: 'orgId is required', code: 'VALIDATION_ERROR' });
    const { key, value } = req.body;
    if (!key || !value) return res.status(400).json({ success: false, error: 'key and value are required' });
    await setSecret(key, value, orgId);
    res.status(201).json({ success: true, data: { key } });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ success: false, error: err.message, code: err.code });
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /gateway-secrets/:key
router.delete('/:key', requirePermission('credentials:manage'), async (req, res) => {
  try {
    const globalScope = req.query.scope === 'global';
    const orgId = resourceOrgId(req, globalScope);
    if (orgId === undefined) return res.status(400).json({ success: false, error: 'orgId is required', code: 'VALIDATION_ERROR' });
    await deleteSecret(req.params.key, orgId);
    res.json({ success: true });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ success: false, error: err.message, code: err.code });
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
