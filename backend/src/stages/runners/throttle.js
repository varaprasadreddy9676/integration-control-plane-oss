'use strict';

const crypto = require('crypto');
const mongodb = require('../../mongodb');
const { pathValue } = require('./wait-time');
const { resolveTemplate } = require('../binding');

const COLLECTION = 'stage_throttle_windows';
const DAY = 86400;
const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

function validate(config) {
  const errors = [];
  if (config.max !== undefined && (!Number.isInteger(config.max) || config.max < 1)) errors.push({ path: 'max', message: 'max is a positive whole number' });
  if (config.window !== undefined && config.window !== 'dynamic' && (!Number.isInteger(config.window) || config.window < 1 || config.window > 31 * DAY)) errors.push({ path: 'window', message: 'window is seconds from 1 to 31 days, or dynamic' });
  if (config.window === 'dynamic' && !config.windowPath) errors.push({ path: 'windowPath', message: 'windowPath is required for a dynamic window' });
  if (config.outcome !== undefined && !['skip_rest', 'continue'].includes(config.outcome)) errors.push({ path: 'outcome', message: 'outcome is skip_rest or continue' });
  return errors;
}

function duration(config, scope) {
  const value = config.window === 'dynamic' ? pathValue(scope, config.windowPath) : config.window;
  const seconds = Number(value === undefined ? DAY : value);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 31 * DAY) throw new Error('Throttle window must be whole seconds from 1 to 31 days');
  return seconds;
}

async function run(ctx) {
  const config = ctx.stage.runner.config || {};
  const event = ctx.scope.event || {};
  const subject = config.subjectKey ? pathValue(ctx.scope, config.subjectKey) : (event.subjectKey || event.recipientId || event.to || event.recipient || event.phone || event.mobile);
  if (subject === undefined || subject === null || subject === '') return { outcome: 'skipped', reason: 'Throttle skipped: recipient key is missing', logs: [{ level: 'info', message: 'Throttle skipped because the recipient key is missing' }] };
  let custom = '';
  try { if (config.key) custom = resolveTemplate(config.key, ctx.scope); } catch (error) { return { outcome: 'skipped', reason: `Throttle skipped: ${error.message}`, logs: [{ level: 'info', message: `Throttle skipped: ${error.message}` }] }; }
  const seconds = duration(config, ctx.scope);
  const now = new Date();
  const id = hash([ctx.orgId, ctx.meta.integrationId, subject, custom].join('\u001f'));
  const col = (await mongodb.getDbSafe()).collection(COLLECTION);
  let result;
  try {
    result = await col.findOneAndUpdate({ _id: id }, [{ $set: {
      orgId: ctx.orgId,
      integrationId: String(ctx.meta.integrationId),
      count: { $cond: [{ $or: [{ $eq: ['$count', null] }, { $lte: ['$expiresAt', now] }] }, 1, { $add: ['$count', 1] }] },
      openedAt: { $cond: [{ $or: [{ $eq: ['$count', null] }, { $lte: ['$expiresAt', now] }] }, now, '$openedAt'] },
      expiresAt: { $cond: [{ $or: [{ $eq: ['$count', null] }, { $lte: ['$expiresAt', now] }] }, new Date(now.getTime() + seconds * 1000), '$expiresAt'] },
    } }], { upsert: true, returnDocument: 'after' });
  } catch (error) {
    if (error.code !== 11000) throw error;
    result = await col.findOneAndUpdate({ _id: id }, [{ $set: {
      count: { $cond: [{ $lte: ['$expiresAt', now] }, 1, { $add: ['$count', 1] }] },
      openedAt: { $cond: [{ $lte: ['$expiresAt', now] }, now, '$openedAt'] },
      expiresAt: { $cond: [{ $lte: ['$expiresAt', now] }, new Date(now.getTime() + seconds * 1000), '$expiresAt'] },
    } }], { returnDocument: 'after' });
  }
  const doc = result && Object.prototype.hasOwnProperty.call(result, 'value') ? result.value : result;
  const max = config.max === undefined ? 1 : config.max;
  if (doc.count > max) return { outcome: 'ok', value: { status: 'THROTTLED', data: { branch: config.outcome === 'continue' ? 'continue' : 'skip_rest', windowEndsAt: doc.expiresAt.toISOString() } }, logs: [{ level: 'info', message: `Throttled until ${doc.expiresAt.toISOString()}` }] };
  return { outcome: 'ok', value: { status: 'ALLOWED', data: { windowEndsAt: doc.expiresAt.toISOString() } }, logs: [] };
}

module.exports = {
  type: 'throttle', label: 'Throttle', description: 'Limit how often a recipient can pass this step', hooks: ['before_send', 'after_delivery'],
  configSchema: { fields: [
    { name: 'key', label: 'Optional key template', widget: 'text' },
    { name: 'subjectKey', label: 'Recipient path', widget: 'text' },
    { name: 'window', label: 'Window seconds', widget: 'text', valueType: 'number' },
    { name: 'windowPath', label: 'Dynamic window path', widget: 'text' },
    { name: 'max', label: 'Maximum executions', widget: 'text', valueType: 'number' },
    { name: 'outcome', label: 'When exceeded', widget: 'select', options: ['skip_rest', 'continue'] },
  ] },
  presentation: { icon: 'transform', summary: [{ field: 'window', unit: 'seconds' }, { field: 'max', as: 'count' }], mayDecide: true, outputs: {}, defaultConfig: { window: DAY, max: 1, outcome: 'skip_rest' } },
  validate, outputs: () => [{ name: 'branch', type: 'string' }, { name: 'windowEndsAt', type: 'string' }], run,
};
