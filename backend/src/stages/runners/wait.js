'use strict';

const { waitUntil, HM } = require('./wait-time');
const { LIMITS } = require('../config');

function validate(config) {
  const modes = Number(config.afterSeconds !== undefined) + Number(config.untilTime !== undefined) + Number(config.window !== undefined) + Number(config.dynamicFromData !== undefined) + Number(config.relativeToTimestamp !== undefined);
  const errors = [];
  if (modes !== 1) errors.push({ path: '', message: 'Choose one wait mode' });
  if (config.afterSeconds !== undefined && (!Number.isInteger(config.afterSeconds) || config.afterSeconds < 0 || config.afterSeconds > 365 * 24 * 3600)) errors.push({ path: 'afterSeconds', message: 'afterSeconds is whole seconds from 0 to 365 days' });
  if (config.dynamicFromData && (!config.dynamicFromData.path || !['event', 'delivery', 'stages', 'vars'].includes(String(config.dynamicFromData.path).split('.')[0]))) errors.push({ path: 'dynamicFromData.path', message: 'path must point into event, delivery, stages or vars' });
  if (config.relativeToTimestamp && (!config.relativeToTimestamp.path || !Number.isInteger(config.relativeToTimestamp.offsetSeconds || 0))) errors.push({ path: 'relativeToTimestamp', message: 'path and whole-number offsetSeconds are required' });
  if (config.onInvalid !== undefined && !['skip', 'fail'].includes(config.onInvalid)) errors.push({ path: 'onInvalid', message: 'onInvalid is skip or fail' });
  if (config.untilTime !== undefined) {
    const time = typeof config.untilTime === 'string' ? config.untilTime : config.untilTime.time;
    if (!HM.test(time || '')) errors.push({ path: 'untilTime', message: 'time is HH:MM' });
    const timezone = typeof config.untilTime === 'object' ? config.untilTime.timezone : config.timezone;
    if (timezone !== undefined && typeof timezone !== 'string') errors.push({ path: 'timezone', message: 'timezone is patient, org or an IANA timezone' });
    if (timezone && !['patient', 'org'].includes(timezone)) {
      try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(); } catch (_error) { errors.push({ path: 'timezone', message: 'timezone must be a valid IANA timezone' }); }
    }
  }
  if (config.window !== undefined) {
    const w = config.window || {};
    if (!HM.test(w.start || '') || !HM.test(w.end || '') || w.start === w.end) errors.push({ path: 'window', message: 'window needs different start and end HH:MM values' });
    if (!['delay', 'skip'].includes(w.onOutside)) errors.push({ path: 'window.onOutside', message: 'onOutside is delay or skip' });
    const days = w.days || w.weekdays;
    if (days !== undefined && (!Array.isArray(days) || !days.length || days.some((day) => !(Number.isInteger(day) && day >= 0 && day <= 6) && !/^(sun|mon|tue|wed|thu|fri|sat)(day)?$/i.test(String(day))))) errors.push({ path: 'window.days', message: 'days is a non-empty list of weekday names or numbers from 0 to 6' });
    if (w.timezone !== undefined && typeof w.timezone !== 'string') errors.push({ path: 'window.timezone', message: 'timezone is patient, org or an IANA timezone' });
    if (w.timezone && !['patient', 'org'].includes(w.timezone)) {
      try { new Intl.DateTimeFormat('en', { timeZone: w.timezone }).format(); } catch (_error) { errors.push({ path: 'window.timezone', message: 'timezone must be a valid IANA timezone' }); }
    }
  }
  return errors;
}

async function run(ctx) {
  const config = ctx.stage.runner.config;
  try {
    const alreadyDue = ctx.scope.run && ctx.scope.run.waitUntilAt && new Date(ctx.scope.run.waitUntilAt) <= new Date();
    if (alreadyDue) return { outcome: 'ok', value: { status: 'WAITED', done: true, data: {} }, logs: [] };
    const nextRunAt = waitUntil(config, ctx.scope, ctx.integration);
    if (nextRunAt === null) return { outcome: 'skipped', reason: 'Outside the send window', logs: [] };
    if (nextRunAt.getTime() - Date.now() > 365 * 24 * 3600 * 1000) throw new Error('The wait is longer than the 365 day maximum');
    return { outcome: 'ok', value: { status: 'WAITING', done: false, data: {} }, nextRunAt, logs: [] };
  } catch (error) {
    if (config.onInvalid === 'skip') return { outcome: 'skipped', reason: error.message, logs: [{ level: 'warn', message: `Wait skipped: ${error.message}` }] };
    return { outcome: 'error', errorCode: 'INVALID_WAIT_TIME', error: error.message, logs: [] };
  }
}

module.exports = {
  type: 'wait', label: 'Wait', description: 'Resume this flow at a later time or in a send window',
  hooks: ['after_delivery'],
  configSchema: { fields: [
    { name: 'afterSeconds', label: 'Wait seconds', widget: 'text', valueType: 'number' },
    { name: 'dynamicFromData', label: 'Time from data', widget: 'code', language: 'json', hint: '{ "path": "event.appointmentAt" } (ISO time or duration such as 24h)' },
    { name: 'relativeToTimestamp', label: 'Offset from timestamp', widget: 'code', language: 'json', hint: '{ "path": "event.appointmentAt", "offsetSeconds": -86400 }' },
    { name: 'onInvalid', label: 'Invalid value', widget: 'select', options: ['skip', 'fail'] },
    { name: 'untilTime', label: 'Run at local time', widget: 'text', hint: 'HH:MM; timezone may be patient, org or IANA' },
    { name: 'timezone', label: 'Timezone', widget: 'text', hint: 'patient, org or an IANA timezone' },
    { name: 'window', label: 'Send window', widget: 'code', language: 'json' },
  ] },
  presentation: { icon: 'transform', summary: [{ field: 'afterSeconds', unit: 'seconds' }, { field: 'dynamicFromData', as: 'text' }], mayDecide: true, outputs: {}, defaultConfig: { afterSeconds: 60, onInvalid: 'fail' } },
  validate, outputs: () => [], run,
};
