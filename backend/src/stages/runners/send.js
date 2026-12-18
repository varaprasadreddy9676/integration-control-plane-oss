'use strict';

const crypto = require('crypto');
const { scheduledIdempotencyKey } = require('../../utils/scheduled-idempotency-key');
const { resolveTemplate, resolveMap } = require('../binding');
const { expressionsIn, BindingError } = require('../binding');
const { LIMITS } = require('../config');

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const AUTH = ['NONE', 'API_KEY', 'BASIC', 'OAUTH2', 'CUSTOM', 'HMAC'];
const FORBIDDEN_SECRET_FIELDS = new Set(['secret', 'password', 'token', 'apikey', 'clientsecret', 'clientid', 'username', 'accesskey', 'signingsecret']);

function hasRawSecret(value) {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) => FORBIDDEN_SECRET_FIELDS.has(key.toLowerCase().replace(/[_-]/g, '')) || hasRawSecret(child));
}

function resolveBody(value, scopes) {
  if (typeof value === 'string') return resolveTemplate(value, scopes);
  if (Array.isArray(value)) return value.map((item) => resolveBody(item, scopes));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveBody(item, scopes)]));
  return value;
}

function validate(config) {
  const errors = [];
  const target = config.target || {};
  if (typeof target.url !== 'string' || !target.url.trim()) errors.push({ path: 'target.url', message: 'A target URL is required' });
  if (!METHODS.includes(String(target.method || 'POST').toUpperCase())) errors.push({ path: 'target.method', message: `method is one of ${METHODS.join(', ')}` });
  const auth = target.auth || { type: 'NONE' };
  if (!AUTH.includes(auth.type || 'NONE')) errors.push({ path: 'target.auth.type', message: `auth type is one of ${AUTH.join(', ')}` });
  if (auth.type && auth.type !== 'NONE' && typeof auth.credentialRef !== 'string') errors.push({ path: 'target.auth.credentialRef', message: 'Credentials are referenced by credentialRef; raw secret values are not allowed here' });
  if (hasRawSecret(auth)) errors.push({ path: 'target.auth', message: 'Store credentials in the credential store; raw credential fields are not allowed in stage config' });
  if (target.headers && (typeof target.headers !== 'object' || Array.isArray(target.headers))) errors.push({ path: 'target.headers', message: 'headers is an object' });
  for (const [name, value] of Object.entries(target.headers || {})) {
    if (/^(authorization|api-key|x-api-key)$/i.test(name) && typeof value === 'string' && !value.includes('{{ credential.')) errors.push({ path: `target.headers.${name}`, message: 'Put authentication in a credential reference, not in a literal header' });
  }
  const checkTemplates = (value, path) => {
    if (typeof value === 'string') {
      try { expressionsIn(value); } catch (error) { if (error instanceof BindingError) errors.push({ path, message: error.message }); else throw error; }
    } else if (Array.isArray(value)) value.forEach((item, index) => checkTemplates(item, `${path}[${index}]`));
    else if (value && typeof value === 'object') Object.entries(value).forEach(([key, item]) => checkTemplates(item, `${path}.${key}`));
  };
  checkTemplates(target.url, 'target.url');
  checkTemplates(target.headers, 'target.headers');
  checkTemplates(target.body, 'target.body');
  const timeoutMs = target.timeoutMs ?? 15000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) errors.push({ path: 'target.timeoutMs', message: 'timeoutMs is 100 to 60000' });
  if (target.retries !== undefined && (!Number.isInteger(target.retries) || target.retries < 0 || target.retries > 10)) errors.push({ path: 'target.retries', message: 'retries is 0 to 10' });
  if (config.delay && (!Number.isInteger(config.delay.afterSeconds) || config.delay.afterSeconds < 0 || config.delay.afterSeconds > LIMITS.maxAgeSeconds)) errors.push({ path: 'delay.afterSeconds', message: `afterSeconds is whole seconds from 0 to ${LIMITS.maxAgeSeconds}` });
  if (config.delay && config.delay.afterMilliseconds !== undefined && (!Number.isInteger(config.delay.afterMilliseconds) || config.delay.afterMilliseconds < 0 || config.delay.afterMilliseconds > 60000)) errors.push({ path: 'delay.afterMilliseconds', message: 'Internal legacy-action delay is 0 to 60000 milliseconds' });
  return errors;
}

async function run(ctx) {
  if (typeof ctx.sendDelivery !== 'function') return { outcome: 'error', errorCode: 'SEND_UNAVAILABLE', error: 'The delivery sender is unavailable', logs: [] };
  const config = ctx.stage.runner.config;
  const target = config.target;
  const scopes = { ...ctx.scope, inputs: ctx.inputs };
  try {
    const body = resolveBody(target.body, scopes);
    const headers = resolveMap(target.headers, scopes);
    const triggerType = config.triggerType || 'EVENT';
    const key = Number.isInteger(config.actionIndex)
      ? (triggerType === 'SCHEDULED' ? scheduledIdempotencyKey({ id: scopes.eventId, sendGeneration: scopes.sendGeneration }, config.actionIndex) : null)
      : crypto.createHash('sha256').update(`${ctx.meta.deliveryId}:${ctx.stage.id}:${ctx.meta.jobId || 'stage'}`).digest('hex');
    const response = await ctx.sendDelivery({
      url: resolveTemplate(target.url, scopes), method: String(target.method || 'POST').toUpperCase(), headers, body,
      auth: target.auth || { type: 'NONE' }, timeoutMs: target.timeoutMs ?? 15000, retries: target.retries ?? 0,
      idempotencyKey: key, parentDeliveryId: ctx.meta.deliveryId, stageId: ctx.stage.id,
      actionIndex: config.actionIndex, actionId: config.actionId, actionName: ctx.stage.name, triggerType: config.triggerType || 'EVENT',
    });
    return { outcome: 'ok', value: { status: response.status === 'SUCCESS' ? 'SENT' : 'FAILED', done: true, data: { deliveryLogId: response.logId || null, deliveryStatus: response.status || 'FAILED' } }, logs: [] };
  } catch (error) {
    return { outcome: 'error', errorCode: error.code || 'SEND_FAILED', error: error.message, logs: [] };
  }
}

module.exports = {
  type: 'send', label: 'Send', description: 'Deliver a message to a target using the delivery engine',
  hooks: ['after_delivery'],
  configSchema: { fields: [
    { name: 'target.url', label: 'URL', widget: 'text', required: true },
    { name: 'target.method', label: 'Method', widget: 'select', options: METHODS, default: 'POST' },
    { name: 'target.auth.type', label: 'Authentication', widget: 'select', options: AUTH, default: 'NONE' },
    { name: 'target.auth.credentialRef', label: 'Credential', widget: 'text' },
    { name: 'target.auth.config', label: 'Authentication options', widget: 'code', language: 'json', hint: 'Non-secret settings only; credential values belong in a credential reference' },
    { name: 'target.auth.signingSecretField', label: 'HMAC credential field', widget: 'text', hint: 'Credential field name; the secret itself stays in the credential store' },
    { name: 'target.headers', label: 'Headers', widget: 'key-value' },
    { name: 'target.body', label: 'Body template', widget: 'code', language: 'json' },
    { name: 'target.timeoutMs', label: 'Timeout', widget: 'text', valueType: 'number', default: 15000 },
    { name: 'target.retries', label: 'Retries', widget: 'text', valueType: 'number', default: 0 },
    { name: 'delay.afterSeconds', label: 'Delay seconds', widget: 'text', valueType: 'number' },
  ] },
  presentation: { icon: 'send', summary: [{ field: 'target.url', as: 'host' }], mayDecide: true, outputs: {} },
  validate, outputs: () => [{ name: 'deliveryLogId', type: 'string' }, { name: 'deliveryStatus', type: 'string' }], run,
};
