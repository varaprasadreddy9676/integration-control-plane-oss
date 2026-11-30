'use strict';

const waiters = require('../waiters');
const { pathValue } = require('./wait-time');
const MAX_TIMEOUT_SECONDS = 30 * 24 * 3600;

function validate(config) {
  const errors = [];
  if (!Array.isArray(config.events) || !config.events.length) errors.push({ path: 'events', message: 'At least one event type is required' });
  for (const [index, event] of (config.events || []).entries()) {
    if (!event.eventType || typeof event.eventType !== 'string') errors.push({ path: `events[${index}].eventType`, message: 'eventType is required' });
    if (event.match) {
      try { require('../../processor/condition-evaluator').parseCondition(event.match, { event: {}, ctx: {} }); }
      catch (error) { errors.push({ path: `events[${index}].match`, message: error.message }); }
    }
  }
  if (!Number.isInteger(config.timeoutSeconds) || config.timeoutSeconds < 1 || config.timeoutSeconds > MAX_TIMEOUT_SECONDS) errors.push({ path: 'timeoutSeconds', message: 'timeoutSeconds is from 1 to 30 days' });
  if (!config.subjectKey || typeof config.subjectKey !== 'string' || !/^event\.[A-Za-z0-9_$-]+(?:\.[A-Za-z0-9_$-]+)*$/.test(config.subjectKey)) errors.push({ path: 'subjectKey', message: 'subjectKey is a path into event data' });
  return errors;
}

async function run(ctx) {
  const config = ctx.stage.runner.config || {};
  const id = `${ctx.meta.jobId}:${ctx.meta.seq}`;
  let existing = await require('../../mongodb').getDbSafe().then((db) => db.collection(waiters.COLLECTION).findOne({ _id: id }));
  if (existing && existing.state === 'WAITING' && existing.timeoutAt <= new Date()) existing = await waiters.finishTimeout(id) || existing;
  if (existing && existing.state !== 'WAITING') {
    const event = existing.event || {};
    return { outcome: 'ok', value: { status: existing.matched ? 'EVENT_MATCHED' : 'EVENT_TIMEOUT', done: true, data: { matched: Boolean(existing.matched), event } }, logs: [{ level: 'info', message: existing.matched ? `Matched ${existing.eventType}` : 'Wait timed out without a match' }] };
  }
  const subjectKey = pathValue(ctx.scope, config.subjectKey);
  if (subjectKey === undefined || subjectKey === null || subjectKey === '') return { outcome: 'skipped', reason: `Event wait skipped: missing subject key at ${config.subjectKey}`, logs: [{ level: 'warn', message: 'Event wait skipped because its subject key is missing' }] };
  const timeoutAt = new Date(Date.now() + config.timeoutSeconds * 1000);
  const saved = await waiters.createOrRead({ id, orgId: ctx.orgId, integrationId: ctx.meta.integrationId, stageId: ctx.stage.id, jobId: ctx.meta.jobId, subjectKey, subjectPath: config.subjectKey.replace(/^event\./, ''), events: config.events, timeoutAt });
  if (saved.state !== 'WAITING') return run(ctx);
  return { outcome: 'ok', value: { status: 'WAITING_FOR_EVENT', done: false, data: {} }, nextRunAt: saved.timeoutAt, logs: [] };
}

module.exports = {
  type: 'wait_for_event', label: 'Wait for event', description: 'Pause until the first matching event arrives or the timeout expires', hooks: ['after_delivery'],
  configSchema: { fields: [
    { name: 'events', label: 'Events and match conditions', widget: 'code', language: 'json' },
    { name: 'timeoutSeconds', label: 'Timeout seconds', widget: 'text', valueType: 'number' },
    { name: 'subjectKey', label: 'Recipient key path', widget: 'text' },
  ] },
  presentation: { icon: 'transform', summary: [{ field: 'timeoutSeconds', unit: 'seconds' }], mayDecide: true, outputs: {}, defaultConfig: { events: [{ eventType: 'appointment.confirmed' }], timeoutSeconds: 86400, subjectKey: 'event.patientId' } },
  validate, outputs: () => [{ name: 'matched', type: 'boolean' }, { name: 'event', type: 'object' }], run,
};
