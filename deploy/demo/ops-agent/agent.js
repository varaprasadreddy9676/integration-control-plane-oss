'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ACTIONS = new Set([
  'status', 'clickhouse.enable', 'clickhouse.disable', 'clickhouse.rebuild',
  'backups.on', 'backups.off', 'backups.run', 'backups.list', 'backups.download',
  'update.check', 'update.apply', 'restart.backend', 'restart.stage-runner',
  'restart.clickhouse', 'restart.mongodb', 'reset-demo-data', 'fix.stage-runner-memory',
]);
const SERVICES = new Set(['backend', 'stage-runner', 'clickhouse', 'mongodb']);
const BODY_LIMIT = 8192;
const ROOT = process.env.ICP_ROOT || '/opt/icp';
const ENV_FILE = path.join(process.env.OPS_AGENT_ENV_DIR || ROOT, '.env');
const COMPOSE_FILE = path.join(ROOT, 'deploy/demo/docker-compose.demo.yml');
let backupTimer = null;
let scheduledActionRunning = false;

function envValue(key, fallback) {
  if (process.env[key] !== undefined) return process.env[key];
  try { return fs.readFileSync(ENV_FILE, 'utf8').match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1] ?? fallback; }
  catch (_error) { return fallback; }
}

function scheduleBackup() {
  if (backupTimer) clearTimeout(backupTimer);
  backupTimer = null;
  if (envValue('DEMO_BACKUPS_ENABLED', 'true') !== 'true') return;
  const next = new Date(); next.setUTCHours(2, 0, 0, 0); if (next <= new Date()) next.setUTCDate(next.getUTCDate() + 1);
  backupTimer = setTimeout(() => {
    scheduledActionRunning = true;
    try { require('node:child_process').execFileSync('bash', [path.join(ROOT, 'deploy/demo/backup.sh'), '--now'], { cwd: ROOT, timeout: 900000, maxBuffer: 1024 * 1024, stdio: 'ignore' }); }
    catch (_error) { /* The operator can inspect the backup script result from the next manual run. */ }
    finally { scheduledActionRunning = false; scheduleBackup(); }
  }, next.getTime() - Date.now());
  if (backupTimer.unref) backupTimer.unref();
}

function createHandler({ secret, executeAction, rateLimit = 20, rateWindowMs = 60000 } = {}) {
  const requests = new Map();
  let running = false;
  return async (req, res) => {
    const isDownload = req.url === '/download';
    if (req.method !== 'POST' || (!isDownload && req.url !== '/action')) return send(res, 404, { error: 'Action endpoint not found.' });
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return send(res, 415, { error: 'Send a JSON request body.' });
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (Buffer.byteLength(body) > BODY_LIMIT) return send(res, 413, { error: 'Request is too large.' });
    }
    let request;
    try { request = JSON.parse(body); } catch (_error) { return send(res, 400, { error: 'Send a valid JSON action request.' }); }
    if (!request || typeof request !== 'object' || Array.isArray(request) || typeof request.action !== 'string' || typeof request.secret !== 'string') {
      return send(res, 400, { error: 'Action and secret are required.' });
    }
    const allowedKeys = isDownload ? ['action', 'name', 'secret'] : ['action', 'confirmation', 'params', 'secret'];
    if (Object.keys(request).some((key) => !allowedKeys.includes(key)) || (request.params !== undefined && (!request.params || typeof request.params !== 'object' || Array.isArray(request.params) || Object.keys(request.params).length))) return send(res, 400, { error: 'The request contains unsupported fields.' });
    const provided = Buffer.from(request.secret);
    const expected = Buffer.from(String(secret || ''));
    if (!expected.length || provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) return send(res, 403, { error: 'The ops agent rejected this request.' });
    if (!ACTIONS.has(request.action)) return send(res, 400, { error: 'This action is not allowed.' });
    if (request.action.startsWith('restart.') && !SERVICES.has(request.action.slice('restart.'.length))) return send(res, 400, { error: 'This service cannot be restarted.' });
    if (!isDownload && request.action === 'backups.download') return send(res, 400, { error: 'Use the streamed backup download route.' });
    const now = Date.now();
    const recent = (requests.get(request.action) || []).filter((at) => now - at < rateWindowMs);
    if (recent.length >= rateLimit) return send(res, 429, { error: 'Too many operations. Wait a minute and try again.' });
    if (running || scheduledActionRunning) return send(res, 409, { error: 'Another operation is already running.' });
    if (isDownload) {
      const name = typeof request.name === 'string' ? request.name : '';
      if (request.action !== 'backups.download' || !/^mongo-\d{8}T\d{6}Z\.archive\.gz$/.test(name)) return send(res, 400, { error: 'Choose a valid backup file.' });
      const file = path.join(ROOT, 'backups', name);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'That backup file is no longer available.' });
      recent.push(now); requests.set(request.action, recent); running = true;
      res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': fs.statSync(file).size, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' });
      const stream = fs.createReadStream(file);
      stream.on('error', () => res.destroy());
      stream.on('close', () => { running = false; });
      return stream.pipe(res);
    }
    if (request.action === 'reset-demo-data' && request.confirmation !== 'RESET') return send(res, 400, { error: 'Type RESET to confirm clearing demo data.' });
    recent.push(now); requests.set(request.action, recent);
    running = true;
    try {
      const result = await executeAction(request.action, request.params || {});
      return send(res, 200, { ok: true, action: request.action, result });
    } catch (error) {
      return send(res, 500, { error: String(error.message || 'The operation failed.').slice(0, 600) });
    } finally { running = false; }
  };
}

function send(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
  res.end(body);
}

function compose(args) {
  const base = ['compose', '-p', process.env.COMPOSE_PROJECT_NAME || 'icp-demo', '--env-file', ENV_FILE, '-f', COMPOSE_FILE];
  return require('node:child_process').execFileSync('docker', [...base, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 900000, maxBuffer: 2 * 1024 * 1024 });
}

function updateEnv(updates) {
  const lines = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/);
  for (const [key, value] of Object.entries(updates)) {
    const index = lines.findIndex((line) => line.startsWith(`${key}=`));
    if (index < 0) lines.push(`${key}=${value}`); else lines[index] = `${key}=${value}`;
    process.env[key] = String(value);
  }
  fs.writeFileSync(ENV_FILE, `${lines.filter(Boolean).join('\n')}\n`, { mode: 0o600 });
}

function backfillAndCutover() {
  compose(['exec', '-T', 'backend', 'node', 'scripts/clickhouse-backfill.js', '--rate', '500']);
  const verified = compose(['exec', '-T', 'backend', 'node', 'scripts/clickhouse-verify.js', '--sample', '50']);
  updateEnv({ LOGS_STORE: 'clickhouse' });
  compose(['up', '-d', '--no-deps', 'backend']);
  return { output: verified.slice(-1500), store: 'clickhouse' };
}

function runAction(action, params = {}) {
  if (action === 'status') {
    const output = compose(['ps', '--format', 'json']).trim();
    let services;
    try { const parsed = JSON.parse(output || '[]'); services = Array.isArray(parsed) ? parsed : [parsed]; }
    catch (_error) { services = output.split('\n').filter(Boolean).map((line) => JSON.parse(line)); }
    return { services, backupsEnabled: envValue('DEMO_BACKUPS_ENABLED', 'true') === 'true', clickhouseEnabled: envValue('DEMO_CLICKHOUSE_ENABLED', 'false') === 'true' };
  }
  if (action.startsWith('restart.')) return { output: compose(['restart', action.slice(8)]).trim() || 'Service restarted.' };
  if (action === 'clickhouse.enable') {
    updateEnv({ DEMO_CLICKHOUSE_ENABLED: 'true', COMPOSE_PROFILES: 'ops-true,clickhouse', LOGS_STORE: 'mongo' });
    compose(['--profile', 'clickhouse', 'up', '-d', 'clickhouse']);
    compose(['--profile', 'clickhouse', 'up', '-d', '--no-deps', 'backend']);
    return backfillAndCutover();
  }
  if (action === 'clickhouse.disable') {
    updateEnv({ DEMO_CLICKHOUSE_ENABLED: 'false', COMPOSE_PROFILES: 'ops-true', LOGS_STORE: 'mongo' });
    compose(['up', '-d', '--no-deps', 'backend']);
    compose(['--profile', 'clickhouse', 'stop', 'clickhouse']);
    return { output: 'Log reads now use MongoDB and ClickHouse is stopped.' };
  }
  if (action === 'clickhouse.rebuild') return backfillAndCutover();
  if (action === 'backups.on') { updateEnv({ DEMO_BACKUPS_ENABLED: 'true' }); scheduleBackup(); return { output: 'Nightly backups enabled.' }; }
  if (action === 'backups.off') { updateEnv({ DEMO_BACKUPS_ENABLED: 'false' }); scheduleBackup(); return { output: 'Nightly backups disabled.' }; }
  if (action === 'backups.run') return { output: require('node:child_process').execFileSync('bash', [path.join(ROOT, 'deploy/demo/backup.sh'), '--now'], { cwd: ROOT, encoding: 'utf8', timeout: 900000, maxBuffer: 1024 * 1024 }) };
  if (action === 'backups.list') {
    const dir = path.join(ROOT, 'backups');
    return { backups: fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => /^mongo-\d{8}T\d{6}Z\.archive\.gz$/.test(name)).map((name) => { const file = path.join(dir, name); const stat = fs.statSync(file); return { name, sizeBytes: stat.size, modifiedAt: stat.mtime.toISOString() }; }).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 30) : [] };
  }
  if (action === 'backups.download') {
    const name = typeof params.name === 'string' ? params.name : '';
    if (!/^mongo-\d{8}T\d{6}Z\.archive\.gz$/.test(name)) throw new Error('Choose a valid backup file.');
    return { name, contentBase64: fs.readFileSync(path.join(ROOT, 'backups', name)).toString('base64') };
  }
  if (action === 'update.check') {
    const ref = fs.readFileSync(ENV_FILE, 'utf8').match(/^DEMO_GIT_REF=(.*)$/m)?.[1] || 'main';
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,120}$/.test(ref)) throw new Error('The configured update channel is not a safe Git ref.');
    const child = require('node:child_process');
    child.execFileSync('git', ['fetch', '--depth', '1', 'origin', ref], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    const latest = child.execFileSync('git', ['rev-parse', 'FETCH_HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const installed = require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const changed = latest && latest !== installed ? require('node:child_process').execFileSync('git', ['log', '--oneline', '--no-decorate', `${installed}..${latest}`], { cwd: ROOT, encoding: 'utf8', timeout: 30000 }).slice(0, 10000) : '';
    return { installed, latest, updateAvailable: Boolean(latest && latest !== installed), changes: changed };
  }
  if (action === 'update.apply') return { output: require('node:child_process').execFileSync('bash', [path.join(ROOT, 'deploy/demo/update.sh')], { cwd: ROOT, encoding: 'utf8', timeout: 1800000, maxBuffer: 2 * 1024 * 1024 }) };
  if (action === 'reset-demo-data') return { output: require('node:child_process').execFileSync('bash', [path.join(ROOT, 'deploy/demo/reset-demo.sh'), '--yes'], { cwd: ROOT, encoding: 'utf8', timeout: 900000, maxBuffer: 1024 * 1024 }) };
  if (action === 'fix.stage-runner-memory') {
    updateEnv({ DEMO_STAGE_MEMORY_MB: '256', DEMO_STAGE_RUNNER_MEMORY_LIMIT: '1536m' });
    compose(['up', '-d', '--no-deps', 'stage-runner', 'backend']);
    return { output: 'Stage runner limit raised to 1.5 GiB, stage memory cap raised to 256 MiB, and services restarted.' };
  }
  throw new Error('This action is not allowed.');
}

if (require.main === module) {
  const secret = process.env.OPS_AGENT_SECRET;
  scheduleBackup();
  const server = http.createServer(createHandler({ secret, executeAction: runAction }));
  server.listen(8787, '0.0.0.0');
}

module.exports = { ACTIONS, BODY_LIMIT, createHandler, runAction };
