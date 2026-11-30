'use strict';

const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const PROJECT = 'icptest';
const API_DEFAULT = 'http://localhost:3645/api/v1';
const TARGET = 'icptest-sched-target';
const SECOND_BACKEND = 'icptest-sched-backend-2';
const NETWORK = 'icptest_integration-gateway-network';
const WAIT_MS = 75_000;

const CONTAINER_ALLOWLIST = new Set([
  TARGET,
  SECOND_BACKEND,
  'icptest-mongodb-1',
  'icptest-backend-1',
  'icptest-clickhouse-1',
  'icptest-frontend-1',
  'icptest-stage-runner-1',
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function api(base, token, method, endpoint, body, rawOpts = {}) {
  const url = new URL(endpoint.replace(/^\//, ''), `${base.replace(/\/$/, '')}/`);
  const headers = { authorization: `Bearer ${token}`, ...(rawOpts.headers || {}) };
  let payload;
  if (rawOpts.rawBody !== undefined) {
    payload = rawOpts.rawBody;
    if (!headers['content-type']) headers['content-type'] = 'application/json';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    if (!headers['content-type']) headers['content-type'] = 'application/json';
  }
  const response = await fetch(url, {
    method,
    headers,
    body: payload,
    signal: AbortSignal.timeout(rawOpts.timeoutMs || 25_000),
  });
  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = raw.slice(0, 250);
  }
  if (!response.ok) {
    throw Object.assign(
      new Error(`${method} ${url.pathname}: ${(data && (data.error || data.message)) || `HTTP ${response.status}`}`),
      { status: response.status, data }
    );
  }
  return data;
}

async function apiAllowError(base, token, method, endpoint, body, rawOpts = {}) {
  try {
    const data = await api(base, token, method, endpoint, body, rawOpts);
    return { ok: true, status: 200, data };
  } catch (error) {
    return { ok: false, status: error.status || null, data: error.data || null, error: error.message };
  }
}

function docker(command, args, timeout = 30_000, input = undefined) {
  const result = spawnSync('docker', [command, ...args], {
    encoding: 'utf8',
    timeout,
    ...(input !== undefined ? { input } : {}),
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.error) throw new Error(`docker ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`docker ${command} failed (${result.status}): ${(result.stderr || result.stdout || '').slice(0, 400)}`);
  }
  return (result.stdout || '').trim();
}

function containerExists(name) {
  return spawnSync('docker', ['inspect', name], { stdio: 'ignore' }).status === 0;
}

function ensureContainer(name) {
  if (!CONTAINER_ALLOWLIST.has(name)) {
    throw new Error(`Refusing container outside icptest torture allowlist: ${name}`);
  }
  if (docker('inspect', ['-f', '{{ index .Config.Labels "com.docker.compose.project" }}', name]) !== PROJECT) {
    throw new Error(`Refusing container not owned by ${PROJECT}: ${name}`);
  }
}

function containerRunning(name) {
  ensureContainer(name);
  return docker('inspect', ['-f', '{{.State.Running}}', name]) === 'true';
}

function containerHealth(name) {
  ensureContainer(name);
  return docker('inspect', ['-f', '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}', name]);
}

function startTarget() {
  if (containerExists(TARGET)) {
    throw new Error(`${TARGET} already exists; refusing to touch a pre-existing container`);
  }
  const networkOwner = docker('network', ['inspect', '-f', '{{ index .Labels "com.docker.compose.project" }}', NETWORK]);
  if (networkOwner !== PROJECT) throw new Error('Refusing target attachment to a network outside icptest');
  const tortureDir = require('node:path').resolve(__dirname, '..');
  docker('run', [
    '-d',
    '--name',
    TARGET,
    '--label',
    `com.docker.compose.project=${PROJECT}`,
    '--network',
    NETWORK,
    '-p',
    '127.0.0.1::8787',
    '-v',
    `${tortureDir}:/app:ro`,
    '-e',
    'PORT=8787',
    'node:20-alpine',
    'node',
    '/app/target.js',
  ]);
  try {
    const mapping = docker('port', [TARGET, '8787/tcp']);
    const match = mapping.match(/127\.0\.0\.1:(\d+)/);
    if (!match) throw new Error('Target did not publish a localhost-only port');
    return { localUrl: `http://127.0.0.1:${match[1]}`, targetUrl: `http://${TARGET}:8787` };
  } catch (error) {
    stopTarget();
    throw error;
  }
}

function stopTarget() {
  if (containerExists(TARGET)) {
    ensureContainer(TARGET);
    if (docker('inspect', ['-f', '{{.State.Running}}', TARGET]) === 'true') docker('stop', [TARGET]);
    docker('rm', [TARGET]);
  }
}

async function waitReady(url) {
  let last;
  for (let i = 0; i < 40; i += 1) {
    try {
      if ((await fetch(`${url}/__log`, { signal: AbortSignal.timeout(1000) })).ok) return;
    } catch (error) {
      last = error;
    }
    await sleep(500);
  }
  throw new Error(`Target did not become ready${last ? `: ${last.message}` : ''}`);
}

async function targetLogs(target, prefix = null) {
  const qs = prefix ? `?prefix=${encodeURIComponent(prefix)}` : '';
  return fetch(`${target.localUrl}/__log${qs}`, { signal: AbortSignal.timeout(15_000) }).then((r) => r.json());
}

async function configureTarget(target, pathname, config) {
  const r = await fetch(`${target.localUrl}/__configure`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paths: { [pathname]: config } }),
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`Target configuration returned HTTP ${r.status}`);
}

function mongoshEval(script, timeout = 60_000) {
  ensureContainer('icptest-mongodb-1');
  const out = docker('exec', ['-i', 'icptest-mongodb-1', 'mongosh', 'integration_gateway', '--quiet', '--file', '/dev/stdin'], timeout, `${script}\n`);
  const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.at(-1) || '';
}

function mongoRow(id, orgId) {
  if (!/^[a-f0-9]{24}$/i.test(String(id)) || !/^\d+$/.test(String(orgId))) {
    throw new Error('Unsafe Mongo row/org identifier');
  }
  const script = `const x=db.scheduled_integrations.findOne({_id:ObjectId('${id}'),orgId:${Number(orgId)}});print(JSON.stringify(x&&{_id:x._id.toString(),orgId:x.orgId,status:x.status,scheduledFor:x.scheduledFor,payload:x.payload,integrationConfigId:x.integrationConfigId,processingStartedAt:x.processingStartedAt,createdAt:x.createdAt,attemptCount:x.attemptCount,errorMessage:x.errorMessage,recurringConfig:x.recurringConfig,deliveredAt:x.deliveredAt}))`;
  return JSON.parse(mongoshEval(script));
}

function mongoRows(ids, orgId) {
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => !/^[a-f0-9]{24}$/i.test(String(id))) || !Number.isFinite(Number(orgId))) {
    throw new Error('Unsafe Mongo scheduled-row read');
  }
  const out = [];
  for (let i = 0; i < ids.length; i += 2000) {
    const chunk = ids.slice(i, i + 2000);
    const objectIds = `[${chunk.map((id) => `ObjectId('${id}')`).join(',')}]`;
    const script = `const ids=${objectIds};const rows=db.scheduled_integrations.find({_id:{$in:ids},orgId:${Number(orgId)}},{orgId:1,status:1,scheduledFor:1,processingStartedAt:1,payload:1,errorMessage:1,attemptCount:1,recurringConfig:1}).toArray();print(JSON.stringify(rows.map(x=>({_id:x._id.toString(),orgId:x.orgId,status:x.status,scheduledFor:x.scheduledFor,processingStartedAt:x.processingStartedAt,payload:x.payload,errorMessage:x.errorMessage,attemptCount:x.attemptCount,recurringConfig:x.recurringConfig}))))`;
    const parsed = JSON.parse(mongoshEval(script));
    out.push(...parsed);
  }
  return out;
}

function mongoRowsForIntegration(orgId, integrationId) {
  if (!Number.isFinite(Number(orgId)) || !/^[a-f0-9]{24}$/i.test(String(integrationId))) {
    throw new Error('Unsafe Mongo integration row read');
  }
  const script = `const rows=db.scheduled_integrations.find({orgId:${Number(orgId)},integrationConfigId:ObjectId('${integrationId}')}).sort({scheduledFor:1,createdAt:1}).toArray();print(JSON.stringify(rows.map(x=>({_id:x._id.toString(),orgId:x.orgId,status:x.status,scheduledFor:x.scheduledFor,processingStartedAt:x.processingStartedAt,payload:x.payload,errorMessage:x.errorMessage,attemptCount:x.attemptCount,recurringConfig:x.recurringConfig,createdAt:x.createdAt,deliveredAt:x.deliveredAt}))))`;
  return JSON.parse(mongoshEval(script));
}

function mongoSetDue(id, orgId, dueAt) {
  if (!/^[a-f0-9]{24}$/i.test(String(id)) || !Number.isFinite(Number(orgId))) {
    throw new Error('Unsafe Mongo scheduled row update');
  }
  const millis = Number(dueAt);
  const script = `const r=db.scheduled_integrations.updateOne({_id:ObjectId('${id}'),orgId:${Number(orgId)}},{$set:{scheduledFor:new Date(${millis}),updatedAt:new Date()}});print(JSON.stringify({matched:r.matchedCount,modified:r.modifiedCount}))`;
  const result = JSON.parse(mongoshEval(script));
  if (result.matched !== 1) throw new Error('Mongo time travel did not match exactly one suite-owned row');
}

function mongoSetDueMany(ids, orgId, dueAt, stepMs = 0) {
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => !/^[a-f0-9]{24}$/i.test(String(id))) || !Number.isFinite(Number(orgId))) {
    throw new Error('Unsafe bulk Mongo scheduled-row update');
  }
  const base = Number(dueAt);
  const step = Number(stepMs);
  let totalMatched = 0;
  for (let offset = 0; offset < ids.length; offset += 2000) {
    const chunk = ids.slice(offset, offset + 2000);
    if (step === 0) {
      const objectIds = `[${chunk.map((id) => `ObjectId('${id}')`).join(',')}]`;
      const script = `const r=db.scheduled_integrations.updateMany({_id:{$in:${objectIds}},orgId:${Number(orgId)}},{$set:{scheduledFor:new Date(${base}),updatedAt:new Date()}});print(JSON.stringify({matched:r.matchedCount,modified:r.modifiedCount}))`;
      totalMatched += JSON.parse(mongoshEval(script)).matched;
    } else {
      const operations = chunk
        .map((id, idx) => `{updateOne:{filter:{_id:ObjectId('${id}'),orgId:${Number(orgId)}},update:{$set:{scheduledFor:new Date(${base + (offset + idx) * step}),updatedAt:new Date()}}}}`)
        .join(',');
      const script = `const r=db.scheduled_integrations.bulkWrite([${operations}],{ordered:false});print(JSON.stringify({matched:r.matchedCount,modified:r.modifiedCount}))`;
      totalMatched += JSON.parse(mongoshEval(script)).matched;
    }
  }
  if (totalMatched !== ids.length) {
    throw new Error(`Bulk time travel matched ${totalMatched} of ${ids.length} suite rows`);
  }
}

function mongoInsertScheduledRows({ orgId, integrationId, integrationName, eventType, targetUrl, total, batchSize = 500, markerPrefix }) {
  if (!Number.isInteger(Number(orgId)) || !/^[a-f0-9]{24}$/i.test(String(integrationId)) ||
      !Number.isInteger(total) || total < 1 || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000 ||
      !/^[a-z0-9-]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(markerPrefix))) {
    throw new Error('Unsafe scheduled row bulk insert');
  }
  const ids = [];
  for (let offset = 0; offset < total; offset += batchSize) {
    const count = Math.min(batchSize, total - offset);
    const rows = Array.from({ length: count }, (_, index) => {
      const idx = offset + index;
      const marker = `${markerPrefix}-${idx}`;
      return {
        integrationName,
        originalEventId: marker,
        eventType,
        status: 'OVERDUE',
        payload: { marker, scenario: 'ten-thousand-due-rows', idx },
        originalPayload: { marker, scenario: 'ten-thousand-due-rows', idx },
        targetUrl,
        httpMethod: 'POST',
        sendGeneration: 1,
        lifecycleRules: [],
        cancelOnEvents: [],
      };
    });
    const literal = JSON.stringify(JSON.stringify(rows));
    const script = `const rows=JSON.parse(${literal});const now=new Date();const docs=rows.map((r)=>({...r,_id:new ObjectId(),integrationConfigId:ObjectId('${integrationId}'),webhookConfigId:ObjectId('${integrationId}'),orgId:${Number(orgId)},orgUnitRid:${Number(orgId)},scheduledFor:new Date(Date.now()-1000),createdAt:now,updatedAt:now}));db.scheduled_integrations.insertMany(docs,{ordered:true});print(JSON.stringify(docs.map((r)=>r._id.toString())))`;
    ids.push(...JSON.parse(mongoshEval(script)));
  }
  if (ids.length !== total) throw new Error(`Bulk insert created ${ids.length} of ${total} scheduled rows`);
  return ids;
}

function mongoDeleteSuiteRows(orgId, markers) {
  if (
    !Number.isFinite(Number(orgId)) ||
    !Array.isArray(markers) ||
    markers.some(
      (marker) =>
        typeof marker !== 'string' ||
        !/^[a-z0-9-]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-[a-z0-9_-]+)?$/i.test(marker)
    )
  ) {
    throw new Error('Refusing scheduled-row cleanup outside exact suite markers');
  }
  if (!markers.length) return 0;
  let totalDeleted = 0;
  for (let i = 0; i < markers.length; i += 2000) {
    const chunk = markers.slice(i, i + 2000);
    const values = JSON.stringify(chunk);
    const script = `const r=db.scheduled_integrations.deleteMany({orgId:${Number(orgId)},'payload.marker':{$in:${values}}});print(JSON.stringify({deleted:r.deletedCount}))`;
    totalDeleted += JSON.parse(mongoshEval(script)).deleted;
  }
  return totalDeleted;
}

function mongoBackdateProcessing(id, orgId, ageMs = 11 * 60_000) {
  if (!/^[a-f0-9]{24}$/i.test(String(id)) || !Number.isFinite(Number(orgId))) {
    throw new Error('Unsafe Mongo row update');
  }
  const script = `const r=db.scheduled_integrations.updateOne({_id:ObjectId('${id}'),orgId:${Number(orgId)}},{$set:{status:'PROCESSING',processingStartedAt:new Date(Date.now()-${Number(ageMs)})},$unset:{processingLeaseToken:''}});print(JSON.stringify({matched:r.matchedCount,modified:r.modifiedCount}))`;
  if (JSON.parse(mongoshEval(script)).matched !== 1) {
    throw new Error('Backdate update did not match exactly one suite row');
  }
}

function mongoReadSystemConfig() {
  const script = `const doc=db.system_config.findOne({_id:'main'});print(JSON.stringify(doc))`;
  return JSON.parse(mongoshEval(script) || 'null');
}

function mongoRestoreSystemConfig(original) {
  if (!original) {
    const script = `const r=db.system_config.deleteOne({_id:'main'});print(JSON.stringify({deleted:r.deletedCount}))`;
    return JSON.parse(mongoshEval(script));
  }
  const copy = { ...original };
  delete copy._id;
  const script = `const r=db.system_config.replaceOne({_id:'main'},${JSON.stringify(copy)},{upsert:true});print(JSON.stringify({matched:r.matchedCount,upserted:r.upsertedCount}))`;
  return JSON.parse(mongoshEval(script));
}

function mongoReadScheduledJobLogs(jobId, orgId) {
  if (!/^[a-f0-9]{24}$/i.test(String(jobId)) || !Number.isFinite(Number(orgId))) {
    throw new Error('Unsafe scheduled job log query');
  }
  const script = `const rows=db.scheduled_job_logs.find({integrationId:ObjectId('${jobId}'),orgId:${Number(orgId)}}).sort({startedAt:1}).toArray();print(JSON.stringify(rows.map(r=>({_id:r._id.toString(),status:r.status,recordsFetched:r.recordsFetched,startedAt:r.startedAt,completedAt:r.completedAt,durationMs:r.durationMs,error:r.error,correlationId:r.correlationId,trigger:r.trigger}))))`;
  return JSON.parse(mongoshEval(script));
}

function mongoReadScheduledJobLock(jobId) {
  if (!/^[a-f0-9]{24}$/i.test(String(jobId))) throw new Error('Unsafe jobId');
  const script = `const l=db.scheduled_job_locks.findOne({_id:'${jobId}'});print(JSON.stringify(l))`;
  return JSON.parse(mongoshEval(script) || 'null');
}

function mongoReadExecutionLogs(orgId, integrationId) {
  if (!Number.isFinite(Number(orgId)) || !/^[a-f0-9]{24}$/i.test(String(integrationId))) {
    throw new Error('Unsafe execution log query');
  }
  const script = `const rows=db.execution_logs.find({orgId:${Number(orgId)},integrationConfigId:ObjectId('${integrationId}')}).sort({startedAt:1}).toArray();print(JSON.stringify(rows.map(r=>({_id:r._id.toString(),traceId:r.traceId,status:r.status,errorMessage:r.errorMessage,direction:r.direction,triggerType:r.triggerType,startedAt:r.startedAt,finishedAt:r.finishedAt}))))`;
  return JSON.parse(mongoshEval(script));
}

function clickhouseQuery(sql) {
  ensureContainer('icptest-clickhouse-1');
  const out = docker('exec', [
    'icptest-clickhouse-1',
    'clickhouse-client',
    '--database=integration_gateway',
    '--format=JSONEachRow',
    `--query=${sql}`,
  ]);
  if (!out) return [];
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function waitBackendHealthy(apiBase, timeoutMs = 90_000) {
  const rootUrl = new URL(apiBase).origin;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const live = await fetch(`${rootUrl}/`, { signal: AbortSignal.timeout(2500) });
      if (!live.ok) throw new Error(`Gateway liveness returned HTTP ${live.status}`);
      const resp = await fetch(`${rootUrl}/health`, { signal: AbortSignal.timeout(2500) });
      const data = await resp.json().catch(() => null);
      if (
        resp.ok &&
        data?.workers?.schedulerWorker?.running &&
        data?.workers?.scheduledJobWorker?.running &&
        data?.status !== 'critical'
      ) {
        return data;
      }
    } catch {
      /* waiting for startup */
    }
    await sleep(1000);
  }
  throw new Error('icptest-backend-1 did not become healthy in time');
}

async function getBackendHealth(apiBase) {
  const rootUrl = new URL(apiBase).origin;
  const resp = await fetch(`${rootUrl}/health`, { signal: AbortSignal.timeout(5000) });
  return resp.json();
}

async function waitMongoHealthy(timeoutMs = 90_000) {
  ensureContainer('icptest-mongodb-1');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (!containerRunning('icptest-mongodb-1')) docker('start', ['icptest-mongodb-1']);
      const primary = mongoshEval('print(Boolean(db.hello().isWritablePrimary))', 5000);
      if (primary === 'true') return;
    } catch {
      /* waiting for mongo */
    }
    await sleep(1000);
  }
  throw new Error('icptest-mongodb-1 did not become writable primary in time');
}

async function waitClickhouseHealthy(timeoutMs = 90_000) {
  ensureContainer('icptest-clickhouse-1');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (!containerRunning('icptest-clickhouse-1')) docker('start', ['icptest-clickhouse-1']);
      const out = docker('exec', ['icptest-clickhouse-1', 'clickhouse-client', '--query=SELECT 1'], 5000);
      if (out.trim() === '1') return;
    } catch {
      /* waiting for clickhouse */
    }
    await sleep(1000);
  }
  throw new Error('icptest-clickhouse-1 did not become healthy in time');
}

async function restartBackend(ctx) {
  ensureContainer('icptest-backend-1');
  docker('restart', ['icptest-backend-1'], 60_000);
  ctx.backendNeedsRestore = true;
  await waitBackendHealthy(ctx.apiBase, 90_000);
  ctx.backendNeedsRestore = false;
}

async function killAndRestoreBackend(ctx, integrationId) {
  ensureContainer('icptest-backend-1');
  if (!containerRunning('icptest-backend-1')) {
    throw new Error('icptest-backend-1 was not running before the crash case');
  }
  docker('kill', ['--signal', 'KILL', 'icptest-backend-1']);
  ctx.backendNeedsRestore = true;
  try {
    if (!containerRunning('icptest-backend-1')) docker('start', ['icptest-backend-1']);
    await waitBackendHealthy(ctx.apiBase, 90_000);
    await api(
      ctx.apiBase,
      ctx.orgToken,
      'GET',
      `/outbound-integrations/${encodeURIComponent(integrationId)}?orgId=${ctx.orgId}`
    );
    ctx.backendNeedsRestore = false;
  } finally {
    if (!containerRunning('icptest-backend-1')) docker('start', ['icptest-backend-1']);
  }
}

async function startSecondBackend() {
  ensureContainer('icptest-backend-1');
  if (containerExists(SECOND_BACKEND)) {
    stopSecondBackend();
  }
  const inspectRaw = docker('inspect', ['icptest-backend-1']);
  const info = JSON.parse(inspectRaw)[0];
  const envText = (info.Config.Env || []).join('\n') + '\n';
  const image = info.Config.Image;
  const cmd = info.Config.Cmd || ['node', 'src/index.js'];
  const networkOwner = docker('network', ['inspect', '-f', '{{ index .Labels "com.docker.compose.project" }}', NETWORK]);
  if (networkOwner !== PROJECT) throw new Error('Refusing second backend network outside icptest');
  docker(
    'run',
    [
      '-d',
      '--name',
      SECOND_BACKEND,
      '--label',
      `com.docker.compose.project=${PROJECT}`,
      '--network',
      NETWORK,
      '-v',
      'icptest_stage_runner_socket:/run/stage-runner',
      '-v',
      'icptest_backend_logs:/app/logs',
      '--env-file',
      '/dev/stdin',
      image,
      ...cmd,
    ],
    30_000,
    envText
  );
  try {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      try {
        const out = docker(
          'exec',
          [
            SECOND_BACKEND,
            'node',
            '-e',
            "fetch('http://127.0.0.1:3545/health').then(r=>r.json()).then(d=>{if(d.workers?.schedulerWorker?.running&&d.workers?.scheduledJobWorker?.running)process.exit(0);process.exit(1)}).catch(()=>process.exit(1))",
          ],
          5000
        );
        if (out !== null) return SECOND_BACKEND;
      } catch {
        /* waiting for second backend */
      }
      await sleep(1000);
    }
    throw new Error(`${SECOND_BACKEND} did not become healthy in time`);
  } catch (err) {
    stopSecondBackend();
    throw err;
  }
}

function stopSecondBackend() {
  if (containerExists(SECOND_BACKEND)) {
    ensureContainer(SECOND_BACKEND);
    if (docker('inspect', ['-f', '{{.State.Running}}', SECOND_BACKEND]) === 'true') {
      docker('stop', [SECOND_BACKEND], 30_000);
    }
    docker('rm', [SECOND_BACKEND]);
  }
}

async function withRuntimeSchedulerConfig(ctx, schedulerPatch, fn) {
  const original = mongoReadSystemConfig();
  try {
    await api(ctx.apiBase, ctx.superToken, 'PATCH', '/admin/system-config', {
      config: { scheduler: schedulerPatch },
    });
    await restartBackend(ctx);
    return await fn();
  } finally {
    try {
      mongoRestoreSystemConfig(original);
    } catch {
      /* fallback below */
    }
    await restartBackend(ctx).catch(() => {});
  }
}

async function createTempOrg(ctx, suffix, { allowlist = [TARGET], eventSourceConfig = {} } = {}) {
  const code = `ST${suffix.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const createdOrg = await api(ctx.apiBase, ctx.superToken, 'POST', '/admin/orgs', {
    name: `scheduled torture ${ctx.runId} ${suffix}`,
    code,
  });
  const orgId = createdOrg.org.orgId;
  if (allowlist.length) {
    await api(ctx.apiBase, ctx.superToken, 'PUT', `/admin/orgs/${orgId}`, {
      internalNetworkAllowlist: allowlist,
    });
  }
  const impersonated = await api(ctx.apiBase, ctx.superToken, 'POST', '/auth/impersonate', {
    orgId,
    role: 'ORG_ADMIN',
  });
  const orgToken = impersonated.accessToken;
  await api(ctx.apiBase, orgToken, 'PUT', `/event-sources/${orgId}`, {
    type: 'http_push',
    config: eventSourceConfig,
  });
  const entry = { orgId, orgToken, markers: [], integrations: [], scheduledJobs: [], deleted: false };
  ctx.extraOrgs.push(entry);
  return entry;
}

async function waitUntil(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let value;
  do {
    value = await predicate();
    if (value) return value;
    await sleep(500);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

async function waitForEvent(ctx, eventId, timeoutMs = 20_000, orgId = ctx.orgId, token = ctx.orgToken) {
  if (!eventId) return null;
  const deadline = Date.now() + timeoutMs;
  do {
    try {
      const row = await api(ctx.apiBase, token, 'GET', `/events/${encodeURIComponent(eventId)}?orgId=${orgId}`);
      if (['DELIVERED', 'FAILED', 'SKIPPED', 'COMPLETED', 'PROCESSED'].includes(String(row.status || '').toUpperCase())) {
        return row;
      }
    } catch {
      /* event audit can be disabled or still pending */
    }
    await sleep(500);
  } while (Date.now() < deadline);
  return null;
}

async function fetchExecutionEvidence(ctx, integrationId, { orgId = ctx.orgId, token = ctx.orgToken, limit = 100, maxTraces = 10 } = {}) {
  const executionLogData = await api(
    ctx.apiBase,
    token,
    'GET',
    `/execution-logs?orgId=${orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=${limit}`
  );
  const executionLogs = executionLogData.data || executionLogData.logs || [];
  const sampled = executionLogs.length <= maxTraces
    ? executionLogs
    : [...executionLogs.slice(0, Math.ceil(maxTraces / 2)), ...executionLogs.slice(-Math.floor(maxTraces / 2))];
  const traceReads = await Promise.all(
    sampled.map(async (entry) => {
      const logId = entry._id || entry.id || entry.traceId;
      if (!logId) return { logId: null, available: false };
      try {
        const trace = await api(ctx.apiBase, token, 'GET', `/logs/${encodeURIComponent(logId)}/trace?orgId=${orgId}`);
        return { logId: String(logId), available: Boolean(trace) };
      } catch (error) {
        return { logId: String(logId), available: false, error: error.message };
      }
    })
  );
  return { executionLogs, traceReads };
}

async function verifyAllIcptestHealthy(apiBase) {
  const services = [
    'icptest-backend-1',
    'icptest-mongodb-1',
    'icptest-clickhouse-1',
    'icptest-frontend-1',
    'icptest-stage-runner-1',
  ];
  const statuses = {};
  for (const name of services) {
    const running = containerExists(name) && containerRunning(name);
    const health = running ? containerHealth(name) : 'missing';
    statuses[name] = { running, health };
    if (!running) throw new Error(`Required icptest container is not running: ${name}`);
    if (health !== 'none' && health !== 'healthy') {
      throw new Error(`Required icptest container ${name} health is ${health}`);
    }
  }
  if (containerExists(TARGET)) throw new Error(`Leftover target container exists: ${TARGET}`);
  if (containerExists(SECOND_BACKEND)) throw new Error(`Leftover second backend container exists: ${SECOND_BACKEND}`);
  await waitBackendHealthy(apiBase, 30_000);
  return statuses;
}

module.exports = {
  PROJECT,
  API_DEFAULT,
  TARGET,
  SECOND_BACKEND,
  NETWORK,
  WAIT_MS,
  sleep,
  api,
  apiAllowError,
  docker,
  containerExists,
  ensureContainer,
  containerRunning,
  containerHealth,
  startTarget,
  stopTarget,
  waitReady,
  targetLogs,
  configureTarget,
  mongoshEval,
  mongoRow,
  mongoRows,
  mongoRowsForIntegration,
  mongoSetDue,
  mongoSetDueMany,
  mongoInsertScheduledRows,
  mongoDeleteSuiteRows,
  mongoBackdateProcessing,
  mongoReadSystemConfig,
  mongoRestoreSystemConfig,
  mongoReadScheduledJobLogs,
  mongoReadScheduledJobLock,
  mongoReadExecutionLogs,
  clickhouseQuery,
  waitBackendHealthy,
  getBackendHealth,
  waitMongoHealthy,
  waitClickhouseHealthy,
  restartBackend,
  killAndRestoreBackend,
  startSecondBackend,
  stopSecondBackend,
  withRuntimeSchedulerConfig,
  createTempOrg,
  waitUntil,
  waitForEvent,
  fetchExecutionEvidence,
  verifyAllIcptestHealthy,
};
