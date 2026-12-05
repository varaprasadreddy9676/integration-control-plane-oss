'use strict';

const crypto = require('crypto');
const { encrypt, decrypt } = require('../utils/secret-crypto');

const MASK = '********';
const TYPES = ['google', 'microsoft', 'github', 'oidc'];
// Organization roles only: SUPER_ADMIN and ADMIN reach every organization, so a domain rule must never grant them.
const ALLOWED_ROLES = ['ORG_ADMIN', 'ORG_USER', 'INTEGRATION_EDITOR', 'VIEWER'];

function normalize(doc) {
  if (!doc || typeof doc !== 'object' || !TYPES.includes(doc.type)) throw Object.assign(new Error('Choose a supported sign-in provider type'), { statusCode: 400 });
  const type = doc.type;
  const label = String(doc.label || `Continue with ${type === 'oidc' ? 'SSO' : type[0].toUpperCase() + type.slice(1)}`).trim();
  const clientId = String(doc.clientId || '').trim();
  const clientSecret = String(doc.clientSecret || '');
  if (!label || label.length > 80 || !clientId || clientId.length > 512 || (!clientSecret && !doc.id)) throw Object.assign(new Error('Label, client ID, and client secret are required'), { statusCode: 400 });
  let issuerUrl = '';
  if (type === 'google') issuerUrl = 'https://accounts.google.com';
  if (type === 'microsoft') {
    const directoryId = String(doc.directoryId || '').trim();
    if (!/^[a-f\d-]{36}$/i.test(directoryId)) throw Object.assign(new Error('Enter a valid Microsoft directory (tenant) ID'), { statusCode: 400 });
    issuerUrl = `https://login.microsoftonline.com/${directoryId}/v2.0`;
  }
  if (type === 'oidc') {
    try {
      const url = new URL(doc.issuerUrl);
      const localHttp = url.protocol === 'http:' && ['keycloak', 'localhost', '127.0.0.1'].includes(url.hostname);
      if (url.protocol !== 'https:' && !localHttp) throw new Error();
      issuerUrl = url.href.replace(/\/$/, '');
    }
    catch { throw Object.assign(new Error('Issuer must be a valid HTTPS URL'), { statusCode: 400 }); }
  }
  const domains = Array.isArray(doc.allowedDomains) ? doc.allowedDomains : String(doc.allowedDomains || '').split(',');
  const allowedDomains = [...new Set(domains.map((domain) => String(domain).trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];
  if (allowedDomains.some((domain) => !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(domain))) throw Object.assign(new Error('Enter valid email domains'), { statusCode: 400 });
  const autoJoinRules = Array.isArray(doc.autoJoinRules) ? doc.autoJoinRules.map((rule) => ({
    id: String(rule.id || crypto.randomUUID()), domain: String(rule.domain || '').trim().toLowerCase().replace(/^@/, ''),
    orgId: Number(rule.orgId), role: String(rule.role || ''),
  })) : [];
  if (autoJoinRules.some((rule) => !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(rule.domain) || !Number.isInteger(rule.orgId) || rule.orgId < 1 || !ALLOWED_ROLES.includes(rule.role))) throw Object.assign(new Error('Each join rule needs a valid domain, organization, and non-super-admin role'), { statusCode: 400 });
  return { type, label, clientId, clientSecret, issuerUrl, directoryId: type === 'microsoft' ? doc.directoryId : undefined,
    allowedDomains, enabled: doc.enabled !== false, order: Math.max(0, Number(doc.order) || 0), autoJoinRules };
}

function publicProvider(doc, env = false) {
  return { id: String(doc._id || doc.id), type: doc.type, label: doc.label, issuerUrl: doc.issuerUrl || '', ...(doc.type === 'microsoft' ? { directoryId: doc.directoryId || '' } : {}), clientId: doc.clientId || '', clientSecret: doc.clientSecret ? MASK : '', allowedDomains: doc.allowedDomains || [], enabled: Boolean(doc.enabled), order: Number(doc.order) || 0, autoJoinRules: doc.autoJoinRules || [], readOnly: env };
}

async function list(db, envProvider) {
  const rows = await db.collection('sso_providers').find({}).toArray();
  const providers = rows.map((row) => ({ ...row, clientSecret: row.clientSecret?.startsWith('enc:v1:') ? decrypt(row.clientSecret.slice(7)) : '' }));
  const all = envProvider ? [publicProvider(envProvider, true), ...providers.map((row) => publicProvider(row))] : providers.map((row) => publicProvider(row));
  return all.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

async function get(db, id, envProvider) {
  if (id === 'environment') return envProvider || null;
  const row = await db.collection('sso_providers').findOne({ _id: id });
  if (!row) return null;
  return { ...row, id: String(row._id), clientSecret: row.clientSecret?.startsWith('enc:v1:') ? decrypt(row.clientSecret.slice(7)) : '' };
}

async function save(db, raw, id, actor, envProvider) {
  if (id === 'environment') throw Object.assign(new Error('Environment provider is read-only'), { statusCode: 400 });
  const existing = id ? await get(db, id, envProvider) : null;
  if (id && !existing) throw Object.assign(new Error('Sign-in provider not found'), { statusCode: 404 });
  const input = { ...raw, id, clientSecret: raw.clientSecret === MASK ? existing?.clientSecret : raw.clientSecret };
  const value = normalize(input);
  const now = new Date();
  const doc = { ...value, _id: id || crypto.randomUUID(), clientSecret: `enc:v1:${encrypt(value.clientSecret)}`, createdAt: existing?.createdAt || now, updatedAt: now };
  await db.collection('sso_providers').replaceOne({ _id: doc._id }, doc, { upsert: true });
  await db.collection('admin_audit').insertOne({ action: 'sso_provider_changed', resourceType: 'sso_provider', resourceId: doc._id, adminId: String(actor?.id || ''), adminEmail: actor?.email || '', adminRole: actor?.role || '', success: true, metadata: { type: doc.type, label: doc.label, enabled: doc.enabled }, createdAt: now });
  return publicProvider(doc);
}

async function remove(db, id, actor) {
  const result = await db.collection('sso_providers').deleteOne({ _id: id });
  if (!result.deletedCount) throw Object.assign(new Error('Sign-in provider not found'), { statusCode: 404 });
  await db.collection('admin_audit').insertOne({ action: 'sso_provider_changed', resourceType: 'sso_provider', resourceId: id, adminId: String(actor?.id || ''), adminEmail: actor?.email || '', adminRole: actor?.role || '', success: true, metadata: { action: 'deleted' }, createdAt: new Date() });
}

function envProvider(config) {
  return config.oidc?.issuerUrl && config.oidc?.clientId && config.oidc?.clientSecret ? {
    id: 'environment', type: 'oidc', label: config.oidc.buttonLabel || 'Continue with SSO', issuerUrl: config.oidc.issuerUrl,
    clientId: config.oidc.clientId, clientSecret: config.oidc.clientSecret, allowedDomains: config.oidc.allowedDomains || [], enabled: true, order: -1,
    autoJoinRules: [], scopes: config.oidc.scopes || 'openid email profile',
  } : null;
}

module.exports = { TYPES, ALLOWED_ROLES, MASK, normalize, publicProvider, list, get, save, remove, envProvider };
