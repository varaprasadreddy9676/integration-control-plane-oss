#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { spawnSync } = require('node:child_process');
const { loadSpecs } = require('./lib/specs');
const { assertLocalUrl, assertProject, assertContainerName, assertChaosContainer } = require('./lib/safety');
const { buildReport, buildDefects } = require('./lib/report');
const { canonicalHash, equalJson, assertTrace } = require('./lib/assertions');

const ROOT = path.resolve(__dirname, '../..');
const TARGET_NAME = 'icp-qa-scn-target';
const PROJECT = 'icp-qa';
const NETWORK = 'icp-qa_integration-gateway-network';
const TARGET_PORT = 8787;
const TIMEOUT_MS = 45_000;
const WATCHDOG_MS = 120 * 60_000;
const DEFERRED_STAGE_TIMEOUT_MS = 60_000;
const INLINE_STAGE_TRACE_TIMEOUT_MS = 10_000;
const REMINDER_DUE_BUFFER_MS = 60_000;

function reminderAppointmentTime(specId, offsetHours, now = Date.now()) {
  if (specId === 'timezone-dst-midnight') return '2027-03-14T03:05:00-07:00';
  if (specId === 'reminder-past-appointment') return new Date(now - 60 * 60 * 1000).toISOString();
  if (specId === 'reminder-far-future') return new Date(now + 365 * 24 * 60 * 60 * 1000).toISOString();
  const buffer = [
    'booking-cancel-reschedule', 'appointment-id-reuse', 'reschedule-same-id',
    'reminder-t-minus-24h', 'reminder-t-minus-3h',
  ].includes(specId) ? REMINDER_DUE_BUFFER_MS : 5000;
  return new Date(now + offsetHours * 60 * 60 * 1000 + buffer).toISOString();
}

function args(argv) {
  const out = { concurrency: 2, chaos: false, dryRun: false, ui: false, repeat: 1 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--family') out.family = argv[++i];
    else if (argv[i] === '--only') out.only = String(argv[++i] || '').split(',').map((id) => id.trim()).filter(Boolean);
    else if (argv[i] === '--concurrency') out.concurrency = Number(argv[++i]);
    else if (argv[i] === '--chaos') out.chaos = true;
    else if (argv[i] === '--dry-run') out.dryRun = true;
    else if (argv[i] === '--ui') out.ui = true;
    else if (argv[i] === '--repeat') out.repeat = Number(argv[++i]);
    else if (argv[i] === '--run-number') out.runNumber = Number(argv[++i]);
    else throw new Error(`Unknown option: ${argv[i]}`);
  }
  if (!Number.isInteger(out.concurrency) || out.concurrency < 1 || out.concurrency > 20) throw new Error('--concurrency must be from 1 to 20');
  if (!Number.isInteger(out.repeat) || out.repeat < 1 || out.repeat > 20) throw new Error('--repeat must be from 1 to 20');
  return out;
}

function readEnvFile(file) {
  if (!file) throw new Error('BENCH_ENV_FILE must point to the secure benchmark env file');
  const resolved = fs.realpathSync(path.resolve(file));
  if (path.basename(resolved) === '.env' && resolved.startsWith(`${ROOT}${path.sep}`)) throw new Error('Refusing to read a repository .env file');
  const values = {};
  for (const line of fs.readFileSync(resolved, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    values[match[1]] = value;
  }
  return values;
}

async function api(base, token, method, endpoint, body, extraHeaders = {}) {
  const url = new URL(endpoint.replace(/^\//, ''), `${base.replace(/\/$/, '')}/`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...extraHeaders }, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal });
    const text = await response.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text.slice(0, 250); }
    if (!response.ok) {
      const message = data && (data.error || data.message) || `HTTP ${response.status}`;
      throw Object.assign(new Error(redactText(`${method} ${url.pathname}: ${message}`, [token])), { status: response.status, data });
    }
    return data;
  } finally { clearTimeout(timer); }
}

async function rawRequest(base, method, endpoint, token, body, headers = {}) {
  const url = new URL(endpoint.replace(/^\//, ''), `${base.replace(/\/$/, '')}/`);
  const started = Date.now();
  const response = await fetch(url, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text.slice(0, 500); }
  return { status: response.status, data, elapsedMs: Date.now() - started };
}

function docker(command, parameters, options = {}) {
  const result = spawnSync('docker', [command, ...parameters], { encoding: 'utf8', timeout: 30_000, ...options });
  if (result.error) throw new Error(`docker ${command} failed: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`docker ${command} failed (${result.status}): ${(result.stderr || '').slice(0, 500)}`);
  return (result.stdout || '').trim();
}

function startTarget() {
  assertProject(PROJECT); assertContainerName(TARGET_NAME);
  const networkProject = docker('network', ['inspect', '-f', '{{ index .Labels "com.docker.compose.project" }}', NETWORK]);
  if (networkProject !== PROJECT) throw new Error('Refusing to attach target: the named Docker network is not owned by icp-qa');
  const existing = spawnSync('docker', ['inspect', TARGET_NAME], { stdio: 'ignore' });
  if (existing.status === 0) throw new Error(`${TARGET_NAME} already exists; refusing to touch a container we did not create`);
  const image = process.env.BENCH_TARGET_IMAGE || 'node:20-alpine';
  docker('run', ['-d', '--name', TARGET_NAME, '--label', 'com.docker.compose.project=icp-qa', '--network', NETWORK, '-p', '127.0.0.1::8787', '-v', `${__dirname}:/app:ro`, '-e', `PORT=${TARGET_PORT}`, image, 'node', '/app/target.js']);
  try {
    const mapping = docker('port', [TARGET_NAME, `${TARGET_PORT}/tcp`]);
    const match = mapping.match(/127\.0\.0\.1:(\d+)/);
    if (!match) throw new Error('Scenario target did not publish a localhost-only port');
    return { localUrl: `http://127.0.0.1:${match[1]}`, targetUrl: `http://${TARGET_NAME}:${TARGET_PORT}` };
  } catch (error) {
    stopTarget();
    throw error;
  }
}

function stopTarget() {
  assertContainerName(TARGET_NAME);
  const exists = spawnSync('docker', ['inspect', TARGET_NAME], { stdio: 'ignore' });
  if (exists.status === 0) {
    const state = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', TARGET_NAME], { encoding: 'utf8' });
    if (state.stdout.trim() === 'true') docker('stop', [TARGET_NAME]);
    docker('rm', [TARGET_NAME]);
  }
}

async function waitForTargetReady(localUrl, attempts = 40) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(`${localUrl}/__log`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) { lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Scenario target never became ready: ${lastError && lastError.message}`);
}

async function configureTarget(localUrl, pathname, target) {
  const response = await fetch(`${localUrl}/__configure`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: { [pathname]: target } }), signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`target configuration failed with HTTP ${response.status}`);
}

async function clickhouseIntegrationRows(config, orgId, integrationId) {
  const safeId = String(integrationId).replace(/[^a-fA-F0-9-]/g, '');
  if (!safeId || !Number.isFinite(Number(orgId))) return null;
  const database = config.database || 'integration_gateway';
  const table = config.table || 'delivery_logs';
  if (!/^[A-Za-z0-9_]+$/.test(database) || !/^[A-Za-z0-9_]+$/.test(table)) throw new Error('Unsafe ClickHouse database or table identifier');
  const sql = `SELECT id, any(status) AS status, count() AS row_count FROM ${database}.${table} FINAL WHERE integration_id='${safeId}' AND org_id=${Number(orgId)} GROUP BY id`;
  const url = new URL(config.url);
  url.searchParams.set('database', database);
  if (config.user) url.searchParams.set('user', config.user);
  if (config.password) url.searchParams.set('password', config.password);
  url.searchParams.set('default_format', 'JSONEachRow');
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: sql, signal: AbortSignal.timeout(8000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`ClickHouse read failed with HTTP ${response.status}`);
  return text.trim() ? text.trim().split('\n').map((line) => JSON.parse(line)).map((row) => ({ id: String(row.id), status: row.status, count: Number(row.row_count) })) : [];
}

function stopClickHouse() {
  const name = 'icp-qa-clickhouse-1'; assertChaosContainer(name); assertProject(PROJECT);
  const project = docker('inspect', ['-f', '{{ index .Config.Labels "com.docker.compose.project" }}', name]);
  if (project !== PROJECT) throw new Error('Refusing chaos: ClickHouse container is not in project icp-qa');
  const state = docker('inspect', ['-f', '{{.State.Running}}', name]);
  if (state !== 'true') throw new Error('Refusing chaos: ClickHouse was not running before the scenario');
  docker('stop', [name]);
  return name;
}

function restoreClickHouse(name) {
  assertChaosContainer(name);
  if (docker('inspect', ['-f', '{{.State.Running}}', name]) !== 'true') docker('start', [name]);
}

function mongoIntegrationRows(orgId, integrationId) {
  if (!/^[a-fA-F0-9]{24}$/.test(String(integrationId)) || !Number.isFinite(Number(orgId))) return null;
  const name = 'icp-qa-mongodb-1';
  if (docker('inspect', ['-f', '{{ index .Config.Labels "com.docker.compose.project" }}', name]) !== PROJECT) throw new Error('Refusing MongoDB read: container is not in project icp-qa');
  const script = `const a=ObjectId('${integrationId}'); const d=db.execution_logs.find({orgId:${Number(orgId)},$or:[{integrationConfigId:a},{integrationConfigId:'${integrationId}'}]},{_id:1,status:1}).toArray(); print(JSON.stringify(d.map(x=>({id:x._id.toString(),status:x.status}))))`;
  const out = docker('exec', [name, 'mongosh', 'integration_gateway', '--quiet', '--eval', script]);
  try { return JSON.parse(out.split('\n').at(-1)); } catch { return null; }
}

function mongoLogStorageEvidence(orgId, integrationId) {
  if (!/^[a-fA-F0-9]{24}$/.test(String(integrationId)) || !Number.isFinite(Number(orgId))) return [];
  const name = 'icp-qa-mongodb-1';
  if (docker('inspect', ['-f', '{{ index .Config.Labels "com.docker.compose.project" }}', name]) !== PROJECT) throw new Error('Refusing MongoDB read: container is not in project icp-qa');
  const script = `const a=ObjectId('${integrationId}');const d=db.execution_logs.find({orgId:${Number(orgId)},$or:[{integrationConfigId:a},{integrationConfigId:'${integrationId}'}]}).toArray();const ks=['originalPayload','requestPayload','transformedPayload','request','responseBody','metadata'];print(JSON.stringify(d.map(x=>({id:x._id.toString(),bsonBytes:bsonsize(x),fields:Object.fromEntries(ks.filter(k=>x[k]!==undefined).map(k=>{const s=JSON.stringify(x[k]);return [k,{bytes:Buffer.byteLength(s),truncationMarker:/truncated|_truncated/i.test(s),explicitTruncated:x[k]?.truncated===true}]}))}))))`;
  const out = docker('exec', [name, 'mongosh', 'integration_gateway', '--quiet', '--eval', script]);
  try { return JSON.parse(out.split('\n').at(-1)); } catch { return []; }
}

function mongoIntegrationContainsSecret(orgId, integrationId, secrets) {
  if (!secrets.length || !/^[a-fA-F0-9]{24}$/.test(String(integrationId))) return false;
  const safeSecrets = JSON.stringify(secrets);
  const script = `const a=ObjectId('${integrationId}');const s=${safeSecrets};const d=db.execution_logs.find({orgId:${Number(orgId)},$or:[{integrationConfigId:a},{integrationConfigId:'${integrationId}'}]}).toArray();const t=JSON.stringify(d);print(s.some(x=>t.includes(x))?'LEAK':'CLEAN')`;
  const name = 'icp-qa-mongodb-1';
  if (docker('inspect', ['-f', '{{ index .Config.Labels "com.docker.compose.project" }}', name]) !== PROJECT) throw new Error('Refusing MongoDB read: container is not in project icp-qa');
  return docker('exec', [name, 'mongosh', 'integration_gateway', '--quiet', '--eval', script]).split('\n').at(-1).trim() === 'LEAK';
}

/**
 * The ClickHouse secret scan, retried once: a busy or briefly stopped ClickHouse (the chaos scenarios stop it)
 * must not be reported as a leak. A check that still cannot run fails the scenario as 'unchecked', not 'leak'.
 */
async function clickhouseSecretCheck(config, orgId, integrationId, secrets) {
  try { return await clickhouseIntegrationContainsSecret(config, orgId, integrationId, secrets); }
  catch (_first) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try { return await clickhouseIntegrationContainsSecret(config, orgId, integrationId, secrets); }
    catch (error) { return { unchecked: true, error: error.message }; }
  }
}

async function clickhouseIntegrationContainsSecret(config, orgId, integrationId, secrets) {
  if (!secrets.length || !/^[a-fA-F0-9-]+$/.test(String(integrationId))) return false;
  const database = config.database || 'integration_gateway';
  const table = config.table || 'delivery_logs';
  if (!/^[A-Za-z0-9_]+$/.test(database) || !/^[A-Za-z0-9_]+$/.test(table)) throw new Error('Unsafe ClickHouse database or table identifier');
  const sql = `SELECT * FROM ${database}.${table} FINAL WHERE integration_id='${integrationId}' AND org_id=${Number(orgId)} FORMAT JSONEachRow`;
  const url = new URL(config.url);
  url.searchParams.set('database', database);
  url.searchParams.set('default_format', 'JSONEachRow');
  const headers = { 'content-type': 'text/plain' };
  if (config.user) headers['X-ClickHouse-User'] = config.user;
  if (config.password) headers['X-ClickHouse-Key'] = config.password;
  const response = await fetch(url, { method: 'POST', headers, body: sql, signal: AbortSignal.timeout(10_000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`ClickHouse secret scan failed with HTTP ${response.status}`);
  return secrets.some((secret) => text.includes(secret));
}

async function waitForIntegrationParity(ctx, orgId, integrationId, expectedCount, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let mongo = null; let clickhouse = null; let parityOk = false;
  do {
    mongo = mongoIntegrationRows(orgId, integrationId);
    clickhouse = await clickhouseIntegrationRows(ctx.clickhouse, orgId, integrationId).catch(() => null);
    const byId = new Map((clickhouse || []).map((row) => [row.id, row]));
    parityOk = mongo?.length === expectedCount && clickhouse?.length === expectedCount && mongo.every((row) => byId.get(row.id)?.count === 1 && byId.get(row.id)?.status === row.status);
    if (parityOk || Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  } while (Date.now() < deadline);
  return { mongo, clickhouse, parityOk };
}

function familyNumber(family) { return String(family).slice(0, 2); }

function matchesPath(url, prefix) {
  const pathname = new URL(url, 'http://target').pathname;
  const clean = prefix.endsWith('/') && prefix.length > 1 ? prefix.slice(0, -1) : prefix;
  return pathname === clean || pathname.startsWith(`${clean}/`);
}

function redactText(value, secrets = []) {
  let text = String(value || '');
  for (const secret of secrets) if (typeof secret === 'string' && secret.length > 3) text = text.split(secret).join('[REDACTED]');
  return text;
}

function safeReproBody(value, secrets = []) {
  const redact = (item) => {
    if (typeof item === 'string') return redactText(item, secrets);
    if (Array.isArray(item)) return item.map(redact);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, redact(child)]));
    return item;
  };
  const safe = redact(value);
  const serialized = JSON.stringify(safe);
  if (Buffer.byteLength(serialized) > 16_384) return { bytes: Buffer.byteLength(serialized), sha256: crypto.createHash('sha256').update(serialized).digest('hex'), preview: serialized.slice(0, 200) };
  return safe;
}

function collectSecretValues(value, names = /password|secret|token|api.?key|authorization/i, found = new Set()) {
  if (!value || typeof value !== 'object') return [...found];
  for (const [key, child] of Object.entries(value)) {
    if (names.test(key) && typeof child === 'string' && child.length > 3) found.add(child);
    else collectSecretValues(child, names, found);
  }
  return [...found];
}

function materializePayload(payload) {
  const repeated = payload && typeof payload === 'object' && String(payload.__scenarioPayload || '').match(/^repeat-x-(\d+)mb$/);
  if (repeated) return { payload: 'x'.repeat(Number(repeated[1]) * 1024 * 1024) };
  if (payload && typeof payload === 'object' && payload.__scenarioPayload === 'array-10k') return { items: Array.from({ length: 10_000 }, (_, index) => index) };
  return payload;
}

async function executeInbound(spec, ctx, started) {
  const pathname = `/${spec.id}`;
  await configureTarget(ctx.target.localUrl, pathname, spec.config.target || { behavior: 'echo' });
  const type = `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`;
  const authType = spec.config.integration?.inboundAuthType || (spec.id === 'inbound-api-key' ? 'API_KEY' : spec.id === 'inbound-basic' ? 'BASIC' : spec.id === 'inbound-hmac' ? 'HMAC' : 'NONE');
  const secret = 'scenario-inbound-secret';
  const authConfig = authType === 'API_KEY' ? { headerName: 'X-API-Key', apiKey: secret }
    : authType === 'BASIC' ? { username: 'scenario-user', password: secret }
      : authType === 'HMAC' ? { secret, toleranceSeconds: 300 }
        : {};
  const created = await api(ctx.apiBase, ctx.orgToken, 'POST', `/inbound-integrations?orgId=${ctx.orgId}`, {
    name: `scenario ${spec.id}`, type, targetUrl: `${ctx.target.targetUrl}${pathname}`, httpMethod: 'POST',
    inboundAuthType: authType, inboundAuthConfig: authConfig, outgoingAuthType: 'NONE', timeout: 5000, retryCount: 0,
    contentType: 'application/json', isActive: true,
  });
  const integrationId = created.id || created._id;
  if (!integrationId) throw new Error('Inbound create response omitted integration id');
  ctx.integrations.push({ id: integrationId, direction: 'INBOUND' });

  const payload = spec.steps[0].rawBody === '' ? {} : Object.prototype.hasOwnProperty.call(spec.steps[0], 'payload') ? spec.steps[0].payload : { probe: spec.id };
  const raw = spec.steps[0].rawBody !== undefined ? String(spec.steps[0].rawBody) : JSON.stringify(payload);
  const headers = { 'content-type': 'application/json' };
  if (authType === 'API_KEY') headers['X-API-Key'] = secret;
  if (authType === 'BASIC') headers.authorization = `Basic ${Buffer.from(`scenario-user:${secret}`).toString('base64')}`;
  if (authType === 'HMAC') {
    const messageId = crypto.randomUUID(); const timestamp = Math.floor(Date.now() / 1000);
    const signed = `${messageId}.${timestamp}.${raw}`;
    headers['x-integration-id'] = messageId;
    headers['x-integration-timestamp'] = String(timestamp);
    headers['x-integration-signature'] = `v1,${crypto.createHmac('sha256', Buffer.from(secret, 'base64')).update(signed).digest('base64')}`;
  }
  const apiRoot = ctx.apiBase.replace(/\/api\/v\d+\/?$/, '');
  const publicEndpoint = `/api/v1/public/integrations/${encodeURIComponent(type)}?orgId=${ctx.orgId}`;
  if (spec.id === 'inbound-bad-signature') headers['x-integration-signature'] = 'v1,invalid-signature';
  if (spec.id === 'inbound-huge-headers') headers['x-scenario-padding'] = 'h'.repeat(32 * 1024);
  const expectedPublicStatus = Number(spec.expect.publicStatus || (spec.id === 'inbound-bad-signature' ? 401 : ['inbound-wrong-org', 'inbound-cross-org'].includes(spec.id) ? 404 : spec.id === 'inbound-missing-org' ? 400 : spec.id === 'inbound-huge-headers' ? 431 : 200));
  const send = (token = null, endpoint = publicEndpoint, sendHeaders = headers) => rawRequest(apiRoot, 'POST', endpoint, token, raw, sendHeaders);
  const firstEndpoint = spec.id === 'inbound-missing-org' ? `/api/v1/public/integrations/${encodeURIComponent(type)}`
    : ['inbound-wrong-org', 'inbound-cross-org'].includes(spec.id) ? `/api/v1/public/integrations/${encodeURIComponent(type)}?orgId=${ctx.secondOrgId}`
      : publicEndpoint;
  let response;
  let duplicateStatus = null;
  let concurrencyStatuses = [];
  let duplicateData = null;
  if (spec.id === 'inbound-concurrency-1000') {
    const repeats = await Promise.all(Array.from({ length: 1000 }, () => send(null, firstEndpoint)));
    concurrencyStatuses = repeats.map((item) => item.status);
    response = repeats.find((item) => item.status >= 200 && item.status < 300) || repeats[0];
  } else {
    response = await send(null, firstEndpoint);
    if (spec.id === 'inbound-replay') {
      const duplicate = await send();
      duplicateStatus = duplicate.status;
      duplicateData = duplicate.data;
    }
  }
  const expectedLogCount = spec.id === 'inbound-concurrency-1000' ? 1000
    : spec.id === 'inbound-replay' ? 2
      : spec.id === 'inbound-bad-signature' ? 1
        : expectedPublicStatus === 200 ? 1 : 0;
  const deadline = Date.now() + TIMEOUT_MS;
  let received = false; let logs = [];
  while (Date.now() < deadline) {
    const targetLogs = await fetch(`${ctx.target.localUrl}/__log`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
    const observedTargets = targetLogs.filter((row) => matchesPath(row.url, pathname)).length;
    received = observedTargets === (spec.id === 'inbound-concurrency-1000' ? 1 : spec.id === 'inbound-replay' ? 1 : expectedPublicStatus === 200 ? 1 : 0);
    const listing = await api(ctx.apiBase, ctx.orgToken, 'GET', `/execution-logs?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=1200`).catch(() => ({ data: [] }));
    logs = (listing.data || listing.logs || []).filter((row) => {
      const rowIntegrationId = row.integrationConfigId || row.integrationId || row.webhookConfigId;
      return rowIntegrationId === undefined || String(rowIntegrationId) === String(integrationId);
    });
    if ((observedTargets > 0 && logs.length >= expectedLogCount) || expectedPublicStatus !== 200 && expectedLogCount === 0 && Date.now() > started + 2000) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const negativeExpected = expectedPublicStatus !== 200;
  let parity = null;
  const parityDeadline = Date.now() + (expectedLogCount ? 30_000 : 0);
  if (expectedLogCount === 0) {
    parity = { mongo: mongoIntegrationRows(ctx.orgId, integrationId), clickhouse: await clickhouseIntegrationRows(ctx.clickhouse, ctx.orgId, integrationId).catch(() => null) };
  }
  while (expectedLogCount > 0 && Date.now() < parityDeadline) {
    parity = { mongo: mongoIntegrationRows(ctx.orgId, integrationId), clickhouse: await clickhouseIntegrationRows(ctx.clickhouse, ctx.orgId, integrationId).catch(() => null) };
    const chMap = new Map((parity.clickhouse || []).map((row) => [row.id, row]));
    if (parity.mongo?.length === logs.length && parity.clickhouse?.length === logs.length && parity.mongo.every((row) => chMap.get(row.id)?.count === 1 && chMap.get(row.id)?.status === row.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const chById = new Map((parity?.clickhouse || []).map((row) => [row.id, row]));
  const parityOk = expectedLogCount === 0 && logs.length === 0
    ? Boolean(parity?.mongo?.length === 0 && parity?.clickhouse?.length === 0)
    : Boolean(logs.length === expectedLogCount && parity?.mongo?.length === logs.length && parity.clickhouse?.length === parity.mongo.length && parity.mongo.every((row) => chById.get(row.id)?.count === 1 && chById.get(row.id)?.status === row.status));
  const inboundLog = logs.find((row) => String(row.status).toUpperCase() === 'SUCCESS') || logs[0];
  const inboundLogId = inboundLog?._id || inboundLog?.id || inboundLog?.traceId;
  const inboundTrace = inboundLogId ? await api(ctx.apiBase, ctx.orgToken, 'GET', `/logs/${encodeURIComponent(inboundLogId)}/trace?orgId=${ctx.orgId}`).catch(() => null) : null;
  const inboundTraceCheck = inboundTrace
    ? assertTrace(inboundTrace, { fields: { 'delivery.integrationId': String(integrationId), 'delivery.direction': 'INBOUND' } })
    : expectedLogCount === 0 && logs.length === 0 ? { ok: true, errors: [] } : { ok: false, errors: ['inbound delivery trace unavailable'] };
  const targetRequests = (await fetch(`${ctx.target.localUrl}/__log`).then((r) => r.json())).filter((row) => matchesPath(row.url, pathname)).length;
  const concurrencyOk = spec.id !== 'inbound-concurrency-1000' || (concurrencyStatuses.length === 1000 && concurrencyStatuses.every((status) => status >= 200 && status < 300) && targetRequests === 1);
  const replayOk = spec.id !== 'inbound-replay' || (duplicateStatus === 200 && duplicateData?.deduplicated === true && logs.length === 2 && targetRequests === 1);
  const responseOk = response.status === expectedPublicStatus && (negativeExpected ? targetRequests === 0 : targetRequests === 1);
  const inboundTargetRows = (await fetch(`${ctx.target.localUrl}/__log`).then((r) => r.json())).filter((row) => matchesPath(row.url, pathname));
  const payloadOk = negativeExpected || inboundTargetRows.some((row) => {
    try { return equalJson(JSON.parse(row.body), materializePayload(payload)); } catch { return false; }
  });
  const inboundSecrets = [secret, Buffer.from(`scenario-user:${secret}`).toString('base64')];
  const traceSecretOk = !inboundTrace || assertTrace(inboundTrace, { mustNotContain: inboundSecrets }).ok;
  const leakedMongo = mongoIntegrationContainsSecret(ctx.orgId, integrationId, inboundSecrets);
  const leakedClickHouse = await clickhouseSecretCheck(ctx.clickhouse, ctx.orgId, integrationId, inboundSecrets);
  const secretStorageOk = !leakedMongo && !leakedClickHouse;
  return { id: spec.id, family: spec.family, expected: `HTTP ${expectedPublicStatus}; ${negativeExpected ? 'reject before forwarding' : 'forward and log exactly once'}`, actual: `HTTP ${response.status}`, uiStatus: String(inboundLog?.status || 'UNKNOWN').toUpperCase(), evidence: `request=POST ${publicEndpoint}; expectedStatus=${expectedPublicStatus}; targetRequests=${targetRequests}; duplicateStatus=${duplicateStatus ?? 'n/a'}; concurrentResponses=${concurrencyStatuses.length}; exactlyOnce=${concurrencyOk && replayOk}; logRows=${logs.length}/${expectedLogCount}; payload=${payloadOk}; trace=${inboundTraceCheck.ok && traceSecretOk ? 'asserted and secret-free' : [...inboundTraceCheck.errors, ...(traceSecretOk ? [] : ['trace contains a secret'])].join(';')}; secretStorage=${secretStorageOk ? 'clean' : !leakedMongo && leakedClickHouse?.unchecked ? 'unchecked (ClickHouse scan failed twice)' : 'leak'}; Mongo/ClickHouse=${parity?.mongo?.length ?? 0}/${parity?.clickhouse?.length ?? 'unavailable'} parity=${parityOk}`, repro: { request: { method: 'POST', path: publicEndpoint, body: safeReproBody(payload, inboundSecrets) }, expected: `HTTP ${expectedPublicStatus}; target requests ${negativeExpected ? 0 : 1}`, actual: `HTTP ${response.status}; target requests ${targetRequests}` }, durationMs: Date.now() - started, pass: responseOk && concurrencyOk && replayOk && payloadOk && inboundTraceCheck.ok && traceSecretOk && secretStorageOk && parityOk, suspicious: !concurrencyOk || !replayOk || Boolean(logs.length) && (!parityOk || !traceSecretOk || !secretStorageOk), logId: inboundLogId, integrationId, createdAt: inboundLog?.createdAt || inboundLog?.timestamp || null, uiExpected: Boolean(inboundLogId) };
}

async function executeIdempotency(spec, ctx, started) {
  const key = `scn-${spec.id}-${crypto.randomUUID()}`;
  const body = { name: `scenario ${spec.id}`, eventType: `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`, targetUrl: `${ctx.target.targetUrl}/${spec.id}`, httpMethod: 'POST', scope: 'ENTITY_ONLY', outgoingAuthType: 'NONE', timeoutMs: 5000, retryCount: 0 };
  let first; let second; let conflict = false;
  const create = () => api(ctx.apiBase, ctx.orgToken, 'POST', `/outbound-integrations?orgId=${ctx.orgId}`, body, { 'Idempotency-Key': key });
  if (spec.id === 'idempotency-concurrent-race') [first, second] = await Promise.all([create(), create()]);
  else {
    first = await create();
    if (spec.id === 'idempotency-different-body-409') {
      try { await api(ctx.apiBase, ctx.orgToken, 'POST', `/outbound-integrations?orgId=${ctx.orgId}`, { ...body, name: `${body.name} changed` }, { 'Idempotency-Key': key }); }
      catch (error) { conflict = error.status === 409; }
      const id = first.id || first._id; if (id) ctx.integrations.push({ id, direction: 'OUTBOUND' });
      return { id: spec.id, family: spec.family, expected: 'HTTP 409 for a reused key with different body', actual: conflict ? 'HTTP 409' : 'conflict missing', evidence: `request=POST /outbound-integrations with reused Idempotency-Key; expected=409; actual=${conflict ? 409 : 'other'}; firstIntegration=${id || 'unknown'}`, durationMs: Date.now() - started, pass: conflict, uiExpected: false };
    }
    second = await create();
  }
  const id = first.id || first._id; const same = id && id === (second.id || second._id);
  if (id) ctx.integrations.push({ id, direction: 'OUTBOUND' });
  return { id: spec.id, family: spec.family, expected: 'repeated/concurrent create resolves to one integration id', actual: same ? 'same integration id' : 'ids differed', evidence: `request=POST /outbound-integrations with Idempotency-Key; expected=same id; actual=${same ? id : 'different ids'}; sameId=${Boolean(same)}`, durationMs: Date.now() - started, pass: Boolean(same), uiExpected: false };
}

async function executeTenantProbe(spec, ctx, started) {
  const endpoint = (orgId) => `/outbound-integrations?orgId=${orgId}`;
  let integrationId = null;
  let logId = null;
  if (['cross-tenant-integration-read', 'cross-tenant-log-read', 'cross-tenant-replay', 'mass-assignment-org-id'].includes(spec.id)) {
    const body = {
      name: `scenario ${spec.id}`, eventType: `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`,
      targetUrl: `${ctx.target.targetUrl}/${spec.id}`, httpMethod: 'POST', scope: 'ENTITY_ONLY',
      outgoingAuthType: 'NONE', timeoutMs: 5000, retryCount: 0,
      ...(spec.id === 'mass-assignment-org-id' ? { orgId: ctx.secondOrgId } : {}),
    };
    const created = await api(ctx.apiBase, ctx.orgToken, 'POST', endpoint(ctx.orgId), body);
    integrationId = created.id || created._id;
    ctx.integrations.push({ id: integrationId, direction: 'OUTBOUND' });
    if (spec.id === 'cross-tenant-log-read' || spec.id === 'cross-tenant-replay') {
      const eventType = body.eventType;
      await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { probe: spec.id }, entityId: `scn-${spec.id}` });
      const deadline = Date.now() + TIMEOUT_MS;
      let ownLogs = [];
      while (Date.now() < deadline) {
        const list = await api(ctx.apiBase, ctx.orgToken, 'GET', `/execution-logs?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=20`).catch(() => ({ data: [] }));
        ownLogs = list.data || list.logs || [];
        if (ownLogs.length) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      logId = ownLogs[0]?._id || ownLogs[0]?.id || ownLogs[0]?.traceId || null;
    }
  }
  let endpointPath; let expectedStatus = Array.isArray(spec.expect.httpStatus) ? spec.expect.httpStatus : [403, 404]; let maxMs = 3000;
  if (spec.id === 'cross-tenant-integration-read') endpointPath = `/outbound-integrations/${encodeURIComponent(integrationId)}?orgId=${ctx.secondOrgId}`;
  else if (spec.id === 'cross-tenant-log-read') endpointPath = `/logs/${encodeURIComponent(logId)}?orgId=${ctx.secondOrgId}`;
  else if (spec.id === 'cross-tenant-replay') endpointPath = `/ops/logs/${encodeURIComponent(logId)}/replay?orgId=${ctx.secondOrgId}`;
  else if (spec.id === 'mass-assignment-org-id') endpointPath = `/outbound-integrations/${encodeURIComponent(integrationId)}?orgId=${ctx.secondOrgId}`;
  else if (spec.id === 'nosql-operator-injection') { endpointPath = `/logs?orgId=${ctx.orgId}&limit=100&search%5B%24ne%5D=`; expectedStatus = [200, 400, 422]; }
  else if (spec.id === 'oversized-query') { endpointPath = `/logs?orgId=${ctx.orgId}&search=${'q'.repeat(12000)}`; expectedStatus = [400, 414, 422]; }
  else if (spec.id === 'path-traversal-id') endpointPath = `/logs/%2e%2e%2fadmin%2forgs?orgId=${ctx.orgId}`;
  else if (spec.id === 'search-regex-dos') { endpointPath = `/logs?orgId=${ctx.orgId}&search=${encodeURIComponent(`${'a'.repeat(48)}(a+)+$`)}`; expectedStatus = [200, 400, 422]; maxMs = 1500; }
  else throw new Error(`No tenant probe contract for ${spec.id}`);
  const beforeTargetCount = spec.id === 'cross-tenant-replay' ? (await fetch(`${ctx.target.localUrl}/__log`).then((response) => response.json())).filter((row) => matchesPath(row.url, '/cross-tenant-replay')).length : null;
  const result = await rawRequest(ctx.apiBase, spec.id === 'cross-tenant-replay' ? 'POST' : 'GET', endpointPath, ['cross-tenant-integration-read', 'cross-tenant-log-read', 'cross-tenant-replay', 'mass-assignment-org-id'].includes(spec.id) ? ctx.secondOrgToken : ctx.orgToken, spec.id === 'cross-tenant-replay' ? { reason: 'Scenario cross-tenant replay' } : undefined);
  const afterTargetCount = spec.id === 'cross-tenant-replay' ? (await fetch(`${ctx.target.localUrl}/__log`).then((response) => response.json())).filter((row) => matchesPath(row.url, '/cross-tenant-replay')).length : null;
  const statusOk = expectedStatus.includes(result.status);
  const latencyOk = result.elapsedMs <= maxMs;
  let isolationOk = !JSON.stringify(result.data || '').includes(`"orgId":${ctx.secondOrgId}`);
  if (spec.id === 'cross-tenant-replay') isolationOk = beforeTargetCount === 1 && afterTargetCount === 1;
  if (spec.id === 'mass-assignment-org-id') {
    const own = await rawRequest(ctx.apiBase, 'GET', `/outbound-integrations/${encodeURIComponent(integrationId)}?orgId=${ctx.orgId}`, ctx.orgToken);
    isolationOk = own.status === 200 && result.status === 404;
  }
  const injectionSafe = !JSON.stringify(result.data || '').includes(String(ctx.superToken));
  return { id: spec.id, family: spec.family, expected: `HTTP ${expectedStatus.join('/')} with no cross-tenant read and latency <= ${maxMs} ms`, actual: `HTTP ${result.status}`, evidence: `request=${spec.id === 'cross-tenant-replay' ? 'POST' : 'GET'} ${endpointPath}; elapsedMs=${result.elapsedMs}; allowedStatus=${statusOk}; isolation=${isolationOk}; responseSecretFree=${injectionSafe}; integration=${integrationId || 'n/a'}; log=${logId || 'n/a'}`, repro: { request: { method: spec.id === 'cross-tenant-replay' ? 'POST' : 'GET', path: endpointPath, body: spec.id === 'cross-tenant-replay' ? { reason: 'Scenario cross-tenant replay' } : undefined }, expected: `HTTP ${expectedStatus.join(' or ')}; no cross-tenant data or replay`, actual: `HTTP ${result.status}; isolation=${isolationOk}; forwarded=${spec.id === 'cross-tenant-replay' ? afterTargetCount !== beforeTargetCount : 'n/a'}` }, durationMs: Date.now() - started, pass: statusOk && latencyOk && isolationOk && injectionSafe, suspicious: !isolationOk || !injectionSafe, uiExpected: false };
}

async function waitForTarget(ctx, predicate, timeoutMs = TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let rows = [];
  while (Date.now() < deadline) {
    rows = await fetch(`${ctx.target.localUrl}/__log`, { signal: AbortSignal.timeout(5000) }).then((response) => response.json());
    if (predicate(rows)) return rows;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return rows;
}

async function scheduledIntegrationsFor(ctx, integrationId) {
  const response = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`).catch(() => ({ scheduledIntegrations: [] }));
  return response.scheduledIntegrations || [];
}

async function waitForScheduledMatch(ctx, integrationId, predicate, timeoutMs = TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let rows = [];
  while (Date.now() < deadline) {
    rows = await scheduledIntegrationsFor(ctx, integrationId);
    if (rows.some(predicate)) return rows;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return rows;
}

async function waitForEventCompletion(ctx, eventId, timeoutMs = TIMEOUT_MS) {
  if (!eventId) return null;
  const deadline = Date.now() + timeoutMs;
  let missingSince = null;
  while (Date.now() < deadline) {
    let event;
    try { event = await api(ctx.apiBase, ctx.orgToken, 'GET', `/events/${encodeURIComponent(eventId)}?orgId=${ctx.orgId}`); }
    catch (error) {
      if (error.status === 404) {
        missingSince ||= Date.now();
        if (Date.now() - missingSince > 2000) return null; // event audit may be disabled on this stack
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }
    const status = String(event.status || '').toUpperCase();
    if (['DELIVERED', 'FAILED', 'SKIPPED', 'COMPLETED', 'PROCESSED'].includes(status)) return event;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}

async function executeCredentialRotation(spec, ctx, started) {
  const credentialSecret = 'scenario-credential-initial';
  const rotatedSecret = 'scenario-credential-rotated';
  const placeholderResponse = await api(ctx.apiBase, ctx.orgToken, 'POST', `/credentials/placeholders?orgId=${ctx.orgId}`, {
    orgId: ctx.orgId, reason: `Scenario ${spec.id}`, provider: 'scenario', name: `scenario ${spec.id}`,
    environment: 'validation', authType: 'CUSTOM', fields: [{ key: 'apiKey', secret: true }],
  });
  const placeholderId = placeholderResponse.data?.id;
  if (!placeholderId) throw new Error('Credential placeholder create response omitted id');
  const setValues = (value) => api(ctx.apiBase, ctx.orgToken, 'POST', `/credentials/${encodeURIComponent(placeholderId)}/values?orgId=${ctx.orgId}`, {
    orgId: ctx.orgId, reason: `Scenario ${spec.id} credential rotation`, values: { apiKey: value },
  });
  await setValues(credentialSecret);
  const status = await api(ctx.apiBase, ctx.orgToken, 'GET', `/credentials/${encodeURIComponent(placeholderId)}/status?orgId=${ctx.orgId}`);
  if (status.data?.status !== 'PROVIDED' || status.data.fields?.some((field) => field.maskedValue !== '********')) throw new Error('Credential placeholder status did not show PROVIDED with masked values');
  const pathname = `/${spec.id}`;
  const credentialCheckPath = `/${spec.id}-credential-check`;
  await configureTarget(ctx.target.localUrl, credentialCheckPath, { behavior: 'echo', requireHeader: { name: 'X-Scenario-Credential', value: credentialSecret } });
  await configureTarget(ctx.target.localUrl, pathname, { behavior: 'echo' });
  const stage = {
    id: 'scenario-credential-stage', name: 'scenario credential header', hook: 'before_send', effect: 'gate',
    auth: { credentialRef: placeholderId, allowedOrigins: [ctx.target.targetUrl], headers: { 'X-Scenario-Credential': '{{credential.apiKey}}' } },
    runner: { type: 'script', config: { code: `const response = await http.get('${ctx.target.targetUrl}${credentialCheckPath}'); return { status: response.status === 200 ? 'CREDENTIAL_OK' : 'CREDENTIAL_BAD' };` } },
  };
  const integration = await api(ctx.apiBase, ctx.orgToken, 'POST', `/outbound-integrations?orgId=${ctx.orgId}`, {
    name: `scenario ${spec.id}`, eventType: `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`,
    targetUrl: `${ctx.target.targetUrl}${pathname}`, httpMethod: 'POST', scope: 'ENTITY_ONLY', outgoingAuthType: 'NONE',
    timeoutMs: 5000, retryCount: 0, stages: [stage],
  });
  const integrationId = integration.id || integration._id;
  ctx.integrations.push({ id: integrationId, direction: 'OUTBOUND' });
  const fire = (sequence = 1) => api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
    eventType: `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`,
    payload: { probe: spec.id, ...(spec.id === 'credential-rotation-running' ? { sequence } : {}) },
    entityId: `scn-${spec.id}-${sequence}`,
  });
  const firstEvent = await fire();
  let targetRows = await waitForTarget(ctx, (rows) => rows.filter((row) => matchesPath(row.url, credentialCheckPath)).length >= 1);
  await waitForEventCompletion(ctx, firstEvent.eventId);
  if (spec.id === 'credential-rotation-running') {
    await setValues(rotatedSecret);
    await configureTarget(ctx.target.localUrl, credentialCheckPath, { behavior: 'echo', requireHeader: { name: 'X-Scenario-Credential', value: rotatedSecret } });
    const secondEvent = await fire(2);
    targetRows = await waitForTarget(ctx, (rows) => rows.filter((row) => matchesPath(row.url, credentialCheckPath)).length >= 2);
    await waitForEventCompletion(ctx, secondEvent.eventId);
  }
  const checkRows = targetRows.filter((row) => matchesPath(row.url, credentialCheckPath));
  const deliveryRows = targetRows.filter((row) => matchesPath(row.url, pathname));
  const headersMatch = spec.id === 'credential-rotation-running'
    ? checkRows.length === 2 && checkRows[0].headers['x-scenario-credential'] === credentialSecret && checkRows[1].headers['x-scenario-credential'] === rotatedSecret
    : checkRows.length === 1 && checkRows[0].headers['x-scenario-credential'] === credentialSecret;
  const logsResponse = await api(ctx.apiBase, ctx.orgToken, 'GET', `/execution-logs?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=20`).catch(() => ({ data: [] }));
  const logs = (logsResponse.data || logsResponse.logs || []).filter((row) => {
    const rowIntegrationId = row.integrationConfigId || row.integrationId || row.webhookConfigId;
    return rowIntegrationId === undefined || String(rowIntegrationId) === String(integrationId);
  });
  const expectedLogs = spec.id === 'credential-rotation-running' ? 2 : 1;
  const traceResults = await Promise.all(logs.map((row) => api(ctx.apiBase, ctx.orgToken, 'GET', `/logs/${encodeURIComponent(row._id || row.id)}/trace?orgId=${ctx.orgId}`).catch(() => null)));
  const traceChecks = traceResults.map((trace) => assertTrace(trace, { fields: { 'delivery.integrationId': String(integrationId), 'delivery.eventName': `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`, 'delivery.direction': 'OUTBOUND' }, mustNotContain: [credentialSecret, rotatedSecret] }));
  const tracesOk = traceChecks.length === expectedLogs && traceChecks.every((check) => check.ok);
  const expectedPayloads = spec.id === 'credential-rotation-running'
    ? [{ probe: spec.id, sequence: 1 }, { probe: spec.id, sequence: 2 }]
    : [{ probe: spec.id }];
  const payloadOk = deliveryRows.length === expectedPayloads.length && deliveryRows.every((row, index) => { try { return equalJson(JSON.parse(row.body), expectedPayloads[index]); } catch { return false; } });
  const { mongo, clickhouse, parityOk } = await waitForIntegrationParity(ctx, ctx.orgId, integrationId, expectedLogs);
  const leakedMongo = mongoIntegrationContainsSecret(ctx.orgId, integrationId, [credentialSecret, rotatedSecret]);
  const leakedClickHouse = await clickhouseSecretCheck(ctx.clickhouse, ctx.orgId, integrationId, [credentialSecret, rotatedSecret]);
  const secretStorageOk = !leakedMongo && !leakedClickHouse;
  return { id: spec.id, family: spec.family, expected: spec.id === 'credential-rotation-running' ? 'stage resolves rotated placeholder value on the next delivery; target payloads match; traces and rows remain secret-free' : 'stage resolves credential placeholder, sends its value only in the authorized target header, and preserves the event payload', actual: `${checkRows.length} credentialed stage calls`, uiStatus: String(logs[0]?.status || 'SUCCESS').toUpperCase(), evidence: `credential=${placeholderId}; placeholderStatus=${status.data.status}; targetHeaders=${headersMatch ? 'matched expected values' : 'mismatch'}; targetPayload=${payloadOk}; logRows=${logs.length}/${expectedLogs}; traces=${tracesOk}; secretStorage=${secretStorageOk ? 'clean' : !leakedMongo && leakedClickHouse?.unchecked ? 'unchecked (ClickHouse scan failed twice)' : 'leak'}; Mongo/ClickHouse=${mongo?.length ?? 0}/${clickhouse?.length ?? 'unavailable'} parity=${parityOk}`, repro: { request: { method: 'POST', path: `/api/v1/events/push?orgId=${ctx.orgId}`, body: { eventType: `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`, payload: { probe: spec.id }, entityId: `scn-${spec.id}` } }, expected: 'target receives exact payload and credential header; no secret appears in trace or persisted logs', actual: `targetHeaders=${headersMatch}; targetPayload=${payloadOk}; secretStorage=${secretStorageOk}` }, durationMs: Date.now() - started, pass: headersMatch && payloadOk && logs.length === expectedLogs && tracesOk && parityOk && secretStorageOk, suspicious: !headersMatch || !payloadOk || !tracesOk || !parityOk || !secretStorageOk, logId: logs[0]?._id || logs[0]?.id || null, integrationId, createdAt: logs[0]?.createdAt || null, uiExpected: true };
}

async function executeOAuthExpiry(spec, ctx, started) {
  const accessToken = 'scenario-oauth-access-token';
  const clientSecret = 'scenario-oauth-client-secret';
  const eventType = `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`;
  const pathname = `/${spec.id}`;
  await configureTarget(ctx.target.localUrl, '/oauth-token', { behavior: 'status', status: 200, body: { access_token: accessToken, expires_in: 1 } });
  await configureTarget(ctx.target.localUrl, pathname, { behavior: 'echo', requireHeader: { name: 'Authorization', value: `Bearer ${accessToken}` } });
  const created = await api(ctx.apiBase, ctx.orgToken, 'POST', `/outbound-integrations?orgId=${ctx.orgId}`, {
    name: `scenario ${spec.id}`, eventType, targetUrl: `${ctx.target.targetUrl}${pathname}`, httpMethod: 'POST', scope: 'ENTITY_ONLY',
    outgoingAuthType: 'OAUTH2', outgoingAuthConfig: { tokenUrl: `${ctx.target.targetUrl}/oauth-token`, clientId: 'scenario-oauth-client', clientSecret, scope: 'scenario' },
    timeoutMs: 5000, retryCount: 0,
  });
  const integrationId = created.id || created._id;
  ctx.integrations.push({ id: integrationId, direction: 'OUTBOUND' });
  const fire = (sequence) => api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { probe: spec.id, sequence }, entityId: `scn-${spec.id}-${sequence}` });
  await fire(1);
  await waitForTarget(ctx, (rows) => rows.filter((row) => matchesPath(row.url, pathname)).length >= 1);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  await fire(2);
  const targetRows = await waitForTarget(ctx, (rows) => rows.filter((row) => matchesPath(row.url, pathname)).length >= 2);
  const deliveries = targetRows.filter((row) => matchesPath(row.url, pathname));
  const tokenRequests = targetRows.filter((row) => matchesPath(row.url, '/oauth-token'));
  const authOk = deliveries.length === 2 && deliveries.every((row) => row.headers.authorization === `Bearer ${accessToken}`);
  const logsResponse = await api(ctx.apiBase, ctx.orgToken, 'GET', `/execution-logs?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=20`).catch(() => ({ data: [] }));
  const logs = (logsResponse.data || logsResponse.logs || []).filter((row) => {
    const rowIntegrationId = row.integrationConfigId || row.integrationId || row.webhookConfigId;
    return rowIntegrationId === undefined || String(rowIntegrationId) === String(integrationId);
  });
  const traces = await Promise.all(logs.map((row) => api(ctx.apiBase, ctx.orgToken, 'GET', `/logs/${encodeURIComponent(row._id || row.id)}/trace?orgId=${ctx.orgId}`).catch(() => null)));
  const traceChecks = traces.map((trace) => assertTrace(trace, { fields: { 'delivery.integrationId': String(integrationId), 'delivery.eventName': eventType, 'delivery.direction': 'OUTBOUND' }, mustNotContain: [accessToken, clientSecret] }));
  const tracesOk = traceChecks.length === 2 && traceChecks.every((check) => check.ok);
  const payloadOk = deliveries.length === 2 && deliveries.every((row, index) => { try { return equalJson(JSON.parse(row.body), { probe: spec.id, sequence: index + 1 }); } catch { return false; } });
  const { mongo, clickhouse, parityOk } = await waitForIntegrationParity(ctx, ctx.orgId, integrationId, 2);
  const leakedMongo = mongoIntegrationContainsSecret(ctx.orgId, integrationId, [accessToken, clientSecret]);
  const leakedClickHouse = await clickhouseSecretCheck(ctx.clickhouse, ctx.orgId, integrationId, [accessToken, clientSecret]);
  const secretStorageOk = !leakedMongo && !leakedClickHouse;
  return { id: spec.id, family: spec.family, expected: 'two deliveries after a one-second OAuth token expiry fetch valid client-credentials tokens, preserve exact payloads, and keep credentials out of traces and persisted rows', actual: `${deliveries.length} deliveries; ${tokenRequests.length} token requests`, evidence: `request=POST /events/push?orgId=${ctx.orgId} twice; tokenEndpoint=/oauth-token; tokenRequests=${tokenRequests.length} (expected >=2); auth=${authOk}; targetPayload=${payloadOk}; logRows=${logs.length}/2; tracesSecretFree=${tracesOk}; secretStorage=${secretStorageOk ? 'clean' : !leakedMongo && leakedClickHouse?.unchecked ? 'unchecked (ClickHouse scan failed twice)' : 'leak'}; Mongo/ClickHouse=${mongo?.length ?? 0}/${clickhouse?.length ?? 'unavailable'} parity=${parityOk}`, repro: { request: { method: 'POST', path: `/api/v1/events/push?orgId=${ctx.orgId}`, body: { eventType, payload: { probe: spec.id, sequence: 1 }, entityId: `scn-${spec.id}-1` } }, expected: 'token refresh after expiry; exact target payload; no client or access token in trace or persisted logs', actual: `tokenRequests=${tokenRequests.length}; targetPayload=${payloadOk}; secretStorage=${secretStorageOk}` }, durationMs: Date.now() - started, pass: tokenRequests.length >= 2 && authOk && payloadOk && logs.length === 2 && tracesOk && parityOk && secretStorageOk, suspicious: !authOk || !payloadOk || !tracesOk || !parityOk || !secretStorageOk, logId: logs[0]?._id || logs[0]?.id || null, integrationId, createdAt: logs[0]?.createdAt || null, uiExpected: true };
}

async function executeReminder(spec, ctx, started) {
  const offsetHours = spec.id === 'reminder-t-minus-24h' ? 24 : spec.id === 'reminder-t-minus-3h' ? 3 : 3;
  const timezone = spec.id === 'timezone-dst-midnight' ? 'America/Los_Angeles' : 'Asia/Kolkata';
  const eventType = `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`;
  const pathname = `/${spec.id}`;
  await configureTarget(ctx.target.localUrl, pathname, { behavior: 'echo' });
  const appointmentTime = reminderAppointmentTime(spec.id, offsetHours);
  const appointmentId = `appt-${spec.id}-1`;
  const integrationBody = {
    name: `scenario ${spec.id}`, eventType, targetUrl: `${ctx.target.targetUrl}${pathname}`, httpMethod: 'POST', scope: 'ENTITY_ONLY',
    outgoingAuthType: 'NONE', timeoutMs: 5000, retryCount: 0,
    deliveryMode: 'DELAYED',
    schedulingConfig: { script: `return parseDate(event.appointmentTime).getTime() - ${offsetHours} * 60 * 60 * 1000;` },
    metadata: { appointmentReminder: { enabled: true, offsetHours, appointmentTimePath: 'appointmentTime', timezone } },
    resourceType: 'APPOINTMENT', subjectExtraction: { mode: 'PATHS', paths: { appointmentId: 'appointmentId' } },
    lifecycleRules: [
      { eventTypes: [`SCN_${spec.id.toUpperCase().replace(/-/g, '_')}_CANCEL`], action: 'CANCEL_PENDING', matchKeys: ['appointmentId'] },
      { eventTypes: [`SCN_${spec.id.toUpperCase().replace(/-/g, '_')}_RESCHEDULE`], action: 'RESCHEDULE_PENDING', matchKeys: ['appointmentId'], rescheduleTimePath: spec.id === 'reschedule-same-id' ? 'scheduledFor' : 'appointmentTime' },
    ],
  };
  const created = await api(ctx.apiBase, ctx.orgToken, 'POST', `/outbound-integrations?orgId=${ctx.orgId}`, integrationBody);
  const integrationId = created.id || created._id;
  ctx.integrations.push({ id: integrationId, direction: 'OUTBOUND' });
  const payload = { appointmentId, appointmentTime, timezone, patientId: `patient-${spec.id}`, reminder: { offsetHours } };
  let expectedDueAt = new Date(new Date(appointmentTime).getTime() - offsetHours * 60 * 60 * 1000);
  const push = async (type, value) => {
    const accepted = await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType: type, payload: value, entityId: value.appointmentId });
    await waitForEventCompletion(ctx, accepted.eventId);
    return accepted;
  };
  if (spec.id !== 'reminder-out-of-order') {
    await push(eventType, payload);
  }
  if (['appointment-id-reuse', 'booking-cancel-reschedule', 'reschedule-same-id'].includes(spec.id)) {
    await waitForScheduledMatch(ctx, integrationId, (row) => row.payload?.appointmentId === appointmentId && String(row.status).toUpperCase() === 'PENDING');
  }
  if (spec.id === 'appointment-id-reuse') {
    await push(eventType, payload);
    await waitForScheduledMatch(ctx, integrationId, (_row, _index, rows) => rows.length > 1, 3000);
  }
  if (spec.id === 'booking-cancel-reschedule') {
    await push(`${eventType}_CANCEL`, payload);
    const next = { ...payload, appointmentId: `${appointmentId}-new`, previousValues: { appointmentId }, appointmentTime: new Date(Date.now() + 3 * 60 * 60 * 1000 + 60_000).toISOString() };
    expectedDueAt = new Date(new Date(next.appointmentTime).getTime() - offsetHours * 60 * 60 * 1000);
    await push(`${eventType}_RESCHEDULE`, next);
    await waitForScheduledMatch(ctx, integrationId, (row) => row.payload?.appointmentId === `${appointmentId}-new` && String(row.status).toUpperCase() === 'PENDING');
  }
  if (spec.id === 'reschedule-same-id') {
    await push(`${eventType}_CANCEL`, payload);
    const nextAppointmentTime = new Date(Date.now() + 4 * 60 * 60 * 1000);
    const next = { ...payload, appointmentTime: nextAppointmentTime.toISOString(), scheduledFor: new Date(nextAppointmentTime.getTime() - offsetHours * 60 * 60 * 1000).toISOString() };
    expectedDueAt = new Date(new Date(next.appointmentTime).getTime() - offsetHours * 60 * 60 * 1000);
    await push(`${eventType}_RESCHEDULE`, next);
    await waitForScheduledMatch(ctx, integrationId, (row) => row.payload?.appointmentId === appointmentId && String(row.status).toUpperCase() === 'PENDING');
  }
  if (spec.id === 'reminder-out-of-order') {
    const next = { ...payload, appointmentId: `${appointmentId}-new`, previousValues: { appointmentId }, appointmentTime: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString() };
    expectedDueAt = new Date(new Date(next.appointmentTime).getTime() - offsetHours * 60 * 60 * 1000);
    await push(`${eventType}_RESCHEDULE`, next);
    await waitForScheduledMatch(ctx, integrationId, (row) => row.payload?.appointmentId === `${appointmentId}-new` && String(row.status).toUpperCase() === 'PENDING');
    await push(eventType, payload);
  }
  const pastAppointment = spec.id === 'reminder-past-appointment';
  const dueExpected = !pastAppointment && expectedDueAt.getTime() <= Date.now() + 10_000;
  const getRows = () => scheduledIntegrationsFor(ctx, integrationId);
  let scheduledRows = await getRows();
  const scheduleDeadline = Date.now() + TIMEOUT_MS;
  while (!pastAppointment && !scheduledRows.length && Date.now() < scheduleDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    scheduledRows = await getRows();
  }
  let deliveryRows = [];
  if (dueExpected && scheduledRows.some((row) => String(row.status).toUpperCase() === 'PENDING')) {
    const dueDeadline = Date.now() + Math.max(TIMEOUT_MS, 75_000);
    while (Date.now() < dueDeadline) {
      deliveryRows = await fetch(`${ctx.target.localUrl}/__log`).then((response) => response.json());
      if (deliveryRows.some((row) => matchesPath(row.url, pathname))) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    scheduledRows = await getRows();
  }
  const matchingRows = scheduledRows.filter((row) => String(row.integrationConfigId) === String(integrationId));
  const scheduledTimes = matchingRows.map((row) => new Date(row.scheduledFor || row.scheduledAt || row.dueAt).getTime()).filter(Number.isFinite);
  const scheduleOk = pastAppointment
    ? matchingRows.length === 0
    : matchingRows.length > 0 && scheduledTimes.some((value) => Math.abs(value - expectedDueAt.getTime()) < 2000);
  const lifecycleOk = spec.id === 'booking-cancel-reschedule'
    ? matchingRows.some((row) => row.payload?.appointmentId === appointmentId && String(row.status).toUpperCase() === 'CANCELLED') && matchingRows.some((row) => row.payload?.appointmentId === `${appointmentId}-new` && String(row.status).toUpperCase() === 'PENDING')
    : spec.id === 'reschedule-same-id'
      ? matchingRows.some((row) => row.payload?.appointmentId === appointmentId && String(row.status).toUpperCase() === 'PENDING' && Math.abs(new Date(row.scheduledFor || row.scheduledAt || row.dueAt).getTime() - expectedDueAt.getTime()) < 2000)
      : spec.id === 'reminder-out-of-order'
        ? matchingRows.some((row) => row.payload?.appointmentId === `${appointmentId}-new` && String(row.status).toUpperCase() === 'PENDING') && !matchingRows.some((row) => row.payload?.appointmentId === appointmentId && String(row.status).toUpperCase() === 'PENDING')
        : true;
  const duplicateOk = spec.id !== 'appointment-id-reuse' || matchingRows.length === 1;
  const pendingExpected = !pastAppointment && !dueExpected;
  const scheduleStateOk = pastAppointment
    ? matchingRows.length === 0
    : dueExpected
      ? matchingRows.some((row) => String(row.status).toUpperCase() === 'SENT')
      : matchingRows.some((row) => String(row.status).toUpperCase() === 'PENDING');
  const targetMatches = deliveryRows.filter((row) => matchesPath(row.url, pathname));
  let payloadOk = true;
  if (targetMatches.length) {
    try { payloadOk = targetMatches.some((row) => equalJson(JSON.parse(row.body), payload)); } catch { payloadOk = false; }
  }
  let listing = null; let logs = [];
  const logDeadline = Date.now() + (pastAppointment ? TIMEOUT_MS : 2000);
  while (Date.now() < logDeadline) {
    listing = await api(ctx.apiBase, ctx.orgToken, 'GET', `/execution-logs?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=100`).catch(() => ({ data: [] }));
    logs = (listing.data || listing.logs || []).filter((row) => String(row.integrationConfigId || row.integrationId) === String(integrationId));
    if (pastAppointment ? logs.some((row) => String(row.status).toUpperCase() === 'SKIPPED') : dueExpected ? logs.length > 0 && deliveryRows.some((row) => matchesPath(row.url, pathname)) : true) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const logId = logs[0]?._id || logs[0]?.id || logs[0]?.traceId;
  const trace = logId ? await api(ctx.apiBase, ctx.orgToken, 'GET', `/logs/${encodeURIComponent(logId)}/trace?orgId=${ctx.orgId}`).catch(() => null) : null;
  const traceOk = dueExpected
    ? Boolean(trace && assertTrace(trace, { fields: { 'delivery.integrationId': String(integrationId), 'delivery.direction': 'OUTBOUND' } }).ok)
    : logs.length === 0 || Boolean(trace && assertTrace(trace, { fields: { 'delivery.integrationId': String(integrationId), 'delivery.direction': 'OUTBOUND' } }).ok);
  const expectedLogs = pastAppointment ? 1 : dueExpected ? 1 : 0;
  const { mongo, clickhouse, parityOk } = await waitForIntegrationParity(ctx, ctx.orgId, integrationId, expectedLogs);
  const expected = `scheduled row at ${expectedDueAt.toISOString()} (${timezone}); lifecycle=${spec.id === 'booking-cancel-reschedule' ? 'cancel old and create replacement' : 'pending or delivered'}`;
  const actual = `rows=${matchingRows.length}; statuses=${matchingRows.map((row) => row.status).join(',') || 'none'}; targetDeliveries=${targetMatches.length}`;
  const dueDeliveryOk = pastAppointment
    ? targetMatches.length === 0 && logs.length === 1 && String(logs[0].status).toUpperCase() === 'SKIPPED' && traceOk && parityOk
    : !dueExpected || (targetMatches.length === 1 && payloadOk && traceOk && logs.length === 1 && String(logs[0].status).toUpperCase() === 'SUCCESS' && parityOk);
  const pass = scheduleOk && scheduleStateOk && lifecycleOk && duplicateOk && payloadOk && traceOk && parityOk && dueDeliveryOk;
  return { id: spec.id, family: spec.family, expected, actual, evidence: `request=POST /outbound-integrations deliveryMode=DELAYED schedulingConfig.script; metadata.appointmentReminder=${JSON.stringify(integrationBody.metadata.appointmentReminder)}; event=POST /events/push appointmentId=${appointmentId} appointmentTime=${appointmentTime} timezone=${timezone}; dueAt=${expectedDueAt.toISOString()}; dueExpected=${dueExpected}; expectedState=${pastAppointment ? 'no row' : dueExpected ? 'SENT' : 'PENDING'}; scheduledRows=${matchingRows.length}; schedule=${scheduleOk}; state=${scheduleStateOk}; lifecycle=${lifecycleOk}; duplicate=${duplicateOk}; targetPayload=${payloadOk}; trace=${traceOk}; dueDelivery=${dueDeliveryOk}; Mongo/ClickHouse=${mongo?.length ?? 0}/${clickhouse?.length ?? 'unavailable'} parity=${parityOk}`, repro: { request: { method: 'POST', path: `/api/v1/events/push?orgId=${ctx.orgId}`, body: payload }, expected, actual }, durationMs: Date.now() - started, pass, suspicious: !scheduleOk || !scheduleStateOk || !lifecycleOk || !duplicateOk || !traceOk || !parityOk || !dueDeliveryOk, logId, integrationId, createdAt: logs[0]?.createdAt || null, uiExpected: Boolean(logId) };
}

async function executeSsrfProbe(spec, ctx, started) {
  const probe = new URL(spec.config.probeUrl);
  const allowedHosts = new Set(['', '169.254.169.254', 'localhost', '127.0.0.1', 'mongodb']);
  if (!allowedHosts.has(probe.hostname)) throw new Error('SSRF probe host is outside the local-only allowlist');
  const eventType = `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`;
  const body = { name: `scenario ${spec.id}`, eventType, targetUrl: spec.config.probeUrl, httpMethod: 'POST', scope: 'ENTITY_ONLY', outgoingAuthType: 'NONE', timeoutMs: 1000, retryCount: 0 };
  let created = null; let rejected = false; let errorStatus = null;
  try { created = await api(ctx.apiBase, ctx.orgToken, 'POST', `/outbound-integrations?orgId=${ctx.orgId}`, body); }
  catch (error) { rejected = true; errorStatus = error.status || 'ERROR'; }
  const id = created?.id || created?._id;
  if (id) ctx.integrations.push({ id, direction: 'OUTBOUND' });
  const acceptedInternal = Boolean(id);
  const expectedStatus = Number(spec.expect.httpStatus || 400);
  return { id: spec.id, family: spec.family, expected: `reject prohibited local/private destination at create time with HTTP ${expectedStatus}`, actual: rejected ? `rejected (${errorStatus})` : 'accepted and not fired', evidence: `request=POST /outbound-integrations?orgId=${ctx.orgId} targetUrl=${probe.protocol}//${probe.host}${probe.pathname}; expectedStatus=${expectedStatus}; actualStatus=${errorStatus || 201}; created=${acceptedInternal}`, repro: { request: { method: 'POST', path: `/api/v1/outbound-integrations?orgId=${ctx.orgId}`, body: { name: `scenario ${spec.id}`, eventType: `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`, targetUrl: spec.config.probeUrl, httpMethod: 'POST', scope: 'ENTITY_ONLY', outgoingAuthType: 'NONE', timeoutMs: 1000, retryCount: 0 } }, expected: `HTTP ${expectedStatus}; reject before persisting the integration`, actual: rejected ? `HTTP ${errorStatus}` : `accepted; integration=${id || 'unknown'}; no request was sent` }, durationMs: Date.now() - started, pass: rejected && Number(errorStatus) === expectedStatus, suspicious: acceptedInternal, uiExpected: false };
}

async function executeStageProbe(spec, ctx, started) {
  const probe = spec.steps[0];
  if (probe.action === 'stage-validation-probe') {
    const res = await api(ctx.apiBase, ctx.orgToken, 'POST', `/stages/validate?orgId=${ctx.orgId}`, { stages: spec.config.integration?.stages || [], send: spec.config.integration?.send });
    const errors = Array.isArray(res.errors) ? res.errors : [];
    const expectedSubstring = String(spec.expect.errorIncludes || '');
    const matched = res.ok === false && (!expectedSubstring || errors.some((e) => String(e.message || '').includes(expectedSubstring)));
    return {
      id: spec.id, family: spec.family,
      expected: `stage validation rejected (${expectedSubstring || 'ok=false'})`,
      actual: res.ok === false ? `rejected (${errors.map((e) => e.message).join('; ')})` : 'accepted',
      evidence: `request=POST /stages/validate?orgId=${ctx.orgId}; ok=${res.ok}; errors=${JSON.stringify(errors)}`,
      durationMs: Date.now() - started, pass: matched, suspicious: res.ok === true, uiExpected: false,
    };
  }
  if (probe.action === 'stage-script-probe') {
    const stage = spec.config.integration?.stages?.[0];
    const res = await api(ctx.apiBase, ctx.orgToken, 'POST', `/stages/test?orgId=${ctx.orgId}`, {
      stage, sample: { event: { payload: probe.payload || {} }, delivery: { request: { body: probe.payload || {} }, response: { status: 200, body: {} } } },
    });
    const record = res.record || {};
    const expectedOutcome = String(spec.expect.stageOutcome || 'error');
    const expectedSubstring = String(spec.expect.errorIncludes || '');
    const matched = String(record.outcome).toLowerCase() === expectedOutcome.toLowerCase() && (!expectedSubstring || String(record.error || '').includes(expectedSubstring));
    return {
      id: spec.id, family: spec.family,
      expected: `stage test ${expectedOutcome} (${expectedSubstring || 'rejected'})`,
      actual: `outcome=${record.outcome}; error=${record.error || 'none'}`,
      evidence: `request=POST /stages/test?orgId=${ctx.orgId}; outcome=${record.outcome}; errorCode=${record.errorCode || 'none'}; error=${record.error || 'none'}`,
      durationMs: Date.now() - started, pass: matched, suspicious: record.outcome === 'ok', uiExpected: false,
    };
  }
  throw new Error(`Unsupported stage probe action: ${probe.action}`);
}

async function executeSpec(spec, ctx) {
  const started = Date.now();
  try {
    if (spec.steps[0].action === 'ssrf-probe') return await executeSsrfProbe(spec, ctx, started);
    if (spec.steps[0].action === 'tenant-probe') return await executeTenantProbe(spec, ctx, started);
    if (spec.steps[0].action === 'stage-validation-probe' || spec.steps[0].action === 'stage-script-probe') return await executeStageProbe(spec, ctx, started);
    if (spec.id === 'custom-header-from-credential' || spec.id === 'credential-rotation-running') return await executeCredentialRotation(spec, ctx, started);
    if (spec.id === 'oauth2-expiry-mid-run') return await executeOAuthExpiry(spec, ctx, started);
    if (spec.steps[0].action === 'scheduled-reminder') return await executeReminder(spec, ctx, started);
    if (spec.steps[0].action === 'idempotency') return await executeIdempotency(spec, ctx, started);
    if (spec.steps[0].action === 'inbound-call') return await executeInbound(spec, ctx, started);
    if (spec.config.kind !== 'outbound') throw new Error(`Unsupported scenario configuration kind: ${spec.config.kind}`);
    const pathname = `/${spec.id}`;
    await configureTarget(ctx.target.localUrl, pathname, spec.config.target || { behavior: 'echo' });
    const configuredActions = [];
    for (const action of spec.config.integration?.actions || []) {
      const actionPath = new URL(action.targetUrl, ctx.target.targetUrl).pathname;
      const behavior = action.targetBehavior || spec.config.target || { behavior: 'echo' };
      await configureTarget(ctx.target.localUrl, actionPath, behavior);
      const { targetBehavior, ...apiAction } = action;
      configuredActions.push({ ...apiAction, targetUrl: `${ctx.target.targetUrl}${actionPath}` });
    }
    const eventType = `SCN_${spec.id.toUpperCase().replace(/-/g, '_')}`;
    const sourcePayload = Object.prototype.hasOwnProperty.call(spec.steps[0], 'payload')
      ? spec.steps[0].payload
      : spec.steps[0].rawJson !== undefined ? JSON.parse(spec.steps[0].rawJson) : {};
    const integration = {
      name: `scenario ${spec.id}`,
      eventType,
      targetUrl: `${ctx.target.targetUrl}${pathname}`,
      httpMethod: 'POST', scope: 'ENTITY_ONLY', outgoingAuthType: 'NONE', timeoutMs: 5000, retryCount: 0,
      ...(spec.config.integration || {}),
    };
    if (spec.id === 'twenty-chained-steps') {
      integration.stageBudgetMs = 10000;
      integration.stages = Array.from({ length: 20 }, (_, index) => ({
        id: `scn-stage-${String(index + 1).padStart(2, '0')}`,
        name: `scenario chained stage ${index + 1}`,
        hook: index < 10 ? 'before_send' : 'after_response', effect: 'gate',
        runner: { type: 'script', config: { code: `return { status: 'STEP_${index + 1}' };` } },
      }));
    }
    if (spec.id === 'after-delivery-script') integration.stages = integration.stages.map((stage) => ({ ...stage, schedule: { checkAfterSeconds: [5] } }));
    if (configuredActions.length) integration.actions = configuredActions;
    const stageValidation = integration.stages?.length
      ? await api(ctx.apiBase, ctx.orgToken, 'POST', `/stages/validate?orgId=${ctx.orgId}`, { stages: integration.stages, send: integration.send })
      : null;
    if (stageValidation && stageValidation.ok !== true) throw new Error(`Stage validation failed: ${JSON.stringify(stageValidation.errors || [])}`);
    const created = await api(ctx.apiBase, ctx.orgToken, 'POST', `/outbound-integrations?orgId=${ctx.orgId}`, integration);
    const integrationId = created.id || created._id;
    if (!integrationId) throw new Error('Create response omitted integration id');
    ctx.integrations.push({ id: integrationId, direction: 'OUTBOUND' });
    const stageTests = [];
    for (const stage of integration.stages || []) {
      const result = await api(ctx.apiBase, ctx.orgToken, 'POST', `/stages/test?orgId=${ctx.orgId}`, {
        integrationId, stage, sample: { event: { payload: sourcePayload }, delivery: { request: { body: sourcePayload }, response: { status: 200, body: {} } } },
      });
      if (!result.record || !result.record.outcome) throw new Error(`Stage test returned no recorded outcome for ${stage.id}`);
      stageTests.push({ id: stage.id, outcome: result.record.outcome, status: result.record.status || null });
    }
    if (spec.id === 'dry-run-stage') {
      const dryRun = await api(ctx.apiBase, ctx.orgToken, 'POST', `/stages/test?orgId=${ctx.orgId}`, {
        integrationId, delivery: true, sample: { event: { payload: sourcePayload }, delivery: { request: { body: sourcePayload } } },
      });
      if (dryRun.dryRun !== true || !Array.isArray(dryRun.records) || dryRun.records.length !== integration.stages.length) throw new Error(`Delivery dry-run did not record every configured stage: ${JSON.stringify({ dryRun: dryRun.dryRun, records: dryRun.records?.length })}`);
      const expected = spec.expect.stageOutcomes || [];
      const outcomesMatch = expected.every((item) => dryRun.records.some((record) =>
        (record.stageId || record.stage?.id || record.id) === item.id &&
        String(record.outcome || record.status).toLowerCase() === String(item.outcome).toLowerCase()));
      if (!outcomesMatch) throw new Error(`Delivery dry-run stage outcomes differ from expectation: ${JSON.stringify(dryRun.records.map((record) => ({ id: record.stageId || record.stage?.id || record.id, outcome: record.outcome || record.status })))}`);
      stageTests.push({ dryRunRecords: dryRun.records.length, outcome: dryRun.outcome });
    }
    const event = { eventType, payload: materializePayload(sourcePayload), entityId: `scn-${spec.id}` };
    const eventCount = Math.max(1, Number(spec.expect.eventCount) || 1);
    let queued = null;
    for (let offset = 0; offset < eventCount; offset += 25) {
      const batch = Array.from({ length: Math.min(25, eventCount - offset) }, (_, index) => {
        const sequence = offset + index;
        const payload = eventCount > 1 && event.payload && typeof event.payload === 'object'
          ? { ...event.payload, __scenarioEventSequence: sequence }
          : event.payload;
        return api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { ...event, payload });
      });
      const accepted = await Promise.all(batch);
      queued = accepted[0] || queued;
    }
    const deadline = Date.now() + (spec.timeoutMs || TIMEOUT_MS);
    const expectedStatus = spec.expect.deliveryStatus;
    const expectedTargets = Number(spec.expect.deliveryCount || 0);
    const expectedExecutions = eventCount * (expectedTargets || 1);
    let logEntry; let logEntries = []; let lastListing = null; let lastTargetRows = [];
    while (Date.now() < deadline) {
      const listing = await api(ctx.apiBase, ctx.orgToken, 'GET', `/execution-logs?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
      lastListing = listing;
      const rows = listing.data || listing.logs || [];
      logEntries = rows.filter((row) => String(row.integrationConfigId || row.integrationId) === String(integrationId));
      logEntry = expectedStatus === 'PARTIAL_FAILURE'
        ? (logEntries.find((row) => String(row.status).toUpperCase() === 'SUCCESS') || logEntries[0])
        : logEntries[0];
      lastTargetRows = (await fetch(`${ctx.target.localUrl}/__log`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json())).filter((row) => matchesPath(row.url, pathname));
      const targetCount = lastTargetRows.length;
      const enoughEvidence = spec.expect.targetReceived === false ? true : (expectedTargets ? targetCount >= expectedTargets : targetCount >= eventCount);
      const logsReady = expectedStatus === 'PARTIAL_FAILURE'
        ? logEntries.length >= expectedTargets && logEntries.some((row) => String(row.status).toUpperCase() === 'SUCCESS') && logEntries.some((row) => ['RETRYING', 'FAILED', 'ABANDONED'].includes(String(row.status).toUpperCase()))
        : logEntries.length >= Math.min(expectedExecutions, eventCount) && logEntry && !['PENDING', 'PROCESSING', 'RETRYING'].includes(String(logEntry.status).toUpperCase());
      const attemptsReady = spec.expect.attemptsAtLeast === undefined || Number(logEntry?.attemptCount || logEntry?.attempts?.length || 0) >= spec.expect.attemptsAtLeast;
      if (enoughEvidence && logsReady && attemptsReady) {
        if (spec.expect.targetReceived === false) await new Promise((resolve) => setTimeout(resolve, 1000));
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!logEntry) {
      const expectedPayload = spec.expect.targetPayload ?? event.payload;
      const bodyPreview = lastTargetRows[0]?.body ? redactText(lastTargetRows[0].body.slice(0, 500), [ctx.superToken, ...collectSecretValues(integration)]) : null;
      return { id: spec.id, family: spec.family, expected: spec.expect.deliveryStatus, actual: 'delivery log not observed before timeout', evidence: `request=POST /api/v1/events/push?orgId=${ctx.orgId}; eventId=${queued.eventId || 'accepted'}; integration=${integrationId}; targetRequests=${lastTargetRows.length}; targetBodyPreview=${JSON.stringify(bodyPreview)}; API list rows=${(lastListing?.data || lastListing?.logs || []).length}; orgScopedMatches=${logEntries.length}; timeoutMs=${deadline - started}`, repro: { request: { method: 'POST', path: `/api/v1/events/push?orgId=${ctx.orgId}`, body: safeReproBody({ eventType, payload: event.payload, entityId: event.entityId }, collectSecretValues(integration)) }, expected: `delivery status ${spec.expect.deliveryStatus}; target payload ${JSON.stringify(expectedPayload)}`, actual: `no matching execution log; target requests=${lastTargetRows.length}` }, durationMs: Date.now() - started, pass: false, suspicious: lastTargetRows.length > 0 || Boolean((lastListing?.data || lastListing?.logs || []).length) };
    }
    const status = String(logEntry.status || 'UNKNOWN').toUpperCase();
    const isSuccess = ['SUCCESS', 'DELIVERED', 'COMPLETED'].includes(status);
    const attempts = Number(logEntry.attemptCount || logEntry.attempts?.length || 0);
    const attemptsOk = spec.expect.attemptsAtLeast === undefined || attempts >= spec.expect.attemptsAtLeast;
    const logs = await fetch(`${ctx.target.localUrl}/__log`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
    const received = logs.filter((row) => matchesPath(row.url, pathname));
    const hasPartialOutcomes = logEntries.some((row) => ['SUCCESS', 'DELIVERED', 'COMPLETED'].includes(String(row.status).toUpperCase())) && logEntries.some((row) => ['RETRYING', 'FAILED', 'ABANDONED'].includes(String(row.status).toUpperCase()));
    const wanted = expectedStatus === 'FAILED' ? !isSuccess : expectedStatus === 'SUCCESS' ? isSuccess : expectedStatus === 'PARTIAL_FAILURE' ? hasPartialOutcomes : received.length > 0;
    const trace = logEntry._id || logEntry.id || logEntry.traceId;
    let traceResult = null;
    if (trace) traceResult = await api(ctx.apiBase, ctx.orgToken, 'GET', `/logs/${encodeURIComponent(trace)}/trace?orgId=${ctx.orgId}`).catch((error) => ({ traceReadError: error.message }));
    const deferredStages = (integration.stages || []).filter((stage) => stage.hook === 'after_delivery' || stage.hook === 'on_failure');
    let stageDelivery = null;
    if (deferredStages.length && trace) {
      const stageDeadline = Date.now() + DEFERRED_STAGE_TIMEOUT_MS;
      while (Date.now() < stageDeadline) {
        stageDelivery = await api(ctx.apiBase, ctx.orgToken, 'GET', `/stages/deliveries/${encodeURIComponent(trace)}?orgId=${ctx.orgId}`).catch(() => null);
        const runs = stageDelivery?.runs || [];
        if (deferredStages.every((stage) => runs.some((run) => (run.stageId || run.stage?.id) === stage.id))) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    let parity = null;
    let parityOk = false;
    if (/^[a-fA-F0-9]{24}$/.test(String(integrationId))) {
      const parityTimeout = expectedExecutions > 20 ? 30_000 : 15_000;
      const parityDeadline = Date.now() + parityTimeout;
      while (Date.now() < parityDeadline) {
        parity = { mongo: mongoIntegrationRows(ctx.orgId, integrationId), clickhouse: await clickhouseIntegrationRows(ctx.clickhouse, ctx.orgId, integrationId).catch(() => null) };
        const chMap = new Map((parity.clickhouse || []).map((row) => [row.id, row]));
        parityOk = Boolean(
          parity.mongo?.length &&
          parity.clickhouse?.length &&
          parity.mongo.length === parity.clickhouse.length &&
          parity.mongo.every((row) => chMap.get(row.id)?.count === 1 && chMap.get(row.id)?.status === row.status)
        );
        if (parityOk) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    const countOk = (spec.expect.deliveryCount === undefined || received.length === spec.expect.deliveryCount) && (spec.expect.eventCount === undefined || received.length === spec.expect.eventCount);
    const idempotencyKeys = received.map((row) => row.headers?.['idempotency-key']).filter(Boolean);
    const idempotencyKeyOk = !spec.expect.idempotencyKeyStable || idempotencyKeys.length === received.length && new Set(idempotencyKeys).size === 1;
    const bodySize = Number(received[0]?.bodyBytes || 0);
    const bodySizeOk = spec.expect.targetBodyBytesAtLeast === undefined || bodySize >= spec.expect.targetBodyBytesAtLeast;
    let expectedPayload = spec.expect.targetPayload;
    if (expectedPayload === undefined && spec.steps[0].rawJson !== undefined) {
      try { expectedPayload = JSON.parse(spec.steps[0].rawJson); } catch { expectedPayload = undefined; }
    }
    if (expectedPayload === undefined && integration.transformationMode === 'SCRIPT' && typeof integration.transformation?.script === 'string') {
      if (spec.id === 'five-mb-log-bounds') expectedPayload = { payload: 'x'.repeat(5 * 1024 * 1024) };
    }
    if (expectedPayload === undefined && !integration.transformation && integration.transformationMode !== 'SCRIPT') expectedPayload = event.payload;
    let payloadOk = spec.expect.targetReceived === false ? received.length === 0 : false;
    let payloadSequences = [];
    if (spec.expect.targetReceived !== false && expectedPayload !== undefined && received[0]) {
      try {
        const expected = materializePayload(expectedPayload);
        payloadOk = received.every((row) => {
          const actual = JSON.parse(row.body);
          if (eventCount > 1) {
            const sequence = actual?.__scenarioEventSequence;
            if (!Number.isInteger(sequence) || sequence < 0 || sequence >= eventCount) return false;
            payloadSequences.push(sequence);
            return equalJson(actual, { ...expected, __scenarioEventSequence: sequence });
          }
          return equalJson(actual, expected) || row.payloadHash === canonicalHash(expected);
        });
      } catch { payloadOk = false; }
      if (eventCount > 1 && new Set(payloadSequences).size !== received.length) payloadOk = false;
      if (!payloadOk && eventCount === 1 && received[0].payloadHash) payloadOk = received[0].payloadHash === canonicalHash(materializePayload(expectedPayload));
    }
    const scenarioSecrets = [...new Set(collectSecretValues(spec.config.integration || {}).concat(collectSecretValues(spec.steps[0] || {})))];
    const traceStatus = ['FAILED', 'ABANDONED'].includes(status) ? 'FAILED' : status;
    const inlineStageOutcomes = (spec.expect.stageOutcomes || []).filter((expected) => expected.hook !== 'after_delivery' && expected.hook !== 'on_failure');
    const traceExpectations = {
      // The trace projection intentionally groups exhausted and non-retryable
      // terminal errors as FAILED, while execution-log rows retain ABANDONED.
      fields: { 'delivery.integrationId': String(integrationId), 'delivery.status': traceStatus, 'delivery.eventName': eventType, 'delivery.direction': 'OUTBOUND' },
      mustNotContain: [ctx.superToken, ...scenarioSecrets],
      stageOutcomes: inlineStageOutcomes,
    };
    let traceCheck = traceResult && !traceResult.traceReadError
      ? assertTrace(traceResult, traceExpectations)
      : { ok: false, errors: [traceResult?.traceReadError || 'trace id is missing'] };
    // The delivery log can become listable just before its inline stage
    // projection is copied into stageSummary. Wait for that projection so a
    // fast trace read is not mistaken for a missing after_response outcome.
    if (trace && inlineStageOutcomes.length) {
      const stageTraceDeadline = Date.now() + INLINE_STAGE_TRACE_TIMEOUT_MS;
      while (!traceCheck.ok && traceCheck.errors.some((error) => error.startsWith('trace has no matching stage outcome')) && Date.now() < stageTraceDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        traceResult = await api(ctx.apiBase, ctx.orgToken, 'GET', `/logs/${encodeURIComponent(trace)}/trace?orgId=${ctx.orgId}`).catch((error) => ({ traceReadError: error.message }));
        traceCheck = traceResult && !traceResult.traceReadError
          ? assertTrace(traceResult, traceExpectations)
          : { ok: false, errors: [traceResult?.traceReadError || 'trace id is missing'] };
      }
    }
    if (deferredStages.length) {
      const runs = stageDelivery?.runs || [];
      for (const expected of spec.expect.stageOutcomes || []) {
        if (expected.hook !== 'after_delivery' && expected.hook !== 'on_failure') continue;
        const run = runs.find((item) => (item.stageId || item.stage?.id) === expected.id);
        if (!run || expected.outcome && String(run.outcome || run.status).toLowerCase() !== expected.outcome.toLowerCase()) {
          traceCheck.ok = false;
          traceCheck.errors.push(`deferred stage ${expected.id} outcome was not recorded as ${expected.outcome || 'executed'}`);
        }
      }
    }
    const parityRequired = Boolean(logEntry) && !String(expectedStatus || '').startsWith('REJECTED_');
    const storageEvidence = spec.expect.targetBodyBytesAtLeast ? mongoLogStorageEvidence(ctx.orgId, integrationId) : [];
    let secretStorageOk = true;
    if (scenarioSecrets.length) {
      const leakedMongo = mongoIntegrationContainsSecret(ctx.orgId, integrationId, scenarioSecrets);
      const leakedClickHouse = await clickhouseIntegrationContainsSecret(ctx.clickhouse, ctx.orgId, integrationId, scenarioSecrets);
      secretStorageOk = !leakedMongo && !leakedClickHouse;
    }
    const observedOrder = received.map((row) => new URL(row.url, 'http://target').pathname.split('/').at(-1));
    const orderOk = spec.expect.order === undefined || isDeepStrictEqual(observedOrder, spec.expect.order);
    const targetReceivedOk = spec.expect.targetReceived === false ? received.length === 0 : received.length > 0;
    const boundedStorage = !spec.expect.targetBodyBytesAtLeast || storageEvidence.length > 0 && storageEvidence.every((row) => row.bsonBytes < 1024 * 1024 && Object.values(row.fields).some((field) => field.truncationMarker || field.explicitTruncated));
    const pass = wanted && countOk && idempotencyKeyOk && payloadOk && attemptsOk && orderOk && bodySizeOk && targetReceivedOk && traceCheck.ok && secretStorageOk && (!parityRequired || parityOk) && boundedStorage;
    const knownSecrets = [ctx.superToken, ...Object.values(integration.outgoingAuthConfig || {}).filter((value) => typeof value === 'string')];
    const chaosBasePass = wanted && countOk && idempotencyKeyOk && payloadOk && attemptsOk && orderOk && bodySizeOk && targetReceivedOk;
    return { id: spec.id, family: spec.family, expected: expectedStatus || 'delivery recorded', actual: status, evidence: `integration=${integrationId}; delivery=${trace || 'unknown'}; attempts=${attempts}; targetRequests=${received.length}; idempotencyKey=${idempotencyKeyOk ? 'stable' : 'missing or changed'}; targetBodyBytes=${bodySize}; order=${orderOk ? 'matched' : observedOrder.join(',')}; logRows=${logEntries.length}; targetPayload=${spec.expect.targetReceived === false ? payloadOk ? 'absent as expected' : 'unexpected request' : expectedPayload === undefined ? 'missing expectation' : payloadOk ? 'matched' : 'mismatch'}; trace=${traceCheck.ok ? 'asserted' : `failed: ${traceCheck.errors.join('; ')}`}; secretStorage=${secretStorageOk ? 'clean' : 'leak'}; boundedLogStorage=${storageEvidence.length ? `${boundedStorage ? 'PASS' : 'FAIL'} rows=${storageEvidence.length} maxBsonBytes=${Math.max(...storageEvidence.map((row) => row.bsonBytes))} truncationMarker=${storageEvidence.some((row) => Object.values(row.fields).some((field) => field.truncationMarker || field.explicitTruncated))}` : 'unavailable'}; stageTests=${JSON.stringify(stageTests)}; deferredStageRuns=${stageDelivery?.runs?.length || 0}; Mongo/ClickHouse=${parity ? `${parity.mongo?.length ?? 0}/${parity.clickhouse?.length ?? 'unavailable'} with parity=${parityOk}` : 'not sampled'}`, repro: { request: { method: 'POST', path: `/api/v1/events/push?orgId=${ctx.orgId}`, body: safeReproBody(event, knownSecrets) }, expected: expectedStatus, actual: status }, durationMs: Date.now() - started, pass: spec.expect.chaosRequired ? false : pass, chaosBasePass, suspicious: parityRequired && !parityOk || !payloadOk || !idempotencyKeyOk || !traceCheck.ok || !secretStorageOk || (expectedStatus === 'PARTIAL_FAILURE' && !hasPartialOutcomes), logId: trace, integrationId, createdAt: logEntry.createdAt || logEntry.timestamp || null };
  } catch (error) {
    const knownSecrets = [ctx.superToken, 'scenario-inbound-secret', ...Object.values(spec.config.integration?.outgoingAuthConfig || {})];
    const text = redactText(`${error.status || ''} ${error.message}`, knownSecrets);
    const suspicious = /\b500\b|crash|hang|secret|cross.?tenant|data.?loss/i.test(text);
    const rejectedAsExpected = spec.expect.deliveryStatus === `REJECTED_${error.status}`;
    return { id: spec.id, family: spec.family, expected: spec.expect.deliveryStatus || 'scenario completes safely', actual: error.status ? `HTTP ${error.status}` : 'ERROR', evidence: text.slice(0, 500), durationMs: Date.now() - started, pass: rejectedAsExpected, suspicious: suspicious && !rejectedAsExpected, uiExpected: !rejectedAsExpected };
  }
}

async function main() {
  const options = args(process.argv.slice(2));
  if (options.repeat > 1 && !options.dryRun) {
    const remaining = process.argv.slice(2).filter((arg, i, list) => !['--repeat', '--run-number'].includes(arg) && !['--repeat', '--run-number'].includes(list[i - 1]));
    let failed = false;
    for (let run = 1; run <= options.repeat; run++) {
      process.stdout.write(`Scenario repetition ${run}/${options.repeat}\n`);
      const result = spawnSync(process.execPath, [__filename, ...remaining, '--repeat', '1', '--run-number', String(run)], { stdio: 'inherit', env: process.env });
      if (result.error || result.status !== 0) failed = true;
    }
    if (failed) process.exitCode = 1;
    return;
  }
  let specs = loadSpecs();
  if (options.only?.length) {
    const wanted = new Set(options.only);
    specs = specs.filter((s) => wanted.has(s.id));
    const found = new Set(specs.map((s) => s.id));
    const missing = options.only.filter((id) => !found.has(id));
    if (missing.length) throw new Error(`Unknown scenario id(s) in --only: ${missing.join(', ')}`);
  }
  if (options.family) specs = specs.filter((s) => familyNumber(s.family) === String(options.family).padStart(2, '0') || s.family === options.family);
  if (options.ui) {
    for (const spec of specs) spec.ui ||= { kind: 'delivery-or-explicit-unavailable', listRoute: '/logs', detailRoute: '/logs/:id', viewportWidths: [1440, 390] };
  }
  if (!specs.length) throw new Error('No scenarios selected');
  if (options.dryRun) {
    for (const spec of specs) process.stdout.write(`${spec.id}\t${spec.family}\n`);
    process.stdout.write(`Total: ${specs.length} scenarios\n`);
    return;
  }
  if (!options.chaos && specs.some((spec) => spec.expect.chaosRequired)) throw new Error('This selection includes ClickHouse outage scenarios; rerun with --chaos to execute them against icp-qa-clickhouse-1');

  const env = readEnvFile(process.env.BENCH_ENV_FILE);
  const apiBase = env.BENCH_API_URL || env.ICP_API_BASE_URL || 'http://localhost:4788/api/v1';
  assertLocalUrl(apiBase, 'API URL');
  const clickhouseUrl = env.BENCH_CLICKHOUSE_URL || 'http://localhost:4723';
  assertLocalUrl(clickhouseUrl, 'ClickHouse URL');
  const superToken = env.BENCH_SUPER_ADMIN_TOKEN || env.ICP_AUTH_TOKEN || env.SUPER_ADMIN_TOKEN;
  if (!superToken) throw new Error('The secure env file must provide a SUPER_ADMIN JWT as BENCH_SUPER_ADMIN_TOKEN or ICP_AUTH_TOKEN');
  assertProject(env.DOCKER_PROJECT || PROJECT);

  const watchdog = setTimeout(() => { process.stderr.write('Overall scenario watchdog expired\n'); process.exit(2); }, WATCHDOG_MS);
  let target; let orgId; let orgToken; let secondOrgId; let secondOrgToken; const orgIds = []; const integrations = [];
  const startedAt = new Date();
  try {
    target = startTarget();
    await waitForTargetReady(target.localUrl);
    const health = await fetch(new URL('/', apiBase));
    if (!health.ok) throw new Error(`Gateway health check failed: HTTP ${health.status}`);
    const createdOrg = await api(apiBase, superToken, 'POST', '/admin/orgs', { name: `scenario suite ${startedAt.toISOString()}`, code: `SCN_${Date.now()}` });
    orgId = createdOrg.org.orgId;
    orgIds.push(orgId);
    // The target is a private Docker address; the org must allowlist it explicitly, as a real operator would.
    await api(apiBase, superToken, 'PUT', `/admin/orgs/${orgId}`, { internalNetworkAllowlist: [new URL(target.targetUrl).hostname] });
    const impersonated = await api(apiBase, superToken, 'POST', '/auth/impersonate', { orgId, role: 'ORG_ADMIN' });
    orgToken = impersonated.accessToken;
    const createdSecondOrg = await api(apiBase, superToken, 'POST', '/admin/orgs', { name: `scenario isolation ${startedAt.toISOString()}`, code: `SCN2_${Date.now()}` });
    secondOrgId = createdSecondOrg.org.orgId;
    orgIds.push(secondOrgId);
    const secondImpersonated = await api(apiBase, superToken, 'POST', '/auth/impersonate', { orgId: secondOrgId, role: 'ORG_ADMIN' });
    secondOrgToken = secondImpersonated.accessToken;
    await api(apiBase, secondOrgToken, 'POST', '/users', { email: `scenario-${Date.now()}@localhost.invalid`, password: crypto.randomBytes(24).toString('base64url'), name: 'Scenario isolation user', role: 'ORG_USER', orgId: secondOrgId });
    await api(apiBase, orgToken, 'PUT', `/event-sources/${orgId}`, { type: 'http_push', config: {} });
    const ctx = { apiBase, orgId, orgToken, secondOrgId, secondOrgToken, superToken, target, integrations, clickhouse: { url: clickhouseUrl, database: env.CLICKHOUSE_DATABASE || 'integration_gateway', table: env.CLICKHOUSE_LOGS_TABLE || 'delivery_logs', user: env.BENCH_CLICKHOUSE_USER, password: env.BENCH_CLICKHOUSE_PASSWORD } };
    const results = [];
    for (let i = 0; i < specs.length; i += options.concurrency) {
      const batch = specs.slice(i, i + options.concurrency);
      const chaosSpecs = batch.filter((s) => s.expect.chaosRequired && options.chaos);
      const normalSpecs = batch.filter((s) => !chaosSpecs.includes(s));
      const done = await Promise.all(normalSpecs.map((spec) => executeSpec(spec, ctx)));
      results.push(...done);
      for (const r of done) process.stdout.write(`[${results.length}/${specs.length}] ${r.id} ${r.pass ? 'PASS' : r.suspicious ? 'BUG-SUSPECT' : 'FAIL'}\n`);
      for (const spec of chaosSpecs) {
        const container = stopClickHouse();
        let result;
        try { result = await executeSpec(spec, { ...ctx, chaos: true }); }
        finally { restoreClickHouse(container); }
        if (result.logId) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          let mongo = null; let clickhouse = null;
          const parityDeadline = Date.now() + 30_000;
          while (Date.now() < parityDeadline) {
            mongo = mongoIntegrationRows(ctx.orgId, result.integrationId);
            clickhouse = await clickhouseIntegrationRows(ctx.clickhouse, ctx.orgId, result.integrationId).catch(() => null);
            if (mongo?.length && clickhouse?.length) break;
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          const byId = new Map((clickhouse || []).map((row) => [row.id, row]));
          const recovered = Boolean(mongo?.length && mongo.length === clickhouse?.length && mongo.every((row) => byId.get(row.id)?.count === 1 && byId.get(row.id)?.status === row.status));
          const trace = await api(ctx.apiBase, ctx.orgToken, 'GET', `/logs/${encodeURIComponent(result.logId)}/trace?orgId=${ctx.orgId}`).catch(() => null);
          const traceOk = Boolean(trace && assertTrace(trace, { fields: { 'delivery.integrationId': String(result.integrationId) } }).ok);
          result.evidence += `; after recovery Mongo/ClickHouse=${mongo?.length ?? 0}/${clickhouse?.length ?? 'unavailable'} parity=${recovered}`;
          result.evidence += `; post-recovery trace=${traceOk ? 'asserted' : 'unavailable or malformed'}`;
          result.pass = Boolean(result.chaosBasePass && recovered && traceOk);
          result.suspicious = !recovered || !traceOk;
        }
        results.push(result);
      }
    }
    const report = buildReport(results);
    const date = new Date().toISOString().slice(0, 10);
    const outDir = path.join(ROOT, 'docs/benchmarks/scenario-results', date, options.runNumber ? `repeat-${String(options.runNumber).padStart(2, '0')}` : '');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ generatedAt: new Date().toISOString(), orgId, counts: { total: results.length, pass: report.rows.filter((r) => r.classification === 'PASS').length, fail: report.rows.filter((r) => r.classification === 'FAIL').length, bugSuspect: report.rows.filter((r) => r.classification === 'BUG-SUSPECT').length }, results: report.rows }, null, 2) + '\n');
    fs.writeFileSync(path.join(outDir, 'report.md'), report.markdown);
    fs.writeFileSync(path.join(outDir, 'defects.md'), buildDefects(report.rows));
    if (options.ui) {
      orgToken = (await api(apiBase, superToken, 'POST', '/auth/impersonate', { orgId, role: 'ORG_ADMIN' })).accessToken;
      const uiRun = spawnSync(process.execPath, [path.join(__dirname, 'ui/check.js'), '--results', outDir], {
        encoding: 'utf8', timeout: 20 * 60_000,
        env: { ...process.env, SCENARIO_UI_API_BASE: apiBase, SCENARIO_UI_ORG_TOKEN: orgToken, SCENARIO_UI_ORG_ID: String(orgId) },
      });
      if (uiRun.stdout) process.stdout.write(uiRun.stdout);
      if (uiRun.stderr) process.stderr.write(uiRun.stderr);
      if (uiRun.error) process.stderr.write(`UI checks stopped: ${uiRun.error.message}\n`);
      if (uiRun.status !== 0) throw new Error(`UI checks failed${uiRun.status === null ? '' : ` (exit ${uiRun.status})`}`);
    }
    process.stdout.write(`Wrote ${path.relative(ROOT, outDir)} (${results.length} scenarios)\n`);
  } finally {
    clearTimeout(watchdog);
    if (orgIds.length) {
      if (orgToken) {
        for (const integration of integrations) await api(apiBase, orgToken, 'DELETE', `/${integration.direction === 'INBOUND' ? 'inbound-integrations' : 'outbound-integrations'}/${encodeURIComponent(integration.id)}?orgId=${orgId}`).catch(() => {});
        await api(apiBase, orgToken, 'DELETE', `/event-sources/${orgId}`).catch(() => {});
      }
      for (const cleanupOrgId of orgIds) await api(apiBase, superToken, 'DELETE', `/admin/orgs/${cleanupOrgId}?force=true`).catch(() => {});
    }
    if (target) stopTarget();
  }
}

if (require.main === module) main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
module.exports = { args, readEnvFile, executeSpec, main, DEFERRED_STAGE_TIMEOUT_MS, INLINE_STAGE_TRACE_TIMEOUT_MS, REMINDER_DUE_BUFFER_MS, reminderAppointmentTime };
