'use strict';

const express = require('express');
const asyncHandler = require('../utils/async-handler');
const auth = require('../middleware/auth');
const mongodb = require('../mongodb');
const settings = require('../services/instance-settings');
const { log } = require('../logger');
const backupCrypto = require('../utils/instance-backup-crypto');
const ssoProviders = require('../services/sso-providers');
const { logAudit, ACTION_TYPES, RESOURCE_TYPES } = require('../services/audit-logger');

const router = express.Router();
// Latest-release metadata check; it does not deliver events or messages.
router.use(auth.requireRole(['SUPER_ADMIN']));

/** The Audit log page reads this record; `admin_audit` keeps the platform-only one. These changes belong to no organization. */
function auditChange(req, { resourceId, changes, metadata }) {
  const { id, email, role } = req.user || {};
  return logAudit({
    action: ACTION_TYPES.SETTINGS_CHANGED,
    resourceType: RESOURCE_TYPES.SYSTEM_CONFIG,
    resourceId,
    user: { id, email, role },
    changes,
    metadata,
    ipAddress: req.ip,
    userAgent: req.get('user-agent'),
  });
}

function environmentSsoProvider() { return ssoProviders.envProvider(require('../config')); }
router.get('/providers', asyncHandler(async (_req, res) => {
  const config = require('../config');
  res.json({ providers: await ssoProviders.list(mongodb.getDb(), environmentSsoProvider()), callbackUrl: config.oidc?.redirectUri || `${String(config.frontendUrl || '').replace(/\/$/, '')}/api/v1/auth/sso/callback` });
}));
router.post('/providers', asyncHandler(async (req, res) => {
  const provider = await ssoProviders.save(mongodb.getDb(), req.body || {}, null, req.user, environmentSsoProvider());
  await auditChange(req, { resourceId: provider.id, changes: { after: provider }, metadata: { setting: 'Sign-in provider', label: provider.label, change: 'added' } });
  res.status(201).json({ provider });
}));
router.put('/providers/:id', asyncHandler(async (req, res) => {
  const before = await ssoProviders.get(mongodb.getDb(), req.params.id, environmentSsoProvider());
  const provider = await ssoProviders.save(mongodb.getDb(), req.body || {}, req.params.id, req.user, environmentSsoProvider());
  await auditChange(req, { resourceId: provider.id, changes: { before: ssoProviders.publicProvider(before), after: provider }, metadata: { setting: 'Sign-in provider', label: provider.label, change: 'updated' } });
  res.json({ provider });
}));
router.delete('/providers/:id', asyncHandler(async (req, res) => {
  const before = await ssoProviders.get(mongodb.getDb(), req.params.id, null);
  await ssoProviders.remove(mongodb.getDb(), req.params.id, req.user);
  await auditChange(req, { resourceId: req.params.id, changes: { before: before && ssoProviders.publicProvider(before) }, metadata: { setting: 'Sign-in provider', label: before?.label, change: 'removed' } });
  res.sendStatus(204);
}));

function safeValue(key, value) { return settings.publicSetting(key, value); }
async function decryptBackup(passphrase, backup) {
  const parsed = await backupCrypto.decryptBackup(backup, passphrase);
  if (parsed.format !== 'icp-instance-backup-v1') throw new Error('Invalid backup format');
  return parsed;
}
async function writeSetting(req, key, rawValue, reset = false) {
  const spec = settings.registry[key];
  if (!spec) throw Object.assign(new Error(`Unknown instance setting: ${key}`), { statusCode: 404 });
  const db = mongodb.getDb();
  const oldValues = await settings.getEffectiveValues(db, { force: true });
  if (!reset && spec.type === 'secret' && (rawValue === settings.MASK || rawValue === '')) return safeValue(key, oldValues[key]);
  const next = reset ? spec.default : settings.validate(key, rawValue);
  if (key === 'clickhouseEnabled' && next && !oldValues.clickhouseUrl) {
    throw Object.assign(new Error('Set a ClickHouse URL before enabling ClickHouse, then restart the backend'), { statusCode: 400 });
  }
  const stored = settings.encode(key, next);
  const now = new Date();
  if (reset) await db.collection('instance_settings').deleteOne({ _id: key });
  else await db.collection('instance_settings').updateOne({ _id: key }, { $set: { value: stored, updatedAt: now, updatedBy: String(req.user?.id || '') } }, { upsert: true });
  settings.clearCache();
  const fresh = await settings.getEffectiveValues(db, { force: true });
  const oldValue = oldValues[key];
  const newValue = fresh[key];
  const redacted = spec.type === 'secret';
  await db.collection('instance_settings_history').insertOne({
    key,
    action: reset ? 'reset' : 'update',
    oldValue: redacted ? (oldValue ? '[redacted]' : '') : oldValue,
    newValue: redacted ? (newValue ? '[redacted]' : '') : newValue,
    actorId: String(req.user?.id || ''),
    actorEmail: req.user?.email || '',
    createdAt: now,
    applies: spec.applies,
  });
  await db.collection('admin_audit').insertOne({
    action: 'instance_setting_changed',
    resourceType: 'instance_setting',
    resourceId: key,
    adminId: String(req.user?.id || ''),
    adminEmail: req.user?.email || '',
    adminRole: req.user?.role || 'SUPER_ADMIN',
    success: true,
    metadata: { action: reset ? 'reset' : 'update', applies: spec.applies, oldValue: redacted ? settings.historyValue(key, oldValue) : oldValue, newValue: redacted ? settings.historyValue(key, newValue) : newValue },
    createdAt: now,
  });
  await auditChange(req, {
    resourceId: key,
    changes: { before: { value: settings.historyValue(key, oldValue) }, after: { value: settings.historyValue(key, newValue) } },
    metadata: { setting: spec.label, change: reset ? 'reset to default' : 'updated', applies: spec.applies === 'restart' ? 'after restart' : 'at once' },
  });
  if (key === 'errorLogRetentionDays') await applyErrorLogRetention(db, Number(newValue));
  log('info', 'Instance setting changed', { key, action: reset ? 'reset' : 'update', applies: spec.applies, actorId: String(req.user?.id || '') });
  return safeValue(key, newValue);
}
/** The server settings in an exported file that this server can load: known, and never a secret. */
function loadableSettings(parsed) {
  return Object.entries(parsed.settings || {})
    .filter(([key]) => settings.registry[key] && settings.registry[key].type !== 'secret')
    .map(([key, value]) => [key, settings.validate(key, value)]);
}
async function applyErrorLogRetention(db, days) {
  const collection = db.collection('error_logs');
  const indexes = await collection.listIndexes().toArray().catch((error) => {
    if (error.codeName === 'NamespaceNotFound') return [];
    throw error;
  });
  const createdAtIndex = indexes.find((index) => index.key?.createdAt === 1);
  if (createdAtIndex) {
    await db.command({ collMod: 'error_logs', index: { keyPattern: { createdAt: 1 }, expireAfterSeconds: days * 86400 } });
  } else {
    await collection.createIndex({ createdAt: 1 }, { expireAfterSeconds: days * 86400, name: 'created_at_ttl_idx' });
  }
}

router.get('/', asyncHandler(async (_req, res) => {
  const values = await settings.getEffectiveValues(mongodb.getDb());
  res.json({ settings: Object.keys(settings.registry).map((key) => safeValue(key, values[key])) });
}));

router.get('/:key/history', asyncHandler(async (req, res) => {
  if (!settings.registry[req.params.key]) return res.status(404).json({ error: 'Unknown instance setting' });
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const history = await mongodb.getDb().collection('instance_settings_history').find({ key: req.params.key }).sort({ createdAt: -1 }).limit(limit).toArray();
  res.json({ history });
}));

router.get('/:key', asyncHandler(async (req, res) => {
  if (!settings.registry[req.params.key]) return res.status(404).json({ error: 'Unknown instance setting' });
  const values = await settings.getEffectiveValues(mongodb.getDb());
  res.json(safeValue(req.params.key, values[req.params.key]));
}));

router.put('/:key', asyncHandler(async (req, res) => {
  if (!Object.hasOwn(req.body || {}, 'value')) return res.status(400).json({ error: 'value is required' });
  res.json({ setting: await writeSetting(req, req.params.key, req.body.value) });
}));

router.delete('/:key', asyncHandler(async (req, res) => {
  res.json({ setting: await writeSetting(req, req.params.key, undefined, true) });
}));

// A bounded latest-release lookup. Network failure is an informational state, never an update action.
router.get('/meta/version', asyncHandler(async (_req, res) => {
  const pkg = require('../../package.json');
  let latest = null;
  let updateAvailable = null;
  let updateCheck = 'unavailable';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch('https://api.github.com/repos/varaprasadreddy9676/integration-control-plane/releases/latest', { signal: controller.signal, headers: { Accept: 'application/vnd.github+json' } });
    if (response.ok) {
      const release = await response.json();
      latest = release.tag_name || null;
      updateCheck = latest ? 'checked' : 'unavailable';
      const parts = (value) => String(value || '').replace(/^v/i, '').split('.').slice(0, 3).map((part) => Number.parseInt(part, 10));
      const currentParts = parts(pkg.version);
      const latestParts = parts(latest);
      if (currentParts.length === 3 && latestParts.length === 3 && currentParts.every(Number.isFinite) && latestParts.every(Number.isFinite)) {
        updateAvailable = latestParts.some((part, index) => part > currentParts[index] && latestParts.slice(0, index).every((prior, priorIndex) => prior === currentParts[priorIndex]));
      }
    }
  } catch { /* no internet or short timeout */ }
  finally { clearTimeout(timeout); }
  res.json({ version: pkg.version, commit: process.env.GIT_COMMIT || process.env.COMMIT_SHA || process.env.SOURCE_VERSION || null, latest, updateAvailable, updateCheck });
}));

// Exports contain settings and organization/integration definitions only. Credentials are placeholders.
router.post('/backup/export', asyncHandler(async (req, res) => {
  const passphrase = req.body?.passphrase;
  if (typeof passphrase !== 'string' || passphrase.length < 12) return res.status(400).json({ error: 'Use a passphrase with at least 12 characters' });
  const db = mongodb.getDb();
  const values = await settings.getEffectiveValues(db);
  const safeValues = Object.fromEntries(Object.entries(values).filter(([key]) => settings.registry[key].type !== 'secret'));
  const [organizations, integrations] = await Promise.all([
    db.collection('organizations').find({}).toArray(),
    db.collection('integration_configs').find({}).toArray(),
  ]);
  const strip = (doc) => {
    const copy = { ...doc };
    copy.id = doc._id?.toString();
    delete copy._id;
    return copy;
  };
  const payload = Buffer.from(JSON.stringify({ format: 'icp-instance-backup-v1', exportedAt: new Date().toISOString(), settings: safeValues, organizations: organizations.map(strip), integrations: integrations.map(strip) }));
  const encrypted = await backupCrypto.encryptBackup(JSON.parse(payload.toString('utf8')), passphrase);
  res.json({ ...encrypted, note: 'Large logs and deliveries are not included.' });
}));

router.post('/backup/preview', asyncHandler(async (req, res) => {
  const { passphrase, backup } = req.body || {};
  if (typeof passphrase !== 'string' || !backup || backup.format !== 'icp-instance-backup-encrypted-v1') return res.status(400).json({ error: 'A valid encrypted backup and passphrase are required' });
  let parsed;
  try { parsed = await decryptBackup(passphrase, backup); }
  catch { return res.status(400).json({ error: 'The passphrase is wrong or the backup is damaged' }); }
  const db = mongodb.getDb();
  const asId = (value) => /^[a-f\d]{24}$/i.test(String(value || '')) ? new mongodb.ObjectId(value) : String(value || '');
  const organizationIds = (parsed.organizations || []).map((org) => asId(org.id));
  const integrationIds = (parsed.integrations || []).map((item) => asId(item.id));
  const loaded = loadableSettings(parsed);
  const [existingOrganizations, existingIntegrations, current] = await Promise.all([
    db.collection('organizations').countDocuments({ _id: { $in: organizationIds } }),
    db.collection('integration_configs').countDocuments({ _id: { $in: integrationIds } }),
    settings.getEffectiveValues(db),
  ]);
  const settingChanges = loaded
    .filter(([key, value]) => JSON.stringify(current[key] ?? null) !== JSON.stringify(value ?? null))
    .map(([key, value]) => ({ key, label: settings.registry[key].label, from: current[key] ?? null, to: value }));
  return res.json({
    valid: true,
    dryRun: true,
    summary: { organizationsCreated: organizationIds.length - existingOrganizations, organizationsOverwritten: existingOrganizations, integrationsCreated: integrationIds.length - existingIntegrations, integrationsOverwritten: existingIntegrations, settings: loaded.length },
    settingChanges,
    note: 'Preview only. Large logs and deliveries are not included; MongoDB backups require mongodump.',
  });
}));

router.post('/backup/restore', asyncHandler(async (req, res) => {
  let parsed;
  try { parsed = await decryptBackup(req.body?.passphrase, req.body?.backup); }
  catch { return res.status(400).json({ error: 'The passphrase is wrong or the backup is damaged' }); }
  if (req.body?.confirm !== true) return res.status(400).json({ error: 'Explicit restore confirmation is required' });
  // Checked before the first write, so a file with a bad value changes nothing.
  const loaded = loadableSettings(parsed);
  const db = mongodb.getDb();
  const toId = (value) => /^[a-f\d]{24}$/i.test(String(value || '')) ? new mongodb.ObjectId(value) : String(value || '');
  let orgsCreated = 0;
  let orgsUpdated = 0;
  let integrationsCreated = 0;
  let integrationsUpdated = 0;
  for (const row of parsed.organizations || []) {
    const id = toId(row.id);
    const { id: _id, ...doc } = row;
    const existed = await db.collection('organizations').findOne({ _id: id }, { projection: { _id: 1 } });
    await db.collection('organizations').replaceOne({ _id: id }, { ...doc, _id: id }, { upsert: true });
    if (existed) orgsUpdated++;
    else orgsCreated++;
  }
  for (const row of parsed.integrations || []) {
    const id = toId(row.id);
    const { id: _id, ...doc } = row;
    const existed = await db.collection('integration_configs').findOne({ _id: id }, { projection: { _id: 1 } });
    await db.collection('integration_configs').replaceOne({ _id: id }, { ...doc, _id: id }, { upsert: true });
    existed ? integrationsUpdated++ : integrationsCreated++;
  }
  for (const [key, value] of loaded) {
    await db.collection('instance_settings').updateOne({ _id: key }, { $set: { value, updatedAt: new Date(), updatedBy: String(req.user?.id || '') } }, { upsert: true });
  }
  if (Object.hasOwn(parsed.settings || {}, 'errorLogRetentionDays')) {
    await applyErrorLogRetention(db, Number(parsed.settings.errorLogRetentionDays));
  }
  settings.clearCache();
  const restoredAt = new Date();
  const auditSummary = { organizationsCreated: orgsCreated, organizationsOverwritten: orgsUpdated, integrationsCreated, integrationsOverwritten: integrationsUpdated, settingsOverwritten: loaded.length };
  await db.collection('instance_settings_history').insertOne({ key: '*', action: 'restore', oldValue: '[redacted]', newValue: '[redacted]', actorId: String(req.user?.id || ''), actorEmail: req.user?.email || '', createdAt: restoredAt, applies: 'mixed' });
  await db.collection('admin_audit').insertOne({ action: 'instance_backup_restored', resourceType: 'instance_backup', resourceId: 'restore', adminId: String(req.user?.id || ''), adminEmail: req.user?.email || '', adminRole: req.user?.role || 'SUPER_ADMIN', success: true, metadata: auditSummary, createdAt: restoredAt });
  await auditChange(req, { resourceId: 'settings-file', metadata: { setting: 'Settings and integrations from another server', change: 'loaded from a file', ...auditSummary } });
  res.json({ restored: true, summary: auditSummary, note: 'Large logs and deliveries are not included.' });
}));

module.exports = router;
