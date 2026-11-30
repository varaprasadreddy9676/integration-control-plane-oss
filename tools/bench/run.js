#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { loadProfile } = require('./profiles');
const { validateSafety } = require('./safety');
const { percentiles, completionMetrics, checkParity, classifyLimiter, openLoopSchedule, assertSyntheticOrg } = require('./metrics');

const ROOT = path.resolve(__dirname, '../..');
const PROFILES = ['xs', 's', 'm', 'l'];
const SCENARIOS = ['inbound', 'outbound', 'faulty-target', 'clickhouse-lag', 'read-latency', 'soak'];
const LEVELS = { inbound: [10, 50, 100, 200], outbound: [50, 200, 500, 1000], 'faulty-target': [50, 200, 500, 1000], 'clickhouse-lag': [50, 200, 500, 1000], 'read-latency': [10000, 100000], soak: [1] };
const VERSION = '0.1.0';

function args(argv) {
  const result = { profile: null, scenario: null, smoke: false, dryRun: false, big: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--smoke') result.smoke = true;
    else if (arg === '--dry-run') result.dryRun = true;
    else if (arg === '--big') result.big = true;
    else if (arg === '--profile' || arg === '--scenario' || arg === '--env-file') result[arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i];
    else if (arg === '--help' || arg === '-h') result.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return result;
}
function splitCommand(str) {
  return str.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((s) => s.replace(/^['"]|['"]$/g, '')) || [];
}
function composeArgs(envFile) {
  if (process.env.BENCH_COMPOSE) {
    const tokens = splitCommand(process.env.BENCH_COMPOSE);
    validateComposePrefix(tokens);
    return tokens;
  }
  if (!envFile) throw new Error('Pass --env-file <path> or BENCH_ENV_FILE; the harness never reads .env itself.');
  const full = path.resolve(envFile);
  if (full === path.join(ROOT, '.env')) throw new Error('The repository .env is never accepted; supply a dedicated benchmark env file.');
  if (!fs.existsSync(full)) throw new Error(`Compose env file not found: ${full}`);
  return ['compose', '-p', 'icp-qa', '--env-file', full, '-f', 'docker-compose.yml', '-f', 'docker-compose.clickhouse.yml', '--profile', 'clickhouse'];
}
function validateComposePrefix(tokens) {
  const projectIndex = tokens.findIndex((v) => v === '-p' || v === '--project-name');
  const projectEquals = tokens.find((v) => v.startsWith('--project-name='));
  const project = projectEquals ? projectEquals.split('=').slice(1).join('=') : projectIndex >= 0 ? tokens[projectIndex + 1] : null;
  if (project !== 'icp-qa') throw new Error('BENCH_COMPOSE must explicitly select compose project icp-qa');
  const envIndex = tokens.indexOf('--env-file');
  const inlineEnv = tokens.find((v) => v.startsWith('--env-file='));
  const envFile = inlineEnv ? inlineEnv.slice('--env-file='.length) : envIndex >= 0 ? tokens[envIndex + 1] : null;
  if (!envFile) throw new Error('BENCH_COMPOSE must pass a dedicated --env-file; implicit .env loading is forbidden');
  if (path.resolve(envFile) === path.join(ROOT, '.env')) throw new Error('The repository .env is never accepted; supply a dedicated benchmark env file.');
}
function run(command, argv, options = {}) {
  return execFileSync(command, argv, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
}
function docker(argsList, options) { return run('docker', argsList, options); }
function compose(prefix, argsList, options) {
  const normalized = prefix[0] === 'docker' ? prefix.slice(1) : prefix;
  return docker([...normalized, ...argsList], options);
}
function memoryBytes(value) {
  const m = /^(\d+)(m|g)$/i.exec(value);
  return Number(m[1]) * (m[2].toLowerCase() === 'g' ? 1024 ** 3 : 1024 ** 2);
}
function parseStats(output, limits) {
  const values = output.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const parsed = {};
  for (const item of values) {
    const service = item.Service || item.Name?.replace(/^icp-qa-/, '').replace(/-1$/, '') || 'unknown';
    const cpu = Number(String(item.CPUPerc || '0').replace('%', ''));
    const [used, total] = String(item.MemUsage || '0B / 0B').split('/').map((v) => parseBytes(v.trim()));
    const limit = limits[service];
    parsed[service] ||= { cpuSamples: [], memorySamplesMB: [], cpuPeakPercentOfLimit: 0, memoryPeakPercentOfLimit: 0 };
    parsed[service].cpuSamples.push(cpu);
    parsed[service].memorySamplesMB.push(used / 1024 ** 2);
    if (limit) {
      parsed[service].cpuPeakPercentOfLimit = Math.max(parsed[service].cpuPeakPercentOfLimit, cpu / (limit.cpus * 100) * 100);
      parsed[service].memoryPeakPercentOfLimit = Math.max(parsed[service].memoryPeakPercentOfLimit, (used / memoryBytes(limit.memory)) * 100);
    }
    parsed[service].memoryLimitMB = total / 1024 ** 2;
  }
  for (const item of Object.values(parsed)) {
    item.cpuAvgPercent = avg(item.cpuSamples);
    item.cpuPeakPercent = Math.max(0, ...item.cpuSamples);
    item.memoryAvgMB = avg(item.memorySamplesMB);
    item.memoryPeakMB = Math.max(0, ...item.memorySamplesMB);
    delete item.cpuSamples; delete item.memorySamplesMB;
  }
  return parsed;
}
function parseBytes(v) {
  const m = /([\d.]+)\s*([KMG]i?B|B)/i.exec(v);
  if (!m) return 0;
  const unit = m[2].toUpperCase();
  const power = unit.startsWith('G') ? 3 : unit.startsWith('M') ? 2 : unit.startsWith('K') ? 1 : 0;
  return Number(m[1]) * 1024 ** power;
}
const avg = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function safeFetch(url, options = {}, retries = 2) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetch(url, options);
    } catch (error) {
      const code = error?.cause?.code || error?.code;
      const msg = `${error?.message || ''} ${error?.cause?.message || ''}`;
      const transient = code === 'UND_ERR_SOCKET' || code === 'ECONNRESET' || /other side closed|socket/i.test(msg);
      if (!transient || attempt >= retries) throw error;
      await sleep(100 * (attempt + 1));
    }
  }
}
async function httpRequest(url, options = {}) {
  const started = performance.now();
  const response = await safeFetch(url, options);
  const text = await response.text();
  return { status: response.status, elapsedMs: performance.now() - started, text };
}
function dockerResourceIds(prefix) {
  const ids = compose(prefix, ['ps', '-q', 'backend', 'mongodb', 'clickhouse']).trim().split(/\s+/).filter(Boolean);
  if (!ids.length) throw new Error('No project containers found. Confirm the icp-qa stack is already running.');
  const allowed = [];
  for (const id of ids) {
    const meta = JSON.parse(docker(['inspect', '--format', '{{json .Config.Labels}}', id]));
    if (meta['com.docker.compose.project'] !== 'icp-qa') throw new Error('Refusing to touch a container outside compose project icp-qa');
    const service = meta['com.docker.compose.service'];
    if (!['backend', 'mongodb', 'clickhouse'].includes(service)) throw new Error(`Unexpected compose service: ${service}`);
    allowed.push({ id, service });
  }
  return allowed;
}
function applyProfile(ids, profile) {
  for (const { id, service } of ids) {
    const limit = profile[service];
    if (!limit) continue;
    docker(['update', '--cpus', String(limit.cpus), '--memory', limit.memory, '--memory-swap', limit.memory, id]);
  }
}
function sampleContainerStats(resources, profile) {
  const stats = docker(['stats', '--no-stream', '--format', '{{json .}}', ...resources.map((x) => x.id)]);
  const mapped = stats.trim().split('\n').filter(Boolean).map((line) => {
    const row = JSON.parse(line); const found = resources.find((r) => r.id.startsWith(row.ID) || row.ID.startsWith(r.id));
    return JSON.stringify({ ...row, Service: found?.service });
  }).join('\n');
  return parseStats(mapped, profile);
}
function aggregateResourceSamples(samples) {
  const result = {};
  for (const sample of samples) for (const [service, row] of Object.entries(sample)) {
    const target = result[service] ||= { cpu: [], memory: [], cpuPeakPercentOfLimit: 0, memoryPeakPercentOfLimit: 0 };
    target.cpu.push(row.cpuAvgPercent); target.memory.push(row.memoryAvgMB);
    target.cpuPeakPercentOfLimit = Math.max(target.cpuPeakPercentOfLimit, row.cpuPeakPercentOfLimit);
    target.memoryPeakPercentOfLimit = Math.max(target.memoryPeakPercentOfLimit, row.memoryPeakPercentOfLimit);
  }
  for (const row of Object.values(result)) {
    row.cpuAvgPercent = avg(row.cpu); row.cpuPeakPercent = Math.max(0, ...row.cpu);
    row.memoryAvgMB = avg(row.memory); row.memoryPeakMB = Math.max(0, ...row.memory);
    row.sampleCount = row.cpu.length; delete row.cpu; delete row.memory;
  }
  return result;
}
let mongoClientContainer = null;
function runMongo(prefix, script) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      if (mongoClientContainer) {
        return docker(['exec', mongoClientContainer, 'mongosh', 'mongodb://mongodb:27017/integration_gateway', '--quiet', '--eval', script]).trim();
      }
      return compose(prefix, ['exec', '-T', 'mongodb', 'mongosh', 'integration_gateway', '--quiet', '--eval', script]).trim();
    } catch (error) {
      const msg = `${error?.message || ''} ${error?.stderr || ''}`;
      if (attempt >= 5 || !/ECONNREFUSED|ECONNRESET|socket|MongoNetworkError|not primary/i.test(msg)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
}
function collectMongoOpcounters(prefix) {
  const script = 'const o=db.getSiblingDB("admin").serverStatus().opcounters; print(JSON.stringify(o))';
  return JSON.parse(runMongo(prefix, script));
}
async function collectClickHouse() {
  const query = 'SELECT sumIf(rows, active) AS rows, countIf(active) AS active_parts FROM system.parts WHERE database = \'integration_gateway\' AND table = \'delivery_logs\' FORMAT JSONEachRow';
  try {
    const output = (await queryClickHouse(query)).trim();
    return output ? JSON.parse(output) : { rows: 0, active_parts: 0 };
  } catch (error) {
    return { rows: null, active_parts: null, error: error.message };
  }
}
async function collectLogCounts(prefix, orgId) {
  const id = Number(orgId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('BENCH_ORG_ID must be a positive integer');
  const mongoScript = `print(JSON.stringify({executionLogs:db.getSiblingDB("integration_gateway").execution_logs.countDocuments({orgId:${id}})}))`;
  const mongo = JSON.parse(runMongo(prefix, mongoScript));
  const query = `SELECT uniqExact(id) AS deliveryLogs FROM integration_gateway.delivery_logs WHERE org_id = ${id} FORMAT JSONEachRow`;
  try {
    const output = (await queryClickHouse(query)).trim();
    return { executionLogs: mongo.executionLogs, deliveryLogs: output ? Number(JSON.parse(output).deliveryLogs) : 0 };
  } catch (error) {
    return { executionLogs: mongo.executionLogs, deliveryLogs: null, clickhouseError: error.message };
  }
}
async function sampleHealth(baseUrl) {
  try {
    const result = await httpRequest(`${baseUrl}/health`);
    const json = JSON.parse(result.text);
    const shipper = json.logShipper || json.dependencies?.logShipper || {};
    return { lagSeconds: shipper.lagSeconds ?? null, written: shipper.written ?? null, failed: shipper.failed ?? null, skipped: shipper.skipped ?? null, mode: shipper.mode ?? null };
  } catch { return null; }
}
function resetLimits(ids) {
  const failures = [];
  for (const { id } of ids) {
    try { docker(['update', '--cpus', '0', '--memory', '0', '--memory-swap', '0', id]); }
    catch (error) { failures.push(error.message); }
  }
  if (failures.length) throw new Error(`Failed to reset one or more icp-qa container limits: ${failures.join('; ')}`);
}
async function captureFingerprint(prefix, profile) {
  const inspect = docker(['inspect', ...dockerResourceIds(prefix).map((c) => c.id)]).trim();
  const containers = JSON.parse(inspect);
  const host = {};
  if (process.platform === 'darwin') {
    try { host.cpuModel = run('sysctl', ['-n', 'machdep.cpu.brand_string']).trim(); } catch {}
    try { host.cores = Number(run('sysctl', ['-n', 'hw.ncpu']).trim()); } catch {}
    try { host.ramBytes = Number(run('sysctl', ['-n', 'hw.memsize']).trim()); } catch {}
  } else {
    host.cpuModel = os.cpus()[0]?.model || 'unknown'; host.cores = os.cpus().length; host.ramBytes = os.totalmem();
  }
  const info = JSON.parse(docker(['info', '--format', '{{json .}}']));
  let backendNode = null; let mongoVersion = null; let clickhouseVersion = null;
  try { backendNode = compose(prefix, ['exec', '-T', 'backend', 'node', '--version']).trim(); } catch {}
  try { mongoVersion = runMongo(prefix, 'print(db.version())'); } catch {}
  try { clickhouseVersion = (await queryClickHouse('SELECT version() FORMAT TabSeparated')).trim(); } catch {}
  return {
    date: new Date().toISOString(), gitSha: run('git', ['rev-parse', 'HEAD']).trim(), host,
    dockerVm: { cpus: info.NCPU, memoryBytes: info.MemTotal },
    images: containers.map((c) => ({ service: c.Config.Labels['com.docker.compose.service'], image: c.Config.Image, imageId: c.Image, digests: c.Image ? docker(['image', 'inspect', '--format', '{{json .RepoDigests}}', c.Image]).trim() : null })),
    versions: { node: backendNode || process.version, mongo: mongoVersion, clickhouse: clickhouseVersion }, profileLimits: profile,
    harnessVersion: VERSION,
  };
}

async function runStep({ baseUrl, apiKey, orgId, scenario, step, seconds, targetUrl }) {
  if (scenario !== 'inbound' && scenario !== 'read-latency') return runOpenLoopEvents({ baseUrl, apiKey, orgId, scenario, step, seconds });
  const samples = []; const errors = { count: 0 }; let sent = 0; let succeeded = 0;
  const controller = new AbortController();
  const deadline = Date.now() + seconds * 1000;
  let nextAt = Date.now();
  const offeredRate = scenario === 'inbound' ? null : step;
  const workers = scenario === 'inbound' ? step : Math.min(step, 200);
  async function one() {
    while (Date.now() < deadline) {
      if (scenario !== 'inbound') {
        const gap = 1000 / offeredRate;
        const waitFor = nextAt - Date.now(); nextAt = Math.max(nextAt, Date.now()) + gap;
        if (waitFor > 0) await sleep(waitFor);
        if (Date.now() >= deadline) break;
      }
      const payload = JSON.stringify({ benchId: `bench-${Date.now()}-${sent}`, eventType: 'BENCHMARK_EVENT', payload: { id: `bench-${Date.now()}-${sent}`, timestamp: new Date().toISOString() } });
      const url = scenario === 'inbound'
        ? `${baseUrl}/api/v1/public/integrations/BENCHMARK_INBOUND?orgId=${encodeURIComponent(orgId)}`
        : scenario === 'read-latency'
          ? `${baseUrl}/api/v1/logs/stats/summary?orgId=${encodeURIComponent(orgId)}&hoursBack=24`
          : `${baseUrl}/api/v1/events/push?orgId=${encodeURIComponent(orgId)}`;
      sent += 1;
      try {
        const requestStarted = performance.now();
        const response = await fetch(url, { method: scenario === 'read-latency' ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(apiKey ? { 'x-api-key': apiKey } : {}) }, body: scenario === 'read-latency' ? undefined : payload, signal: controller.signal });
        await response.arrayBuffer(); samples.push(performance.now() - requestStarted);
        if (response.ok) succeeded += 1; else errors.count += 1;
      } catch { errors.count += 1; }
    }
  }
  await Promise.all(Array.from({ length: workers }, one));
  return { step, metrics: { offeredRate: scenario === 'inbound' ? sent / seconds : offeredRate, concurrency: scenario === 'inbound' ? step : undefined, achievedRate: succeeded / seconds, sentCount: sent, successCount: succeeded, errorCount: errors.count, errorRate: sent ? errors.count / sent : 0, latencyMs: percentiles(samples), sampleCount: samples.length, latencyBasis: scenario === 'inbound' ? 'closed-loop request attempt rate and HTTP round trip' : scenario === 'read-latency' ? 'summary API request round trip; trace reads require a known delivery id' : 'event enqueue acknowledgement only; delivery completion is not measured' } };
}

async function runOpenLoopEvents({ baseUrl, apiKey, orgId, scenario, step, seconds }) {
  const startedAt = Date.now();
  const durationMs = seconds * 1000;
  const schedule = openLoopSchedule({ rate: step, durationMs, startedAt });
  const sent = [];
  const acceptedIds = [];
  const samples = [];
  const completions = [];
  const pending = new Set();
  for (const slot of schedule.planned) {
    const waitMs = slot.intendedAt - Date.now();
    if (waitMs > 0) await sleep(waitMs);
    const id = `bench-${process.pid}-${startedAt}-${slot.index}-${crypto.randomUUID()}`;
    const record = { id, intendedAt: new Date(slot.intendedAt).toISOString(), actualAt: new Date().toISOString(), driftMs: Date.now() - slot.intendedAt };
    sent.push(record);
    const task = (async () => {
      const begin = performance.now();
      try {
        const response = await fetch(`${baseUrl}/api/v1/events/push?orgId=${encodeURIComponent(orgId)}`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({ eventType: scenario === 'faulty-target' ? 'BENCHMARK_FLAKY' : scenario === 'clickhouse-lag' ? 'BENCHMARK_SLOW' : 'BENCHMARK_OK', payload: { id, timestamp: record.actualAt } }),
        });
        const body = await response.json().catch(() => ({}));
        samples.push(performance.now() - begin);
        completions.push({ id, status: response.status, eventId: body.eventId || null });
        if (response.status === 202) { acceptedIds.push(body.eventId); record.eventId = body.eventId || null; record.accepted = true; }
        else record.accepted = false;
      } catch (error) { completions.push({ id, status: 0, error: error.message }); }
    })();
    pending.add(task);
    task.finally(() => pending.delete(task));
  }
  const loadStoppedAt = Date.now();
  await Promise.all([...pending]);
  const acceptedByPayloadId = completions.filter((row) => row.status === 202).map((row) => row.id);
  return {
    step, sent, loadStoppedAt, acceptedIds, acceptedPayloadIds: acceptedByPayloadId, acknowledgements: completions,
    metrics: {
      offeredRate: step, achievedRate: acceptedByPayloadId.length / seconds,
      sentCount: sent.length, successCount: acceptedByPayloadId.length,
      errorCount: sent.length - acceptedByPayloadId.length,
      errorRate: sent.length ? 1 - acceptedByPayloadId.length / sent.length : 0,
      latencyMs: percentiles(samples), sampleCount: samples.length,
      scheduledDriftMs: percentiles(sent.map((row) => row.driftMs)),
      latencyBasis: 'event enqueue acknowledgement; completion is measured by payload id at the target',
    },
  };
}

function fetchDeliveryLogs(baseUrl, apiToken, apiKey, orgId, payloadIds, since, eventType) {
  return (async () => {
    if (!payloadIds.length) return [];
    const headers = apiToken ? { authorization: `Bearer ${apiToken}` } : { 'x-api-key': apiKey };
    const found = [];
    for (let page = 1; page <= Math.ceil(payloadIds.length / 1000) + 5; page += 1) {
      const query = new URLSearchParams({ eventType, direction: 'OUTBOUND', startDate: since, limit: '1000', page: String(page), orgId: String(orgId) });
      const response = await safeFetch(`${baseUrl}/api/v1/logs?${query}`, { headers });
      if (!response.ok) throw new Error(`Delivery logs API returned HTTP ${response.status}`);
      const body = await response.json();
      const rows = Array.isArray(body) ? body : body.data || body.logs || body.results || [];
      found.push(...rows);
      if (!rows.length || body.pagination?.hasNextPage === false || (body.pagination === undefined && rows.length < 1000)) break;
    }
    return found;
  })();
}
function collectMongoEvents(prefix, orgId, eventIds) {
  if (!eventIds.length) return [];
  const rows = [];
  for (let offset = 0; offset < eventIds.length; offset += 1000) {
    const ids = eventIds.slice(offset, offset + 1000);
    const script = `const ids=${JSON.stringify(ids)}; const rows=db.getSiblingDB("integration_gateway").execution_logs.find({orgId:${Number(orgId)},messageId:{$in:ids}},{messageId:1,eventId:1,status:1,updatedAt:1,completedAt:1,retryAttempts:1,attemptCount:1}).toArray(); print(JSON.stringify(rows.map(x=>({id:x._id.toString(),eventId:x.messageId||String(x.eventId),status:x.status,completedAt:x.completedAt||x.updatedAt,retryAttempts:x.retryAttempts||0,attemptCount:x.attemptCount||0}))))`;
    const output = runMongo(prefix, script);
    if (output) rows.push(...JSON.parse(output));
  }
  return rows;
}
function clickHouseEndpoint() {
  const url = process.env.BENCH_CLICKHOUSE_URL || 'http://localhost:18123';
  validateSafety(url, 'icp-qa');
  const headers = { 'content-type': 'text/plain' };
  if (process.env.BENCH_CLICKHOUSE_USER) headers['X-ClickHouse-User'] = process.env.BENCH_CLICKHOUSE_USER;
  if (process.env.BENCH_CLICKHOUSE_PASSWORD) headers['X-ClickHouse-Key'] = process.env.BENCH_CLICKHOUSE_PASSWORD;
  return { url, headers };
}
async function clickHouseEvents(orgId, eventIds) {
  if (!eventIds.length) return [];
  const { url, headers } = clickHouseEndpoint();
  const rows = [];
  for (let offset = 0; offset < eventIds.length; offset += 1000) {
    const quoted = eventIds.slice(offset, offset + 1000).map((id) => `'${String(id).replace(/'/g, "''")}'`).join(',');
    const query = `SELECT event_id AS id, argMax(status, version) AS status, argMax(updated_at, version) AS completedAt FROM integration_gateway.delivery_logs WHERE org_id = ${Number(orgId)} AND event_id IN (${quoted}) GROUP BY event_id FORMAT JSONEachRow`;
    const response = await fetch('http://localhost:4723/', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: query });
    if (!response.ok) throw new Error(`ClickHouse query returned HTTP ${response.status}`);
    const text = await response.text();
    if (!response.ok) throw new Error(`ClickHouse query returned HTTP ${response.status}: ${text.slice(0, 200)}`);
    if (text.trim()) rows.push(...text.trim().split('\n').map((line) => JSON.parse(line)));
  }
  return rows;
}
async function fetchTargetLog(port) {
  const response = await safeFetch(`http://127.0.0.1:${port}/__log`);
  if (!response.ok) throw new Error(`Mock target log returned HTTP ${response.status}`);
  return (await response.json()).events || [];
}
async function fetchApiJson(baseUrl, apiToken, apiKey, route) {
  const response = await safeFetch(`${baseUrl}${route}`, { headers: apiToken ? { authorization: `Bearer ${apiToken}` } : { 'x-api-key': apiKey } });
  if (!response.ok) throw new Error(`API ${route} returned HTTP ${response.status}`);
  return response.json();
}
async function fetchDlqStats(baseUrl, apiToken, apiKey, integrationId) {
  try { return await fetchApiJson(baseUrl, apiToken, apiKey, `/api/v1/dlq/stats?integrationConfigId=${encodeURIComponent(integrationId || '')}`); }
  catch { return null; }
}
async function waitForCompletion({ baseUrl, apiToken, apiKey, orgId, prefix, port, sent, eventType, timeoutMs = 30000 }) {
  const deadline = Date.now() + timeoutMs;
  const eventIds = sent.filter((row) => row.eventId).map((row) => row.eventId);
  const payloadIds = sent.map((row) => row.id);
  const wantedPayloadIds = new Set(payloadIds.map(String));
  const sinceBase = sent[0]?.intendedAt ? Date.parse(sent[0].intendedAt) : Date.now();
  const since = new Date((Number.isFinite(sinceBase) ? sinceBase : Date.now()) - 2000).toISOString();
  let mongoRows = []; let targetRows = [];
  while (Date.now() < deadline) {
    [mongoRows, targetRows] = await Promise.all([Promise.resolve(collectMongoEvents(prefix, orgId, eventIds)), fetchTargetLog(port)]);
    const terminal = mongoRows.filter((row) => ['success', 'failed', 'abandoned'].includes(String(row.status).toLowerCase()));
    const successful = terminal.filter((row) => String(row.status).toLowerCase() === 'success');
    if (successful.length + terminal.filter((row) => ['failed', 'abandoned'].includes(String(row.status).toLowerCase())).length >= eventIds.length) break;
    await sleep(1000);
  }
  const logRows = await fetchDeliveryLogs(baseUrl, apiToken, apiKey, orgId, payloadIds, since, eventType);
  const terminal = mongoRows.filter((row) => ['success', 'failed', 'abandoned'].includes(String(row.status).toLowerCase()));
  const mongoIdSet = new Set(mongoRows.map((row) => String(row.id || row._id || '')));
  const matchedLogRows = logRows.filter((row) => mongoIdSet.has(String(row.id || row._id || '')) || wantedPayloadIds.has(String(row.requestPayload?.id || row.originalPayload?.id || row.request?.body?.id || '')));
  let clickHouseRows = [];
  let clickHouseError = null;
  const chDeadline = Math.max(deadline, Date.now() + 15000);
  do {
    try {
      clickHouseRows = await clickHouseEvents(orgId, eventIds);
      clickHouseError = null;
      if (clickHouseRows.filter((row) => ['success', 'failed', 'abandoned'].includes(String(row.status).toLowerCase())).length >= terminal.length) break;
    } catch (error) {
      clickHouseError = error.message;
    }
    if (Date.now() >= chDeadline) break;
    await sleep(1000);
  } while (Date.now() < chDeadline);
  const clickHouseTerminal = clickHouseRows.filter((row) => ['success', 'failed', 'abandoned'].includes(String(row.status).toLowerCase()));
  const apiTerminal = matchedLogRows.filter((row) => ['success', 'failed', 'abandoned'].includes(String(row.status).toLowerCase()));
  const counts = { sent: sent.length, accepted: eventIds.length, receivedAtTarget: targetRows.filter((row) => payloadIds.includes(row.id) && row.status === 200).length, executionLogs: terminal.length, clickHouseRows: clickHouseTerminal.length, deliveryLogsApi: apiTerminal.length, duplicates: countDuplicateIds(targetRows.filter((row) => payloadIds.includes(row.id))) + countDuplicateIds(terminal) + countDuplicateIds(clickHouseTerminal) + countDuplicateIds(apiTerminal.map((row) => ({ id: row.id || row.eventId || row.event_id }))) };
  const byEventId = new Map(sent.filter((row) => row.eventId).map((row) => [String(row.eventId), row.id]));
  const correlatedTerminal = terminal.map((row) => ({ ...row, id: byEventId.get(String(row.eventId || row.event_id)) }));
  return { targetRows: targetRows.filter((row) => payloadIds.includes(row.id)), terminal: correlatedTerminal, apiTerminal, clickHouseRows: clickHouseTerminal, ...(clickHouseError ? { clickHouseError } : {}), parity: checkParity(counts), counts };
}
function countDuplicateIds(rows) { const ids = rows.map((row) => String(row.id ?? row.eventId ?? row.event_id)); return ids.length - new Set(ids).size; }

async function waitStableHealth(baseUrl) {
  let stable = 0;
  for (let i = 0; i < 60 && stable < 3; i += 1) {
    try { const r = await httpRequest(`${baseUrl}/health`); stable = r.status === 200 ? stable + 1 : 0; } catch { stable = 0; }
    if (stable < 3) await sleep(1000);
  }
  if (stable < 3) throw new Error('Backend health did not stabilize after applying resource profile.');
}
function readThrottle(resources) {
  const result = {};
  for (const { id, service } of resources) {
    try {
      const content = docker(['exec', id, 'cat', '/sys/fs/cgroup/cpu.stat']);
      const row = Object.fromEntries(content.trim().split('\n').map((line) => line.trim().split(/\s+/)));
      if (row.nr_throttled !== undefined) result[service] = { nr_periods: Number(row.nr_periods || 0), nr_throttled: Number(row.nr_throttled) };
    } catch { result[service] = { readable: false }; }
  }
  return result;
}
function pendingEventCount(prefix, orgId) {
  const script = `print(db.getSiblingDB("integration_gateway").pending_events.countDocuments({orgId:${Number(orgId)},status:{$in:["pending","processing"]}}))`;
  return Number(runMongo(prefix, script));
}
function throttleDelta(samples) {
  const first = samples[0]?.counters || {}; const last = samples[samples.length - 1]?.counters || {};
  return Object.fromEntries(Object.keys(last).map((service) => [service, first[service]?.nr_throttled === undefined || last[service]?.nr_throttled === undefined
    ? { readable: false }
    : { nrPeriods: Number(last[service].nr_periods || 0) - Number(first[service].nr_periods || 0), nrThrottled: Number(last[service].nr_throttled) - Number(first[service].nr_throttled) }]));
}
async function waitForShipperZero(baseUrl, getBacklog, timeoutMs, samples, loadStoppedAt = Date.now(), backlogSamples = []) {
  const deadline = loadStoppedAt + timeoutMs;
  while (Date.now() <= deadline) {
    const [health, backlog] = await Promise.all([sampleHealth(baseUrl), Promise.resolve(getBacklog())]);
    const at = new Date().toISOString();
    if (health) samples.push({ at, ...health });
    backlogSamples.push({ at, pendingEvents: backlog });
    if (health?.lagSeconds !== null && health?.lagSeconds <= 0 && backlog === 0) return Math.max(0, (Date.now() - loadStoppedAt) / 1000);
    await sleep(1000);
  }
  return null;
}
function insertSyntheticRows(prefix, orgId, count) {
  const id = assertSyntheticOrg(orgId);
  const script = `const dbi=db.getSiblingDB("integration_gateway"); const orgId=${id}; if(dbi.organizations.findOne({orgId})) throw new Error("Synthetic org id collides with a real organization"); const c=dbi.execution_logs; if(c.countDocuments({orgId,integrationConfigId:"bench-synthetic"})>0) throw new Error("Synthetic fixture already exists; refusing to append"); const now=new Date(); let inserted=0; let firstId=null; for(let base=0;base<${count};base+=5000){ const n=Math.min(5000,${count}-base); const docs=Array.from({length:n},(_,j)=>{ const i=base+j; return {_id:new ObjectId(),direction:"OUTBOUND",triggerType:"EVENT",integrationConfigId:"bench-synthetic",integrationName:"Synthetic benchmark",eventType:"BENCHMARK_SYNTHETIC",eventId:"bench-synthetic-"+orgId+"-"+i,orgId,status:"SUCCESS",createdAt:new Date(now.getTime()-i),startedAt:new Date(now.getTime()-i),updatedAt:now,request:{body:{payload:{synthetic:true,index:i}}},response:{status:200,body:{ok:true}},steps:[]}; }); if(!firstId && docs.length) firstId=docs[0]._id.toString(); c.insertMany(docs,{ordered:false}); inserted+=docs.length; } print(JSON.stringify({inserted,ids:firstId?[firstId]:[]}))`;
  const output = runMongo(prefix, script);
  return JSON.parse(output);
}
function assertSyntheticSeedable(prefix, orgId) {
  const id = assertSyntheticOrg(orgId);
  const script = `const dbi=db.getSiblingDB("integration_gateway"); print(JSON.stringify({realOrg:!!dbi.organizations.findOne({orgId:${id}}),existing:dbi.execution_logs.countDocuments({orgId:${id},integrationConfigId:"bench-synthetic"})}))`;
  const row = JSON.parse(runMongo(prefix, script));
  if (row.realOrg) throw new Error(`Synthetic org id ${id} collides with a real organization; refusing benchmark.`);
  if (row.existing) throw new Error(`Synthetic org id ${id} already contains benchmark rows; refusing to overwrite them.`);
}
async function queryClickHouse(query) {
  const response = await fetch('http://localhost:4723/', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: query });
  if (!response.ok) throw new Error(`ClickHouse HTTP query returned ${response.status}`);
  return response.text();
}
async function cleanupSynthetic(prefix, orgId) {
  const id = assertSyntheticOrg(orgId);
  const script = `const dbi=db.getSiblingDB("integration_gateway"); if(dbi.organizations.findOne({orgId:${id}})) throw new Error("Synthetic org id now collides with a real organization; refusing cleanup"); const deleted=dbi.execution_logs.deleteMany({orgId:${id},integrationConfigId:"bench-synthetic"}); const remaining=dbi.execution_logs.countDocuments({orgId:${id},integrationConfigId:"bench-synthetic"}); print(JSON.stringify({deletedCount:deleted.deletedCount,remaining}))`;
  const result = JSON.parse(runMongo(prefix, script));
  const clickhouse = await queryClickHouse(`ALTER TABLE integration_gateway.delivery_logs DELETE WHERE org_id = ${id}`);
  const deadline = Date.now() + 60000;
  let clickhouseRows = null;
  while (Date.now() < deadline) {
    clickhouseRows = Number((await queryClickHouse(`SELECT uniqExact(id) FROM integration_gateway.delivery_logs WHERE org_id = ${id} FORMAT TabSeparated`)).trim());
    if (clickhouseRows === 0) break;
    await sleep(1000);
  }
  if (clickhouseRows !== 0) throw new Error(`Synthetic ClickHouse cleanup did not drain: ${clickhouseRows} rows remain for org ${id}`);
  if (result.remaining !== 0) throw new Error(`Synthetic Mongo cleanup left ${result.remaining} rows for org ${id}`);
  return { mongo: result, clickhouse, clickHouseRowsAfterCleanup: clickhouseRows };
}
async function benchmarkReadLatency({ baseUrl, apiKey, adminToken, prefix, size, repeats = 25 }) {
  const orgId = 999999;
  assertSyntheticSeedable(prefix, orgId);
  let cleanupAllowed = false;
  let seeded;
  let result;
  let cleanup;
  try {
    cleanupAllowed = true;
    seeded = insertSyntheticRows(prefix, orgId, size);
    const deadline = Date.now() + Number(process.env.BENCH_SHIPPER_TIMEOUT_MS || 120000);
    let parity = 0;
    while (Date.now() < deadline) {
      const out = await queryClickHouse(`SELECT uniqExact(id) AS n FROM integration_gateway.delivery_logs WHERE org_id = ${orgId} FORMAT TabSeparated`);
      parity = Number(out.trim());
      if (parity >= size) break;
      await sleep(1000);
    }
    if (parity !== size) throw new Error(`ClickHouse shipper parity failed for synthetic org ${orgId}: expected ${size}, got ${parity}`);
    const firstId = seeded.ids[0];
    const apiSamples = { health: [], summary: [], trace: [] };
    const chSamples = { summary: [], trace: [] };
    for (let i = 0; i < repeats; i += 1) {
      for (const [name, route] of [['health', '/health'], ['summary', `/api/v1/logs/stats/summary?hoursBack=24`], ['trace', `/api/v1/logs/${encodeURIComponent(firstId)}/trace`]]) {
        const started = performance.now();
        const summaryRoute = name === 'summary' ? `${route}${route.includes('?') ? '&' : '?'}orgId=${orgId}` : name === 'trace' ? `${route}?orgId=${orgId}` : route;
        const response = await safeFetch(`${baseUrl}${summaryRoute}`, { headers: adminToken ? { authorization: `Bearer ${adminToken}` } : { 'x-api-key': apiKey } });
        if (!response.ok) throw new Error(`Read-latency API ${name} returned HTTP ${response.status}`);
        await response.arrayBuffer(); apiSamples[name].push(performance.now() - started);
      }
      for (const [name, query] of [
        ['summary', `SELECT status, count() FROM (SELECT id, argMax(status, version) status FROM integration_gateway.delivery_logs WHERE org_id=${orgId} GROUP BY id) GROUP BY status FORMAT JSONEachRow`],
        ['trace', `SELECT argMax(status,version) FROM integration_gateway.delivery_logs WHERE org_id=${orgId} AND id='${firstId}' FORMAT TabSeparated`],
      ]) {
        const started = performance.now(); await queryClickHouse(query); chSamples[name].push(performance.now() - started);
      }
    }
    result = { size, seeded: seeded.inserted, clickHouseRows: parity, repeats, apiLatencyMs: Object.fromEntries(Object.entries(apiSamples).map(([k,v]) => [k, { p50: percentiles(v).p50, p95: percentiles(v).p95 }])), clickHouseLatencyMs: Object.fromEntries(Object.entries(chSamples).map(([k,v]) => [k, { p50: percentiles(v).p50, p95: percentiles(v).p95 }])) };
  } finally { if (cleanupAllowed) cleanup = await cleanupSynthetic(prefix, orgId); }
  return { ...result, cleanup };
}

async function main() {
  const opts = args(process.argv.slice(2));
  if (opts.help) { process.stdout.write('node tools/bench/run.js --profile s --scenario inbound [--smoke] [--dry-run] [--env-file path]\n'); return; }
  if (!opts.profile || !opts.scenario) throw new Error('Both --profile and --scenario are required');
  const profiles = opts.profile === 'all' ? PROFILES : [opts.profile];
  const scenarios = opts.scenario === 'all' ? SCENARIOS : [opts.scenario];
  for (const name of profiles) loadProfile(name);
  for (const name of scenarios) if (!SCENARIOS.includes(name)) throw new Error(`Unknown scenario: ${name}`);
  const backendUrl = process.env.BENCH_BACKEND_URL || 'http://localhost:4788';
  const project = process.env.BENCH_PROJECT || 'icp-qa';
  validateSafety(backendUrl, project);
  const envFile = opts.envFile || process.env.BENCH_ENV_FILE;
  const plan = profiles.flatMap((profile) => scenarios.map((scenario) => ({ profile, scenario, steps: scenario === 'read-latency' ? [...LEVELS[scenario], ...(opts.big ? [1000000] : [])] : scenario === 'soak' ? [process.env.BENCH_SUSTAINABLE_RATE ? Number(process.env.BENCH_SUSTAINABLE_RATE) * Number(process.env.BENCH_SOAK_FRACTION || 0.5) : 'fraction of preceding outbound sustainable rate'] : LEVELS[scenario], warmupSeconds: opts.smoke ? 5 : Number(process.env.BENCH_WARMUP_SECONDS || 15), durationSeconds: opts.smoke ? 5 : Number(process.env.BENCH_DURATION_SECONDS || (scenario === 'soak' ? 600 : 30)), cooldownSeconds: opts.smoke ? 5 : Number(process.env.BENCH_COOLDOWN_SECONDS || 10) })));
  if (opts.dryRun) { process.stdout.write(`${JSON.stringify({ safe: true, backendUrl, composeProject: project, plan }, null, 2)}\n`); return; }
  const prefix = composeArgs(envFile);
  const statePath = path.join(__dirname, '.state', 'state.json');
  let provisioned = {}; try { provisioned = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch {}
  let credentials = {}; try { credentials = JSON.parse(fs.readFileSync(path.join(__dirname, '.state', 'credentials.json'), 'utf8')); } catch {}
  const orgIdValue = process.env.BENCH_ORG_ID || provisioned.orgId;
  const apiKey = process.env.BENCH_API_KEY;
  if (!orgIdValue || !apiKey) throw new Error('Set BENCH_ORG_ID and BENCH_API_KEY in the process environment (never .env).');
  const orgId = Number(orgIdValue);
  if (!Number.isSafeInteger(orgId) || orgId <= 0) throw new Error('BENCH_ORG_ID must be a positive safe integer.');
  if (scenarios.includes('read-latency') && !process.env.BENCH_ADMIN_TOKEN) throw new Error('Read-latency requires BENCH_ADMIN_TOKEN to query the reserved synthetic org safely.');
  const outputRoot = process.env.BENCH_OUTPUT_DIR ? path.resolve(ROOT, process.env.BENCH_OUTPUT_DIR) : path.join(ROOT, 'docs', 'benchmarks', 'results', new Date().toISOString().slice(0, 10));
  fs.mkdirSync(outputRoot, { recursive: true });
  let sustainableRate = scenarios.includes('outbound') ? 0 : Number(process.env.BENCH_SUSTAINABLE_RATE || 0);
  for (const item of plan) {
    if (item.scenario === 'soak') {
      const fraction = Number(process.env.BENCH_SOAK_FRACTION || 0.5);
      if (!(fraction > 0 && fraction <= 1)) throw new Error('BENCH_SOAK_FRACTION must be > 0 and <= 1');
      if (!sustainableRate) throw new Error('Soak requires an outbound ramp earlier in this run or BENCH_SUSTAINABLE_RATE.');
      item.steps = [Math.max(1, sustainableRate * fraction)];
    }
    const result = await executeRun({ ...item, backendUrl, project, orgId, apiKey, apiToken: credentials.token, prefix, outputRoot, smoke: opts.smoke, integrationIds: provisioned.integrationIds || {} });
    if (item.scenario === 'outbound') {
      const passing = (result.steps || []).filter((step) => step.completion?.completionRate >= 0.99 && step.dataLossCheck?.pass === true && step.metrics.errorRate < 0.02).map((step) => Number(step.step));
      if (passing.length) sustainableRate = Math.max(sustainableRate, ...passing);
      const statePath = path.join(__dirname, '.state', 'state.json');
      fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
      let state = {}; try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch {}
      state.bestSustainableRate = sustainableRate;
      state.sustainableRateRecordedAt = new Date().toISOString();
      fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    }
  }
}

async function executeRun({ profile: profileName, scenario, steps, warmupSeconds, durationSeconds, cooldownSeconds, backendUrl, project, orgId, apiKey, apiToken, prefix, outputRoot, smoke, integrationIds = {} }) {
  const profile = loadProfile(profileName);
  const resources = dockerResourceIds(prefix);
  const fingerprint = await captureFingerprint(prefix, profile);
  const health = await httpRequest(`${backendUrl}/health`);
  if (health.status >= 500) throw new Error(`Backend health returned HTTP ${health.status}`);
  let healthData = {}; try { healthData = JSON.parse(health.text); } catch {}
  const runResult = { fingerprint: { ...fingerprint, nodeHeapLimitMB: healthData.metrics?.system?.nodeHeapLimitMB ?? null }, profile: profileName, scenario, parameters: { steps, warmupSeconds, durationSeconds, cooldownSeconds, smoke, backendUrl, orgId, logsStore: process.env.BENCH_LOGS_STORE || 'unknown; active read store is not exposed by the API', offeredMode: scenario === 'inbound' ? 'closed-loop concurrency' : scenario === 'read-latency' ? 'fixed-count repeated read probes' : 'open-loop request pacing', mockTarget: scenario === 'faulty-target' ? { errorRate: 0.2, timeoutRate: 0.05, timeoutMs: 1000 } : { errorRate: 0, timeoutRate: 0, latencyMs: 0 } }, steps: [], resources: {}, createdAt: new Date().toISOString(), limitations: [] };
  let changed = false;
  try {
    changed = true;
    applyProfile(resources, profile);
    await waitStableHealth(backendUrl);
    const mockName = `icp-qa-bench-mock-${process.pid}`;
    const mockStatsPort = 30000 + (process.pid % 20000);
    const faultArgs = scenario === 'faulty-target' ? ['--error-rate', '0.2', '--timeout-rate', '0.05', '--timeout-ms', '1000'] : [];
    docker(['run', '-d', '--rm', '--name', mockName, '--network', 'icp-qa_integration-gateway-network', '--network-alias', 'bench-mock-target', '--network-alias', 'icp-qa-bench-target', '--publish', `127.0.0.1:${mockStatsPort}:8099`, '-v', `${path.join(__dirname, 'mock-target.js')}:/bench/mock-target.js:ro`, 'node:22-alpine', 'node', '/bench/mock-target.js', '--port', '8099', ...faultArgs]);
    try {
      if (scenario === 'inbound') {
        compose(prefix, ['exec', '-T', 'backend', 'env', 'LOAD_TEST_ORG_ID=' + orgId, 'LOAD_TEST_TYPE=BENCHMARK_INBOUND', 'LOAD_TEST_TARGET_URL=http://bench-mock-target:8099', 'node', 'scripts/load-test/setup-inbound-baseline.js']);
      }
      for (const step of steps) {
        if (warmupSeconds && scenario !== 'read-latency') {
          await runStep({ baseUrl: backendUrl, apiKey, orgId, scenario, step, seconds: warmupSeconds });
          if (scenario !== 'inbound') {
            const warmupDrainDeadline = Date.now() + Number(process.env.BENCH_DRAIN_TIMEOUT_MS || 30000);
            while (Date.now() < warmupDrainDeadline && pendingEventCount(prefix, orgId) > 0) await sleep(1000);
          }
          try { await fetch(`http://127.0.0.1:${mockStatsPort}/__log`, { method: 'DELETE' }); } catch {}
        }
        const mongoBefore = collectMongoOpcounters(prefix);
        const clickhouseBefore = await collectClickHouse(prefix);
        const logsBefore = await collectLogCounts(prefix, orgId);
        let mockBefore = null;
        try { mockBefore = await (await fetch(`http://127.0.0.1:${mockStatsPort}/stats`)).json(); } catch {}
        const samples = [];
        const loadSamples = [];
        const resourceSampleTimes = [];
        const throttleSamples = [];
        let phase = 'load';
        const backlogSamples = [];
        let samplerBusy = false;
        const sampler = setInterval(async () => {
          if (samplerBusy) return;
          samplerBusy = true;
          try {
            const resourceSample = sampleContainerStats(resources, profile);
            samples.push(resourceSample);
            if (phase === 'load') loadSamples.push(resourceSample);
            resourceSampleTimes.push(new Date().toISOString());
            throttleSamples.push({ at: new Date().toISOString(), counters: readThrottle(resources) });
            const healthSample = await sampleHealth(backendUrl);
            if (healthSample) (runResult.shipperSamples ||= []).push({ at: new Date().toISOString(), ...healthSample });
            if (scenario !== 'inbound' && scenario !== 'read-latency') {
              const q = `print(db.getSiblingDB("integration_gateway").pending_events.countDocuments({orgId:${Number(orgId)},status:{$in:["pending","processing"]}}))`;
              const backlog = Number(runMongo(prefix, q));
              backlogSamples.push({ at: new Date().toISOString(), pendingEvents: backlog });
            }
          } catch { /* Preserve the workload result; sampling gaps remain visible via sample count. */ }
          finally { samplerBusy = false; }
        }, 1000);
        let result;
        try {
          if (scenario === 'read-latency') {
            try {
              result = { step, readLatency: await benchmarkReadLatency({ baseUrl: backendUrl, apiKey, adminToken: process.env.BENCH_ADMIN_TOKEN, prefix, size: step, repeats: Number(process.env.BENCH_READ_REPEATS || 25) }), metrics: { offeredRate: null, achievedRate: null } };
            } catch (error) {
              result = { step, readLatency: { size: step, error: error.message }, metrics: { offeredRate: null, achievedRate: null }, error: error.message };
              runResult.status = 'FAIL';
              runResult.limitations.push(`read-latency step ${step} failed: ${error.message}`);
            }
          }
          else result = await runStep({ baseUrl: backendUrl, apiKey, orgId, scenario, step, seconds: durationSeconds });
          phase = 'drain';
          if (result.sent?.length) {
            const workloadStoppedAt = result.loadStoppedAt || Date.now();
            const eventType = scenario === 'faulty-target' ? 'BENCHMARK_FLAKY' : scenario === 'clickhouse-lag' ? 'BENCHMARK_SLOW' : 'BENCHMARK_OK';
            let completion;
            try {
              completion = await waitForCompletion({ baseUrl: backendUrl, apiToken, apiKey, orgId, prefix, port: mockStatsPort, sent: result.sent, eventType, timeoutMs: Number(process.env.BENCH_DRAIN_TIMEOUT_MS || 30000) });
            } catch (error) {
              result.deliveryError = error.message;
              completion = {
                targetRows: [], terminal: [], apiTerminal: [], clickHouseRows: [],
                counts: { sent: result.sent.length, accepted: result.sent.filter((row) => row.eventId).length, receivedAtTarget: 0, executionLogs: 0, deliveryLogsApi: 0, clickHouseRows: 0, duplicates: 0 },
                parity: checkParity({ sent: result.sent.length, accepted: result.sent.filter((row) => row.eventId).length, receivedAtTarget: 0, executionLogs: 0, deliveryLogsApi: 0, clickHouseRows: 0 }),
              };
            }
            result.completion = completionMetrics(result.sent, completion.targetRows, completion.terminal);
            result.delivery = completion;
            result.drainTimeMs = Date.now() - workloadStoppedAt;
            result.goodputPerSecond = result.completion.completedCount / durationSeconds;
            if (scenario === 'faulty-target') {
              result.dlq = await fetchDlqStats(backendUrl, apiToken, apiKey, integrationIds.flaky || process.env.BENCH_FLAKY_INTEGRATION_ID);
              result.retryAttempts = completion.terminal.reduce((sum, row) => sum + Number(row.retryAttempts || Math.max(0, Number(row.attemptCount || 1) - 1) || row.retryCount || 0), 0);
              result.retryObserved = result.retryAttempts > 0;
              const dlqBreakdown = result.dlq?.data?.statusBreakdown || result.dlq?.statusBreakdown || {};
              result.dlqCount = Object.values(dlqBreakdown).reduce((sum, count) => sum + Number(count || 0), 0);
            }
            if (completion.parity.pass === false) runResult.status = 'FAIL';
            try { result.shipperDrainTimeSeconds = await waitForShipperZero(backendUrl, pendingEventCount.bind(null, prefix, orgId), Number(process.env.BENCH_DRAIN_TIMEOUT_MS || 30000), runResult.shipperSamples ||= [], workloadStoppedAt, backlogSamples); }
            catch (error) { result.shipperDrainError = error.message; result.shipperDrainTimeSeconds = null; }
          }
        } finally { clearInterval(sampler); }
        if (samples.length === 0) { samples.push(sampleContainerStats(resources, profile)); resourceSampleTimes.push(new Date().toISOString()); }
        result.resources = aggregateResourceSamples(samples);
        result.resourceSamples = samples.map((containers, index) => ({ at: resourceSampleTimes[index], containers }));
        result.cpuThrottling = throttleDelta(throttleSamples);
        result.cpuThrottleSamples = throttleSamples;
        if (scenario === 'soak') {
          result.memoryByMinute = memoryByMinute(samples, resourceSampleTimes);
          result.memoryGrowth = memoryGrowth(result.memoryByMinute);
        }
        const loadResources = loadSamples.length ? aggregateResourceSamples(loadSamples) : result.resources;
        const backendCpuCores = (loadResources.backend?.cpuAvgPercent || 0) / 100;
        result.metrics.eventsPerBackendCpuCore = backendCpuCores > 0 ? (result.completion?.completedCount || result.metrics.achievedRate * durationSeconds) / durationSeconds / backendCpuCores : null;
        result.backlog = backlogSamples;
        result.mongoOpcountersDelta = subtractCounters(collectMongoOpcounters(prefix), mongoBefore);
        result.clickhouse = { before: clickhouseBefore, after: await collectClickHouse(prefix) };
        result.dataCounts = { before: logsBefore, after: await collectLogCounts(prefix, orgId) };
        try { result.mockTarget = await (await fetch(`http://127.0.0.1:${mockStatsPort}/stats`)).json(); }
        catch { result.mockTarget = { unavailable: true }; }
        result.dataLossCheck = result.delivery?.parity ? { ...result.delivery.parity, status: result.delivery.parity.pass ? 'PASS' : 'FAIL' } : { pass: null, status: 'NOT MEASURED', note: 'Per-event parity unavailable for this scenario.' };
        result.shipperLag = summarizeLag(runResult.shipperSamples || []);
        result.limitingFactor = classifyLimiter(result.resources, result.shipperLag);
        runResult.steps.push(result);
        mergeResources(runResult.resources, result.resources);
        if (cooldownSeconds) await sleep(cooldownSeconds * 1000);
      }
    } finally {
      mongoClientContainer = null;
      try { docker(['rm', '-f', mongoClientName]); } catch {}
      docker(['rm', '-f', mockName]);
    }
  } finally {
    if (changed) resetLimits(resources);
  }
  runResult.shipperLag = summarizeLag(runResult.shipperSamples || []);
  runResult.limitingFactor = classifyLimiter(runResult.resources, runResult.shipperLag);
  if (['outbound', 'faulty-target', 'clickhouse-lag'].includes(scenario)) runResult.status = runResult.steps.every((step) => step.dataLossCheck?.pass === true) ? 'PASS' : 'FAIL';
  const file = path.join(outputRoot, `${profileName}-${scenario}.json`);
  fs.writeFileSync(file, `${JSON.stringify(runResult, null, 2)}\n`);
  process.stdout.write(`Wrote ${path.relative(ROOT, file)}\n`);
  return runResult;
}
function mergeResources(target, incoming) {
  for (const [service, row] of Object.entries(incoming)) {
    if (!target[service]) { target[service] = { ...row }; continue; }
    const prior = target[service]; const priorCount = prior.sampleCount || 1; const nextCount = row.sampleCount || 1;
    prior.cpuAvgPercent = ((prior.cpuAvgPercent * priorCount) + (row.cpuAvgPercent * nextCount)) / (priorCount + nextCount);
    prior.memoryAvgMB = ((prior.memoryAvgMB * priorCount) + (row.memoryAvgMB * nextCount)) / (priorCount + nextCount);
    prior.cpuPeakPercent = Math.max(prior.cpuPeakPercent, row.cpuPeakPercent);
    prior.memoryPeakMB = Math.max(prior.memoryPeakMB, row.memoryPeakMB);
    prior.cpuPeakPercentOfLimit = Math.max(prior.cpuPeakPercentOfLimit, row.cpuPeakPercentOfLimit);
    prior.memoryPeakPercentOfLimit = Math.max(prior.memoryPeakPercentOfLimit, row.memoryPeakPercentOfLimit);
    prior.sampleCount += nextCount;
  }
}
function memoryByMinute(samples, times) {
  const minutes = new Map();
  samples.forEach((sample, index) => {
    const key = times[index]?.slice(0, 16) || 'unknown';
    const bucket = minutes.get(key) || {};
    for (const [service, row] of Object.entries(sample)) bucket[service] = row.memoryAvgMB;
    minutes.set(key, bucket);
  });
  return [...minutes.entries()].map(([minute, memoryMB]) => ({ minute, memoryMB }));
}
function memoryGrowth(minutes) {
  const services = new Set(minutes.flatMap((row) => Object.keys(row.memoryMB || {})));
  const byService = {};
  for (const service of services) {
    const values = minutes.map((row) => row.memoryMB?.[service]).filter(Number.isFinite);
    if (values.length) byService[service] = { firstMB: values[0], lastMB: values[values.length - 1], growthMB: values[values.length - 1] - values[0], growing: values[values.length - 1] > values[0] };
  }
  return { byService, growthFlag: Object.values(byService).some((row) => row.growing) };
}
function subtractCounters(after, before) {
  return Object.fromEntries(Object.keys(after).map((key) => [key, Number(after[key] || 0) - Number(before[key] || 0)]));
}
function summarizeLag(samples) {
  const lags = samples.map((sample) => sample.lagSeconds).filter((n) => Number.isFinite(n));
  return { maxSeconds: lags.length ? Math.max(...lags) : null, p95Seconds: percentiles(lags).p95, sampleCount: samples.length };
}

if (require.main === module) main().catch((error) => { process.stderr.write(`${error.stack || error.message}${error.cause ? ` (cause: ${error.cause.stack || error.cause.message || error.cause})` : ''}\n`); process.exitCode = 1; });
module.exports = { args, composeArgs, validateComposePrefix, parseStats, parseBytes, runStep, main };
