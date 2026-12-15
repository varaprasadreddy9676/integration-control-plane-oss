'use strict';

const { destinationTypes } = require('./destinations');

const COLLECTION = 'backup_settings';
const ID = 'main';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function defaults(env = process.env) {
  return {
    enabled: false,
    timeOfDay: '02:30',
    destination: { type: 'local', path: env.BACKUP_DIR || '/backups' },
    keepStateCopies: 14,
    keepLogDays: 35,
    restoreCheck: true,
    logRetentionDays: null, // null = never remove old logs
  };
}

function bad(message) { return Object.assign(new Error(message), { statusCode: 400 }); }
function whole(value, min, max, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${label} must be a whole number from ${min} to ${max}`);
  return n;
}

/** Checks a full or partial settings object and returns the cleaned full object. */
function validate(input, current = defaults()) {
  const next = { ...current, ...(input || {}) };
  if (typeof next.enabled !== 'boolean') throw bad('Backups must be on or off');
  if (typeof next.restoreCheck !== 'boolean') throw bad('The restore check must be on or off');
  if (typeof next.timeOfDay !== 'string' || !TIME.test(next.timeOfDay)) throw bad('Time of day must look like 02:30');
  next.keepStateCopies = whole(next.keepStateCopies, 1, 365, 'Copies of settings and state to keep');
  next.keepLogDays = whole(next.keepLogDays, 1, 3650, 'Days of log copies to keep');
  if (next.logRetentionDays !== null && next.logRetentionDays !== undefined) next.logRetentionDays = whole(next.logRetentionDays, 7, 3650, 'Days of logs to keep');
  else next.logRetentionDays = null;
  const destination = next.destination || {};
  if (!destinationTypes.includes(destination.type)) throw bad('Choose where to keep backups from the list');
  if (destination.type === 'local') {
    if (typeof destination.path !== 'string' || !destination.path.startsWith('/')) throw bad('The backup folder must be a full path such as /backups');
    next.destination = { type: 'local', path: destination.path.replace(/\/+$/, '') || '/' };
  }
  return { enabled: next.enabled, timeOfDay: next.timeOfDay, destination: next.destination, keepStateCopies: next.keepStateCopies, keepLogDays: next.keepLogDays, restoreCheck: next.restoreCheck, logRetentionDays: next.logRetentionDays };
}

async function load(db) {
  const stored = await db.collection(COLLECTION).findOne({ _id: ID });
  const { _id, updatedAt, updatedBy, ...rest } = stored || {};
  return validate(rest, defaults());
}

async function save(db, input, user) {
  const next = validate(input, await load(db));
  await db.collection(COLLECTION).replaceOne({ _id: ID }, { _id: ID, ...next, updatedAt: new Date(), updatedBy: user || null }, { upsert: true });
  return next;
}

/** The next time the nightly run is due, in the server's time zone; null when backups are off. */
function nextRunAt(settings, now = new Date()) {
  if (!settings.enabled) return null;
  const [h, m] = settings.timeOfDay.split(':').map(Number);
  const at = new Date(now);
  at.setHours(h, m, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return at;
}

module.exports = { defaults, validate, load, save, nextRunAt };
