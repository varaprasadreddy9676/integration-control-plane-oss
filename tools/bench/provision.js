#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { composeArgs, validateComposePrefix } = require('./run');
const { validateSafety } = require('./safety');

const ROOT = path.resolve(__dirname, '../..');
const STATE_DIR = path.join(__dirname, '.state');
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const CREDENTIALS_FILE = path.join(STATE_DIR, 'credentials.json');
const TYPES = { ok: 'BENCHMARK_OK', flaky: 'BENCHMARK_FLAKY', slow: 'BENCHMARK_SLOW' };

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
}
function randomPassword() { return `${crypto.randomBytes(32).toString('base64url')}!9a`; }
function writePrivate(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(file), 0o700);
  fs.writeFileSync(file, content, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}
async function request(baseUrl, token, route, options = {}) {
  const response = await fetch(new URL(route, baseUrl), {
    ...options,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let data; try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text }; }
  if (!response.ok) throw new Error(`Provision API ${options.method || 'GET'} ${route} returned ${response.status}: ${data.error || data.message || 'request failed'}`);
  return data;
}
function parseLogin(data) { return data.token || data.accessToken || data.data?.token || data.data?.accessToken; }

async function provision() {
  const baseUrl = process.env.BENCH_BACKEND_URL || 'http://localhost:4788';
  validateSafety(baseUrl, process.env.BENCH_PROJECT || 'icp-qa');
  const envFile = process.env.BENCH_ENV_FILE;
  if (!process.env.BENCH_COMPOSE && !envFile) throw new Error('Set BENCH_ENV_FILE or BENCH_COMPOSE with a dedicated env file.');
  const compose = composeArgs(envFile);
  validateComposePrefix(compose);
  const bootstrapToken = process.env.BENCH_ADMIN_TOKEN;
  if (!bootstrapToken) throw new Error('Set BENCH_ADMIN_TOKEN in the process environment; it is never read from .env.');

  let prior = {};
  if (fs.existsSync(STATE_FILE)) prior = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  let credentials = {};
  if (fs.existsSync(CREDENTIALS_FILE)) credentials = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf8'));
  const name = process.env.BENCH_ORG_NAME || 'icp-qa benchmark';
  const code = process.env.BENCH_ORG_CODE || 'ICP-QA-BENCH';
  let orgId = prior.orgId;
  if (!orgId) {
    const existing = await request(baseUrl, bootstrapToken, '/api/v1/admin/orgs/summary');
    const match = (existing.orgs || []).find((org) => org.code === code);
    if (match) orgId = match.orgId;
    else {
      const result = await request(baseUrl, bootstrapToken, '/api/v1/admin/orgs', { method: 'POST', body: { name, code, tags: ['benchmark', 'icp-qa'] } });
      orgId = result.org.orgId;
    }
  }
  if (!orgId) throw new Error('Organization API did not return orgId.');
  await request(baseUrl, bootstrapToken, `/api/v1/admin/orgs/${encodeURIComponent(orgId)}`, {
    method: 'PUT',
    body: { internalNetworkAllowlist: ['icp-qa-bench-target', 'bench-mock-target'] },
  });

  const email = credentials.email || `bench-${orgId}@example.invalid`;
  const password = credentials.password || randomPassword();
  const login = async () => {
    try { return parseLogin(await request(baseUrl, null, '/api/v1/auth/login', { method: 'POST', body: { email, password } })); } catch { return null; }
  };
  let userToken = await login() || credentials.token;
  if (!userToken) {
    try {
      run('docker', [...(compose[0] === 'docker' ? compose.slice(1) : ['compose', ...compose.slice(1)]), 'exec', '-T', 'backend', 'node', 'scripts/create-user.js', '--email', email, '--password', password, '--role', 'ORG_ADMIN', '--orgId', String(orgId)]);
    } catch {
      const users = await request(baseUrl, bootstrapToken, `/api/v1/admin/users?search=${encodeURIComponent(email)}&limit=100`);
      const existingUser = (users.users || []).find((user) => user.email === email && Number(user.orgId) === Number(orgId));
      if (!existingUser) throw new Error('Could not create the benchmark org admin or locate an existing benchmark user.');
      await request(baseUrl, bootstrapToken, `/api/v1/admin/users/${encodeURIComponent(existingUser.id)}/reset-password`, { method: 'POST', body: { password } });
    }
    userToken = await login();
  }
  if (!userToken) throw new Error('Could not authenticate the provisioned org admin; inspect the backend response without printing credentials.');
  const key = credentials.apiKey || (await request(baseUrl, userToken, '/api/v1/api-keys', { method: 'POST', body: { name: 'icp-qa benchmark runner', scope: 'integrations' } })).key;
  if (!key) throw new Error('API key endpoint did not return a key.');

  const headers = { 'x-org-id': String(orgId) };
  const source = await request(baseUrl, userToken, `/api/v1/event-sources/${orgId}`, { method: 'PUT', headers, body: { type: 'http_push', config: {}, isActive: true } });
  const current = await request(baseUrl, userToken, '/api/v1/outbound-integrations', { headers });
  const integrations = {};
  for (const [nameSuffix, targetPath] of [['ok', '/ok'], ['flaky', '/flaky'], ['slow', '/slow']]) {
    const label = `icp-qa bench ${nameSuffix}`;
    let integration = (Array.isArray(current) ? current : []).find((item) => item.name === label);
    if (!integration) integration = await request(baseUrl, userToken, '/api/v1/outbound-integrations', {
      method: 'POST', headers: { ...headers, 'Idempotency-Key': `icp-qa-bench-v1-${nameSuffix}` },
      body: { name: label, eventType: TYPES[nameSuffix], targetUrl: `http://icp-qa-bench-target:8099${targetPath}`, httpMethod: 'POST', scope: 'INCLUDE_CHILDREN', outgoingAuthType: 'NONE', timeoutMs: 5000, retryCount: 3 },
    });
    integrations[nameSuffix] = integration.id || integration._id;
  }
  const state = { version: 1, orgId: Number(orgId), integrationIds: integrations, typeNames: TYPES, eventSourceType: source.type || 'http_push', provisionedAt: new Date().toISOString() };
  writePrivate(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
  writePrivate(CREDENTIALS_FILE, `${JSON.stringify({ email, password, token: userToken, apiKey: key }, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ stateFile: path.relative(ROOT, STATE_FILE), credentialsFile: path.relative(ROOT, CREDENTIALS_FILE), orgId: state.orgId, integrationIds: integrations, typeNames: TYPES })}\n`);
}

if (require.main === module) provision().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
module.exports = { provision, writePrivate, STATE_FILE, CREDENTIALS_FILE };
