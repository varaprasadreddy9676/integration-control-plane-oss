'use strict';

const config = require('../config');
const { encrypt, decrypt } = require('../utils/secret-crypto');
const net = require('net');

const MASK = '••••••••';
const CACHE_TTL_MS = 2000;
const registry = {
  frontendUrl: { label: 'Public base URL', description: 'The address people open the console at. It is used in links inside emails, alerts and portal invitations.', path: 'frontendUrl', type: 'url', applies: 'live', default: config.frontendUrl },
  corsAllowedOrigins: { label: 'CORS origins', description: 'Other websites whose pages may call this gateway from a browser.', path: 'corsAllowedOrigins', type: 'origins', applies: 'live', default: config.corsAllowedOrigins },
  internalNetworkAllowlist: { label: 'Internal network allowlist', description: 'Hosts on your private network that integrations may send to.', path: 'security.internalNetworkAllowlist', type: 'hosts', applies: 'live', default: config.security.internalNetworkAllowlist || [] },
  jsonBodyLimitMb: { label: 'JSON request body limit (MB)', description: 'The largest request the gateway accepts. Larger ones are refused.', path: 'http.jsonBodyLimitMb', type: 'integer', min: 1, max: 50, applies: 'restart', default: config.http.jsonBodyLimitMb },
  traceTruncationChars: { label: 'Trace body truncation length', description: 'How many characters of a script\'s input and output are kept in delivery traces.', path: 'limits.traceTruncationChars', type: 'integer', min: 100, max: 100000, applies: 'live', default: config.limits.traceTruncationChars },
  logLevel: { label: 'Log level', description: 'How much detail the gateway writes to its system logs. Debug levels fill the disk faster.', path: 'logging.level', type: 'enum', values: ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'], applies: 'live', default: config.logging.level },
  sendingPaused: { label: 'Pause sending', description: 'Whether the gateway stays paused: nothing is delivered, polled or emailed.', path: 'sending.paused', type: 'boolean', applies: 'restart', default: Boolean(config.sending && config.sending.paused) },
  instanceAlertOrgId: { label: 'Organization that receives instance alerts (backups)', description: 'The number of the organization that gets alerts about the gateway itself, such as a failed backup. Leave empty to let the gateway choose.', path: 'instanceAlertOrgId', type: 'integer', min: 1, max: 1000000000, applies: 'live', default: null },
  rateLimitEnabled: { label: 'Global rate limit enabled', description: 'Refuses requests from one address when it sends too many in a short time.', path: 'rateLimit.enabled', type: 'boolean', applies: 'live', default: config.rateLimit.enabled },
  rateLimitMaxRequests: { label: 'Global requests per window', description: 'How many requests one address may send in each time window.', path: 'rateLimit.maxRequests', type: 'integer', min: 1, max: 100000, applies: 'live', default: config.rateLimit.maxRequests },
  rateLimitWindowSeconds: { label: 'Global rate limit window (seconds)', description: 'The length of the time window in which requests are counted.', path: 'rateLimit.windowSeconds', type: 'integer', min: 1, max: 86400, applies: 'live', default: config.rateLimit.windowSeconds },
  errorLogRetentionDays: { label: 'Error log retention (days)', description: 'Error logs older than this are deleted automatically.', path: 'errorLogs.retentionDays', type: 'integer', min: 1, max: 3650, applies: 'live', default: 30 },
  memoryHeapThresholdMB: { label: 'Memory warning threshold (MB)', description: 'When the gateway uses more memory than this it stops itself so it can start fresh. Leave empty to let the gateway choose.', path: 'memory.heapThresholdMB', type: 'integer', min: 128, max: 1048576, applies: 'live', default: config.memory.heapThresholdMB || null },
  stagePoolSize: { label: 'Stage runner pool size', description: 'How many integration scripts can run at the same time.', path: 'stages.poolSize', type: 'integer', min: 1, max: 128, applies: 'restart', default: config.stages.poolSize },
  stageMemoryMb: { label: 'Stage runner memory cap (MB)', description: 'The most memory one integration script may use.', path: 'stages.memoryMb', type: 'integer', min: 32, max: 65536, applies: 'restart', default: config.stages.memoryMb },
  clickhouseEnabled: { label: 'ClickHouse enabled', description: 'Reads delivery logs from ClickHouse, a faster copy for searching. MongoDB keeps the originals.', path: 'logs.clickhouse.enabled', type: 'boolean', applies: 'restart', default: Boolean(config.logs.clickhouse.enabled || config.logs.store === 'clickhouse') },
  clickhouseUrl: { label: 'ClickHouse URL', description: 'The address of the ClickHouse server.', path: 'logs.clickhouse.url', type: 'url', applies: 'restart', default: config.logs.clickhouse.url },
  smtpHost: { label: 'SMTP host', path: 'instanceEmail.host', type: 'string', applies: 'live', default: '' },
  smtpPort: { label: 'SMTP port', path: 'instanceEmail.port', type: 'integer', min: 1, max: 65535, applies: 'live', default: 587 },
  smtpUser: { label: 'SMTP user', path: 'instanceEmail.user', type: 'string', applies: 'live', default: '' },
  smtpPassword: { label: 'SMTP password', path: 'instanceEmail.password', type: 'secret', applies: 'live', default: '' },
  realtimeEnabled: { label: 'Realtime updates enabled', description: 'Refreshes open console pages by themselves when something changes.', path: 'realtime.enabled', type: 'boolean', applies: 'live', default: !['false', '0'].includes(String(process.env.REALTIME_SSE || '').toLowerCase()) },
  realtimeMaxConnections: { label: 'Realtime connection cap', description: 'How many open console pages can refresh by themselves at the same time.', path: 'realtime.maxConnections', type: 'integer', min: 1, max: 100000, applies: 'live', default: Number(process.env.REALTIME_MAX_CONNECTIONS) || 1000 },
  realtimeMaxConnectionsPerOrg: { label: 'Realtime connections per organization', description: 'The same limit for each organization.', path: 'realtime.maxConnectionsPerOrg', type: 'integer', min: 1, max: 10000, applies: 'live', default: Number(process.env.REALTIME_MAX_CONNECTIONS_PER_ORG) || 100 },
  mfaOnByDefault: { label: 'Two-step sign-in is on by default', description: 'People who have not chosen are asked to set up an authenticator app when they next sign in with a password. Each person can turn it off for their own account.', path: 'security.mfaOnByDefault', type: 'boolean', applies: 'live', default: process.env.DEMO_MODE !== 'true' && process.env.MFA_ON_BY_DEFAULT !== 'false' },
  mfaRequiredFor: { label: 'Do not allow turning two-step sign-in off', description: 'Who may not turn it off: nobody (off), administrators, or everyone. Scripts that sign in with those passwords stop working; give them API keys first.', path: 'security.mfaRequiredFor', type: 'enum', values: ['off', 'admins', 'everyone'], applies: 'live', default: 'off' },
};

function getPath(object, path) { return path.split('.').reduce((value, key) => value?.[key], object); }
function setPath(object, path, value) {
  const parts = path.split('.');
  const key = parts.pop();
  const parent = parts.reduce((value, part) => (value[part] ||= {}), object);
  parent[key] = value;
}
function validate(key, value) {
  const spec = registry[key];
  if (!spec) throw Object.assign(new Error(`Unknown instance setting: ${key}`), { statusCode: 400 });
  if ((key === 'memoryHeapThresholdMB' || key === 'instanceAlertOrgId') && value === null) return null;
  if (key === 'clickhouseUrl' && value === '') return '';
  if (spec.type === 'boolean' && typeof value !== 'boolean') throw Object.assign(new Error(`${spec.label} must be true or false`), { statusCode: 400 });
  if (spec.type === 'integer' && (!Number.isInteger(Number(value)) || Number(value) < spec.min || Number(value) > spec.max)) throw Object.assign(new Error(`${spec.label} must be a whole number from ${spec.min} to ${spec.max}`), { statusCode: 400 });
  if (spec.type === 'integer') value = Number(value);
  if (spec.type === 'enum' && !spec.values.includes(value)) throw Object.assign(new Error(`${spec.label} has an unsupported value`), { statusCode: 400 });
  if (['string', 'secret'].includes(spec.type) && typeof value !== 'string') throw Object.assign(new Error(`${spec.label} must be text`), { statusCode: 400 });
  if (spec.type === 'url') {
    try { const parsed = new URL(value); if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(); }
    catch { throw Object.assign(new Error(`${spec.label} must be a full address starting with http:// or https://`), { statusCode: 400 }); }
  }
  if (spec.type === 'origins') {
    if (!Array.isArray(value) || value.some((origin) => { try { const url = new URL(origin); return !['http:', 'https:'].includes(url.protocol) || url.origin !== origin; } catch { return true; } })) {
      throw Object.assign(new Error('CORS origins must be full website addresses, like https://portal.example.com, without a path'), { statusCode: 400 });
    }
  }
  if (spec.type === 'hosts') {
    if (!Array.isArray(value) || value.length > 100 || value.some((host) => typeof host !== 'string' || !host.trim() || (!net.isIP(host.trim()) && !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host.trim())))) {
      throw Object.assign(new Error('Internal network allowlist must contain at most 100 valid hostnames or IP addresses'), { statusCode: 400 });
    }
    return [...new Set(value.map((host) => host.trim().toLowerCase()))];
  }
  return value;
}
function decode(key, value) {
  if (registry[key]?.type === 'secret' && typeof value === 'string' && value.startsWith('enc:v1:')) {
    try { return decrypt(value.slice(7)); } catch { return ''; }
  }
  return value;
}
function encode(key, value) {
  return registry[key]?.type === 'secret' && value ? `enc:v1:${encrypt(value)}` : value;
}
function mask(key, value) { return registry[key]?.type === 'secret' ? (value ? MASK : '') : value; }
function historyValue(key, value) { return registry[key]?.type === 'secret' && value ? '[redacted]' : value; }

async function readOverrides(db) {
  const rows = await db.collection('instance_settings').find({ _id: { $in: Object.keys(registry) } }).toArray();
  return new Map(rows.map((row) => [String(row._id), decode(String(row._id), row.value)]));
}
let cached = { at: 0, values: new Map() };
async function getEffectiveValues(db, { force = false } = {}) {
  if (force || Date.now() - cached.at > CACHE_TTL_MS) {
    cached = { at: Date.now(), values: await readOverrides(db) };
    for (const [key, spec] of Object.entries(registry)) {
      const value = cached.values.has(key) ? cached.values.get(key) : spec.default;
      applyRuntime(key, value);
    }
  }
  return Object.fromEntries(Object.entries(registry).map(([key, spec]) => [key, cached.values.has(key) ? cached.values.get(key) : spec.default]));
}
async function initialize(db) {
  const values = await getEffectiveValues(db, { force: true });
  for (const [key, value] of Object.entries(values)) {
    const spec = registry[key];
    if (spec?.applies === 'restart' && spec.type !== 'secret') setPath(config, spec.path, value);
  }
  config.logs.store = values.clickhouseEnabled ? 'clickhouse' : 'mongo';
  require('./realtime').configureInstanceSettings(values);
  return values;
}
function applyRuntime(key, value) {
  const spec = registry[key];
  if (!spec || spec.applies !== 'live' || spec.type === 'secret') return;
  if (spec.path === 'corsAllowedOrigins') {
    config.corsAllowedOrigins = value;
    return;
  }
  setPath(config, spec.path, value);
  if (key === 'memoryHeapThresholdMB') require('./memory-monitor').MemoryMonitor.updateHeapThreshold(value);
  if (key === 'frontendUrl') config.frontendUrl = value;
  if (key.startsWith('realtime')) {
    require('./realtime').configureInstanceSettings({
      realtimeEnabled: config.realtime.enabled,
      realtimeMaxConnections: config.realtime.maxConnections,
      realtimeMaxConnectionsPerOrg: config.realtime.maxConnectionsPerOrg,
    });
  }
  if (key === 'logLevel') {
    try { require('../logger').setLogLevel(value); } catch { /* logger may still be initializing */ }
  }
}
/** A restart setting whose saved value is not the one this process started with. */
function awaitsRestart(key, value) {
  const spec = registry[key];
  return spec.applies === 'restart' && spec.type !== 'secret'
    && JSON.stringify(getPath(config, spec.path) ?? null) !== JSON.stringify(value ?? null);
}
function publicSetting(key, value) {
  const { label, description = '', type, applies, min, max, values, default: defaultValue } = registry[key];
  return {
    key, label, description, type, applies, min, max, values,
    value: mask(key, value),
    defaultValue: mask(key, defaultValue ?? null),
    isSecret: type === 'secret',
    awaitsRestart: awaitsRestart(key, value),
  };
}
function clearCache() { cached = { at: 0, values: new Map() }; }

module.exports = { registry, MASK, validate, encode, decode, mask, historyValue, readOverrides, getEffectiveValues, initialize, applyRuntime, publicSetting, clearCache };
