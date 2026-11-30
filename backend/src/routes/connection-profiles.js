'use strict';
const express = require('express');
const router = express.Router();
require('./route-authorization').authorizeRouter(router, {
  GET: 'credentials:view', POST: 'credentials:manage', PUT: 'credentials:manage', PATCH: 'credentials:manage', DELETE: 'credentials:manage',
});
const { requirePermission } = require('../middleware/permission');
const { ForbiddenError } = require('../utils/errors');
const {
  listProfiles,
  getProfile,
  createProfile,
  updateProfile,
  deleteProfile,
} = require('../services/connection-profiles');

function resourceOrgId(req, requestedGlobal) {
  if (requestedGlobal) {
    if (req.user?.role !== 'SUPER_ADMIN') throw new ForbiddenError('Only SUPER_ADMIN may access global connection profiles');
    return null;
  }
  if (!req.orgId) return undefined;
  return req.orgId;
}

// GET /connection-profiles
router.get('/', requirePermission('credentials:view'), async (req, res) => {
  try {
    const globalScope = req.query.scope === 'global';
    const orgId = resourceOrgId(req, globalScope);
    if (orgId === undefined) return res.status(400).json({ success: false, error: 'orgId is required', code: 'VALIDATION_ERROR' });
    const profiles = await listProfiles(orgId, { includeGlobal: globalScope });
    res.json({ success: true, data: profiles });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ success: false, error: err.message, code: err.code });
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /connection-profiles/:id
router.get('/:id', requirePermission('credentials:view'), async (req, res) => {
  try {
    const globalScope = req.query.scope === 'global';
    const orgId = resourceOrgId(req, globalScope);
    if (orgId === undefined) return res.status(400).json({ success: false, error: 'orgId is required', code: 'VALIDATION_ERROR' });
    const profile = await getProfile(req.params.id, orgId, { includeGlobal: globalScope });
    if (!profile) return res.status(404).json({ success: false, error: 'Not found' });
    res.json({ success: true, data: profile });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ success: false, error: err.message, code: err.code });
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /connection-profiles
router.post('/', requirePermission('credentials:manage'), async (req, res) => {
  try {
    const globalScope = req.body?.scope === 'global';
    const orgId = resourceOrgId(req, globalScope);
    if (orgId === undefined) return res.status(400).json({ success: false, error: 'orgId is required', code: 'VALIDATION_ERROR' });
    const { name, slug, type, config, secrets, description } = req.body;
    if (!name || !type) return res.status(400).json({ success: false, error: 'name and type are required' });
    const profile = await createProfile({ name, slug, type, config: config || {}, secrets: secrets || {}, orgId, description });
    res.status(201).json({ success: true, data: profile });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ success: false, error: err.message, code: err.code });
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /connection-profiles/:id
router.put('/:id', requirePermission('credentials:manage'), async (req, res) => {
  try {
    const globalScope = req.query.scope === 'global';
    const orgId = resourceOrgId(req, globalScope);
    if (orgId === undefined) return res.status(400).json({ success: false, error: 'orgId is required', code: 'VALIDATION_ERROR' });
    const updated = await updateProfile(req.params.id, req.body, orgId);
    if (!updated) return res.status(404).json({ success: false, error: 'Not found' });
    res.json({ success: true, data: updated });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ success: false, error: err.message, code: err.code });
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /connection-profiles/:id
router.delete('/:id', requirePermission('credentials:manage'), async (req, res) => {
  try {
    const globalScope = req.query.scope === 'global';
    const orgId = resourceOrgId(req, globalScope);
    if (orgId === undefined) return res.status(400).json({ success: false, error: 'orgId is required', code: 'VALIDATION_ERROR' });
    await deleteProfile(req.params.id, orgId);
    res.json({ success: true });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ success: false, error: err.message, code: err.code });
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
