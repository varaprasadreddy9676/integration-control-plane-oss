'use strict';

const net = require('net');
const { destinationTypes } = require('./destinations');
const { encrypt } = require('../../utils/secret-crypto');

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

const text = (value) => (typeof value === 'string' ? value.trim() : '');
/** An address inside this machine or its own network: localhost, a one-word host name, or a private IP. */
function isPrivateHost(host) {
  if (!host.includes('.')) return !host.startsWith('[') || host === '[::1]';
  return net.isIPv4(host) && /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(host);
}

function cleanEndpoint(value) {
  const endpoint = text(value);
  if (!endpoint) return null;
  let url;
  try { url = new URL(endpoint); } catch (_error) { throw bad('The storage address must look like https://storage.example.com'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw bad('The storage address must look like https://storage.example.com');
  if (url.hostname.startsWith('169.254.')) throw bad('This storage address is not allowed');
  // Backups hold customer data: never send them unencrypted across the internet.
  if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) throw bad('The storage address must start with https://');
  return endpoint.replace(/\/+$/, '');
}

/** The S3 part of the settings. A new secret key is encrypted; a blank one keeps the saved key for the same account. */
function validateS3(input, saved) {
  const bucket = text(input.bucket);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,61}[A-Za-z0-9]$/.test(bucket)) throw bad('Enter the bucket name only, such as my-company-backups');
  const prefix = text(input.prefix).replace(/^\/+|\/+$/g, '');
  if (prefix && !/^[A-Za-z0-9._/-]+$/.test(prefix)) throw bad('The folder in the bucket can use letters, numbers, dots, dashes and slashes');
  const endpoint = cleanEndpoint(input.endpoint);
  const region = text(input.region);
  if (region && !/^[A-Za-z0-9-]+$/.test(region)) throw bad('The region must look like ap-south-1');
  if (!region && !endpoint) throw bad('Enter the region of the bucket, such as ap-south-1');
  const accessKeyId = text(input.accessKeyId);
  const secret = text(input.secretAccessKey);
  const next = { type: 's3', bucket, region: region || 'us-east-1', prefix, endpoint, accessKeyId };
  if (!accessKeyId) {
    if (secret) throw bad('Enter the access key ID that belongs to the secret access key');
    if (endpoint) throw bad('Enter the access key ID and secret access key');
    return next;
  }
  const sameAccount = saved?.type === 's3' && saved.accessKeyId === accessKeyId && (saved.endpoint || null) === endpoint;
  const kept = sameAccount ? saved.secretAccessKeyEncrypted : null;
  if (!secret && !kept) throw bad('Enter the secret access key');
  return { ...next, secretAccessKeyEncrypted: secret ? encrypt(secret) : kept };
}

/** The Azure part of the settings. A new account key is encrypted; a blank one keeps the saved key for the same account. */
function validateAzure(input, saved) {
  const account = text(input.account).toLowerCase();
  if (!/^[a-z0-9]{3,24}$/.test(account)) throw bad('Enter the storage account name only, such as mycompanybackups');
  const container = text(input.container);
  if (!/^(?=.{3,63}$)[a-z0-9]+(-[a-z0-9]+)*$/.test(container)) throw bad('Enter the container name only, in small letters, such as gateway-backups');
  const prefix = text(input.prefix).replace(/^\/+|\/+$/g, '');
  if (prefix && !/^[A-Za-z0-9._/-]+$/.test(prefix)) throw bad('The folder in the container can use letters, numbers, dots, dashes and slashes');
  const endpoint = cleanEndpoint(input.endpoint);
  const key = text(input.accountKey);
  if (key && !/^[A-Za-z0-9+/]+={0,2}$/.test(key)) throw bad('Paste the access key only, not the connection string');
  const sameAccount = saved?.type === 'azure' && saved.account === account && (saved.endpoint || null) === endpoint;
  const kept = sameAccount ? saved.accountKeyEncrypted : null;
  if (!key && !kept) throw bad('Enter the access key of the storage account');
  return { type: 'azure', account, container, prefix, endpoint, accountKeyEncrypted: key ? encrypt(key) : kept };
}

/** Settings as the console may see them: says that a secret key is saved, never what it is. */
function publicView(settings) {
  const { secretAccessKeyEncrypted, accountKeyEncrypted, ...destination } = settings.destination;
  if (destination.type === 'local') return { ...settings, destination };
  return { ...settings, destination: { ...destination, hasSecretKey: Boolean(secretAccessKeyEncrypted || accountKeyEncrypted) } };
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
  if (destination.type === 's3') next.destination = validateS3(destination, current.destination);
  if (destination.type === 'azure') next.destination = validateAzure(destination, current.destination);
  return { enabled: next.enabled, timeOfDay: next.timeOfDay, destination: next.destination, keepStateCopies: next.keepStateCopies, keepLogDays: next.keepLogDays, restoreCheck: next.restoreCheck, logRetentionDays: next.logRetentionDays };
}

async function load(db) {
  const stored = await db.collection(COLLECTION).findOne({ _id: ID });
  const { _id, updatedAt, updatedBy, ...rest } = stored || {};
  return validate(rest, { ...defaults(), ...(rest.destination ? { destination: rest.destination } : {}) });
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

module.exports = { defaults, validate, publicView, load, save, nextRunAt };
