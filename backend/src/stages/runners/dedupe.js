'use strict';

const crypto = require('crypto');
const mongodb = require('../../mongodb');
const { resolveTemplate } = require('../binding');
const COLLECTION = 'stage_dedupe_keys';
const DAY = 86400;

function validate(config) {
  const errors = [];
  if (typeof config.key !== 'string' || !config.key) errors.push({ path: 'key', message: 'A rendered dedupe key is required' });
  if (config.windowSeconds !== undefined && (!Number.isInteger(config.windowSeconds) || config.windowSeconds < 1 || config.windowSeconds > 31 * DAY)) errors.push({ path: 'windowSeconds', message: 'windowSeconds is from 1 to 31 days' });
  return errors;
}

async function run(ctx) {
  const config = ctx.stage.runner.config || {};
  let rendered;
  try { rendered = resolveTemplate(config.key, ctx.scope); } catch (error) { return { outcome: 'skipped', reason: `Dedupe skipped: ${error.message}`, logs: [{ level: 'info', message: `Dedupe skipped: ${error.message}` }] }; }
  if (rendered === undefined || rendered === null || rendered === '') return { outcome: 'skipped', reason: 'Dedupe skipped: key is missing', logs: [{ level: 'info', message: 'Dedupe skipped because its key is missing' }] };
  const id = crypto.createHash('sha256').update([ctx.orgId, ctx.meta.integrationId, String(rendered)].join('\u001f')).digest('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + (config.windowSeconds || DAY) * 1000);
  const col = (await mongodb.getDbSafe()).collection(COLLECTION);
  let inserted = false;
  try {
    await col.insertOne({ _id: id, orgId: ctx.orgId, integrationId: String(ctx.meta.integrationId), createdAt: now, expiresAt });
    inserted = true;
  } catch (error) {
    if (error.code !== 11000) throw error;
    const replaced = await col.findOneAndUpdate({ _id: id, expiresAt: { $lte: now } }, { $set: { createdAt: now, expiresAt } }, { returnDocument: 'after' });
    const replacedDoc = replaced && Object.prototype.hasOwnProperty.call(replaced, 'value') ? replaced.value : replaced;
    inserted = Boolean(replacedDoc);
  }
  if (!inserted) return { outcome: 'skipped', reason: 'Duplicate key is still within its dedupe window', logs: [{ level: 'info', message: 'Dedupe skipped a repeated key' }] };
  return { outcome: 'ok', value: { status: 'FIRST', data: {} }, logs: [] };
}

module.exports = {
  type: 'dedupe', label: 'Dedupe', description: 'Allow a rendered key only once within its window', hooks: ['before_send', 'after_delivery'],
  configSchema: { fields: [
    { name: 'key', label: 'Key template', widget: 'text' },
    { name: 'windowSeconds', label: 'Window seconds', widget: 'text', valueType: 'number' },
  ] },
  presentation: { icon: 'transform', summary: [{ field: 'windowSeconds', unit: 'seconds' }], mayDecide: true, outputs: {}, defaultConfig: { key: '{{ event.id }}', windowSeconds: DAY } },
  validate, outputs: () => [], run,
};
