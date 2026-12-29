'use strict';

const express = require('express');
const crypto = require('crypto');
const { Readable } = require('node:stream');
const asyncHandler = require('../utils/async-handler');
const { logAudit, ACTION_TYPES, RESOURCE_TYPES } = require('../services/audit-logger');
// This is control-plane maintenance traffic to the local ops agent, not delivery traffic.

const ACTIONS = new Set([
  'status', 'clickhouse.enable', 'clickhouse.disable', 'clickhouse.rebuild',
  'backups.on', 'backups.off', 'backups.run', 'backups.list', 'backups.download',
  'update.check', 'update.apply', 'restart.backend', 'restart.stage-runner',
  'restart.clickhouse', 'restart.mongodb', 'reset-demo-data', 'fix.stage-runner-memory',
]);
// These only look; the Audit log page lists changes.
const READ_ONLY = new Set(['status', 'backups.list', 'update.check']);
const RATE_LIMITS = new Map();

function actionEnabled() { return String(process.env.OPS_AGENT_ENABLED || '').toLowerCase() === 'true'; }

async function callAgent(action, params = {}, confirmation) {
  if (!actionEnabled()) throw Object.assign(new Error('Actions are turned off on this install.'), { statusCode: 503 });
  const secret = process.env.OPS_AGENT_SECRET || '';
  if (!secret) throw Object.assign(new Error('The ops agent secret is not configured. Run the installer again to repair this install.'), { statusCode: 503 });
  const response = await fetch(`${process.env.OPS_AGENT_URL || 'http://ops-agent:8787'}/action`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, params, secret, ...(confirmation ? { confirmation } : {}) }), signal: AbortSignal.timeout(15 * 60 * 1000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error || 'The operations agent could not complete this action.'), { statusCode: response.status });
  return result.result;
}

function allowRate(action) {
  const now = Date.now();
  const values = (RATE_LIMITS.get(action) || []).filter((at) => now - at < 60000);
  const limit = action.startsWith('restart.') || action.startsWith('clickhouse.') || action === 'update.apply' || action === 'reset-demo-data' ? 4 : 12;
  if (values.length >= limit) return false;
  values.push(now); RATE_LIMITS.set(action, values); return true;
}

function createComponentsOpsRouter({ execute = callAgent, getAuditDb = () => require('../mongodb').getDb(), audit = logAudit } = {}) {
  const router = express.Router();
  /** The Audit log page reads this record; `admin_audit` keeps the platform-only one. */
  const auditChange = (req, action, success, metadata, errorMessage) => {
    const { id, email, role } = req.user;
    return audit({
      action: ACTION_TYPES.SYSTEM_CONFIG_UPDATED, resourceType: RESOURCE_TYPES.SYSTEM_CONFIG, resourceId: action,
      user: { id, email, role }, metadata: { setting: 'Service action', ...metadata },
      ipAddress: req.ip, userAgent: req.get('user-agent'), success, errorMessage,
    });
  };
  router.get('/availability', (_req, res) => res.json({ enabled: actionEnabled(), backupsEnabled: String(process.env.DEMO_BACKUPS_ENABLED || 'true').toLowerCase() === 'true', clickhouseEnabled: String(process.env.DEMO_CLICKHOUSE_ENABLED || process.env.CLICKHOUSE_ENABLED || 'false').toLowerCase() === 'true' }));
  router.post('/action', asyncHandler(async (req, res) => {
    if (req.user?.role !== 'SUPER_ADMIN') return res.status(403).json({ error: 'Only super admins can run component actions.' });
    const action = req.body?.action;
    if (typeof action !== 'string' || !ACTIONS.has(action)) return res.status(400).json({ error: 'Choose a supported component action.' });
    if (!allowRate(action)) return res.status(429).json({ error: 'This action was requested too often. Wait a minute and try again.' });
    let result; let error;
    try {
      const params = action === 'backups.download' ? { name: String(req.body?.params?.name || '') } : {};
      if (action === 'reset-demo-data' && req.body?.confirmation !== 'RESET') return res.status(400).json({ error: 'Type RESET to confirm clearing demo data.' });
      result = await execute(action, params, req.body?.confirmation === 'RESET' ? 'RESET' : undefined);
    } catch (caught) { error = caught; }
    const now = new Date();
    try {
      await getAuditDb().collection('admin_audit').insertOne({
        action: 'component_operation', resourceType: 'component', resourceId: action,
        adminId: String(req.user.id || ''), adminEmail: req.user.email || '', adminRole: req.user.role,
        success: !error, metadata: { action, result: error ? undefined : { summary: JSON.stringify(result || {}).slice(0, 1000) }, error: error ? String(error.message).slice(0, 600) : undefined }, createdAt: now,
      });
    } catch (auditError) {
      return res.status(500).json({ error: 'The operation result could not be audited; check database health before retrying.' });
    }
    if (!READ_ONLY.has(action)) await auditChange(req, action, !error, undefined, error ? String(error.message).slice(0, 600) : null);
    if (error) return res.status(error.statusCode || 502).json({ error: error.message || 'The component action failed.' });
    return res.json({ ok: true, action, result });
  }));
  router.get('/backups/:name/download', asyncHandler(async (req, res) => {
    if (req.user?.role !== 'SUPER_ADMIN') return res.status(403).json({ error: 'Only super admins can download component backups.' });
    if (!/^mongo-\d{8}T\d{6}Z\.archive\.gz$/.test(req.params.name)) return res.status(400).json({ error: 'Choose a valid backup file.' });
    if (!actionEnabled()) return res.status(503).json({ error: 'Actions are turned off on this install.' });
    if (!allowRate('backups.download')) return res.status(429).json({ error: 'This action was requested too often. Wait a minute and try again.' });
    const secret = process.env.OPS_AGENT_SECRET || '';
    if (!secret) return res.status(503).json({ error: 'The ops agent secret is not configured. Run the installer again to repair this install.' });
    let response;
    try {
      response = await fetch(`${process.env.OPS_AGENT_URL || 'http://ops-agent:8787'}/download`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'backups.download', name: req.params.name, secret }), signal: AbortSignal.timeout(15 * 60 * 1000),
      });
    } catch (_error) { return res.status(502).json({ error: 'The backup service could not be reached. Check the ops-agent container.' }); }
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      return res.status(response.status).json({ error: payload.error || 'The backup could not be downloaded.' });
    }
    const now = new Date();
    let audited = false;
    const recordDownload = async (success, error) => {
      if (audited) return; audited = true;
      await getAuditDb().collection('admin_audit').insertOne({ action: 'component_operation', resourceType: 'component', resourceId: 'backups.download', adminId: String(req.user.id || ''), adminEmail: req.user.email || '', adminRole: req.user.role, success, metadata: { action: 'backups.download', name: req.params.name, ...(error ? { error: String(error).slice(0, 600) } : {}) }, createdAt: now });
      await auditChange(req, 'backups.download', success, { name: req.params.name }, error ? String(error).slice(0, 600) : null);
    };
    res.setHeader('content-type', 'application/gzip');
    res.setHeader('content-disposition', `attachment; filename="${req.params.name}"`);
    res.setHeader('cache-control', 'no-store');
    const readable = Readable.fromWeb(response.body);
    readable.on('error', async (error) => { await recordDownload(false, error.message).catch(() => {}); res.destroy(error); });
    res.on('finish', () => { void recordDownload(true).catch(() => {}); });
    res.on('close', () => { if (!res.writableFinished) void recordDownload(false, 'Download connection closed before completion').catch(() => {}); });
    readable.pipe(res);
  }));
  return router;
}

function secretMatches(expected, provided) {
  const a = Buffer.from(String(expected || '')); const b = Buffer.from(String(provided || ''));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { ACTIONS, callAgent, createComponentsOpsRouter, secretMatches };
