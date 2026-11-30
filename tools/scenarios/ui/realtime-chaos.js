#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { readEnvFile } = require('../run');
const { findChromium } = require('./check');

const ROOT = path.resolve(__dirname, '../../..');
const PROJECT = 'icp-qa';
const NETWORK = 'icp-qa_integration-gateway-network';
const TARGET = 'icp-qa-realtime-chaos-target';
const FRONTEND = 'http://localhost:4745/integration-gateway';
const BACKEND = 'icp-qa-backend-1';

function docker(command, args) {
  const result = spawnSync('docker', [command, ...args], { encoding: 'utf8', timeout: 30_000 });
  if (result.error || result.status !== 0) throw new Error(`docker ${command} failed: ${(result.stderr || result.error?.message || '').slice(0, 300)}`);
  return (result.stdout || '').trim();
}

async function api(base, token, method, endpoint, body) {
  const url = new URL(endpoint.replace(/^\//, ''), `${base.replace(/\/$/, '')}/`);
  const response = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text.slice(0, 200); }
  if (!response.ok) throw new Error(`${method} ${url.pathname} returned HTTP ${response.status}`);
  return data;
}

async function waitForHealth(base, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(new URL('/health', base.replace(/\/api\/v\d+\/?$/, '')), { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        const data = await response.json();
        if (data.status === 'healthy') return data;
      }
    } catch { /* backend is restarting */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('backend did not become healthy within 60 seconds');
}

async function targetRows(port) {
  const response = await fetch(`http://127.0.0.1:${port}/__log`, { signal: AbortSignal.timeout(2000) });
  if (!response.ok) return [];
  return response.json();
}

async function waitForTargetRows(port, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let rows = [];
  while (Date.now() < deadline) {
    rows = await targetRows(port).catch(() => []);
    if (rows.some((row) => String(row.url).includes('/realtime'))) return rows;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return rows;
}

async function main() {
  const env = readEnvFile(process.env.BENCH_ENV_FILE);
  const apiBase = env.BENCH_API_URL || env.ICP_API_BASE_URL || 'http://localhost:4788/api/v1';
  const superToken = env.BENCH_SUPER_ADMIN_TOKEN || env.ICP_AUTH_TOKEN || env.SUPER_ADMIN_TOKEN;
  if (!superToken) throw new Error('secure benchmark env file has no Super Admin token');
  if (!['localhost', '127.0.0.1', '::1'].includes(new URL(apiBase).hostname)) throw new Error('API URL must be localhost');
  const networkProject = docker('network', ['inspect', '-f', '{{ index .Labels "com.docker.compose.project" }}', NETWORK]);
  if (networkProject !== PROJECT) throw new Error('scenario network is not owned by icp-qa');
  if (spawnSync('docker', ['inspect', TARGET], { stdio: 'ignore' }).status === 0) throw new Error(`${TARGET} already exists; refusing to touch a pre-existing target`);

  const browserPackages = [path.join(ROOT, 'frontend/package.json'), path.resolve(ROOT, '../integration-control-plane/frontend/package.json')];
  let chromium;
  for (const packageFile of browserPackages) {
    try { chromium = createRequire(packageFile)('playwright-core').chromium; break; } catch { /* check the sibling checkout */ }
  }
  if (!chromium) throw new Error('playwright-core is unavailable from the workspace and sibling frontend node_modules');
  const targetImage = env.BENCH_TARGET_IMAGE || 'node:20-alpine';
  const targetDir = path.join(ROOT, 'tools/scenarios');
  let targetPort;
  const targetUrl = `http://${TARGET}:8787`;
  const startedAt = new Date();
  const code = `RT_${Date.now()}`;
  const integrationName = `realtime chaos ${startedAt.toISOString()}`;
  let orgId;
  let orgToken;
  let integrationId;
  let context;
  let browser;
  let killRc = null;
  let result;
  try {
    docker('run', ['-d', '--name', TARGET, '--label', 'com.docker.compose.project=icp-qa', '--network', NETWORK, '-p', '127.0.0.1::8787', '-v', `${targetDir}:/app:ro`, '-e', 'PORT=8787', targetImage, 'node', '/app/target.js']);
    const mapping = docker('port', [TARGET, '8787/tcp']);
    const match = mapping.match(/127\.0\.0\.1:(\d+)/);
    if (!match) throw new Error('scenario target did not publish a localhost-only port');
    targetPort = Number(match[1]);
    const created = await api(apiBase, superToken, 'POST', '/admin/orgs', { name: integrationName, code });
    orgId = created.org.orgId;
    await api(apiBase, superToken, 'PUT', `/admin/orgs/${orgId}`, { internalNetworkAllowlist: [TARGET] });
    orgToken = (await api(apiBase, superToken, 'POST', '/auth/impersonate', { orgId, role: 'ORG_ADMIN' })).accessToken;
    await api(apiBase, orgToken, 'PUT', `/event-sources/${orgId}`, { type: 'http_push', config: {} });
    const integration = await api(apiBase, orgToken, 'POST', `/outbound-integrations?orgId=${orgId}`, {
      name: integrationName,
      eventType: code,
      targetUrl: `${targetUrl}/realtime`,
      httpMethod: 'POST', scope: 'ENTITY_ONLY', outgoingAuthType: 'NONE', timeoutMs: 5000, retryCount: 0,
    });
    integrationId = integration.id || integration._id;
    browser = await chromium.launch({ headless: true, executablePath: findChromium(), args: ['--no-sandbox'] });
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Kolkata' });
    await context.addInitScript(({ token, scopedOrgId }) => {
      localStorage.setItem('integration_gateway_token', token);
      localStorage.setItem('integration_gateway_user', JSON.stringify({ id: 'chaos-retest', email: 'chaos-retest@localhost', role: 'ORG_ADMIN', orgId: scopedOrgId }));
      localStorage.setItem('integration_gateway_org_id', String(scopedOrgId));
      sessionStorage.setItem('integration_gateway_org_id', String(scopedOrgId));
      window.__realtimeProbe = { opens: 0, errors: 0 };
      const NativeEventSource = window.EventSource;
      window.EventSource = class extends NativeEventSource {
        constructor(...args) {
          super(...args);
          this.addEventListener('open', () => { window.__realtimeProbe.opens += 1; });
          this.addEventListener('error', () => { window.__realtimeProbe.errors += 1; });
        }
      };
    }, { token: orgToken, scopedOrgId: orgId });
    const page = await context.newPage();
    let navigationCount = 0;
    page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigationCount += 1; });
    await page.goto(`${FRONTEND}/logs?orgId=${orgId}&dateRange=all`, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    await page.waitForFunction(() => window.__realtimeProbe?.opens >= 1, null, { timeout: 20_000 });
    const initialNavigationCount = navigationCount;
    await api(apiBase, orgToken, 'POST', `/events/push?orgId=${orgId}`, {
      eventType: code, payload: { probe: 'realtime-no-refresh' }, entityId: `realtime-${Date.now()}`,
    });
    await page.getByText(integrationName, { exact: false }).first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
    const visibleText = await page.locator('body').innerText().catch(() => '');
    const deliveryVisible = visibleText.includes(integrationName) || visibleText.includes(code);
    const navigationsBeforeKill = navigationCount;
    const targetLog = await waitForTargetRows(targetPort);
    const matchingTargetRows = targetLog.filter((row) => String(row.url).includes('/realtime'));

    docker('kill', ['--signal=KILL', BACKEND]);
    killRc = 0;
    docker('start', [BACKEND]);
    const health = await waitForHealth(apiBase);
    await page.waitForFunction(() => window.__realtimeProbe?.opens >= 2, null, { timeout: 30_000 }).catch(() => {});
    const streamStats = await page.evaluate(() => ({ ...window.__realtimeProbe }));
    const navigationsAfterRestart = navigationCount;
    result = {
      orgId,
      integrationId,
      deliveryVisibleWithoutRefresh: deliveryVisible && navigationsBeforeKill === initialNavigationCount,
      initialStreamOpen: true,
      backendKillSignal: 'SIGKILL',
      streamStats,
      streamReconnected: streamStats.opens >= 2 && streamStats.errors >= 1,
      navigationsBeforeKill,
      navigationsAfterRestart,
      targetRequests: matchingTargetRows.length,
      targetPayloadBytes: matchingTargetRows[0]?.bodyBytes || 0,
      stackHealthyAfterRestart: health.status === 'healthy',
    };
  } finally {
    if (context) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    if (orgId) {
      if (orgToken && integrationId) await api(apiBase, orgToken, 'DELETE', `/outbound-integrations/${integrationId}?orgId=${orgId}`).catch(() => {});
      if (orgToken) await api(apiBase, orgToken, 'DELETE', `/event-sources/${orgId}`).catch(() => {});
      await api(apiBase, superToken, 'DELETE', `/admin/orgs/${orgId}?force=true`).catch(() => {});
    }
    if (spawnSync('docker', ['inspect', TARGET], { stdio: 'ignore' }).status === 0) {
      const running = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', TARGET], { encoding: 'utf8' });
      if (running.stdout.trim() === 'true') docker('stop', [TARGET]);
      docker('rm', [TARGET]);
    }
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result?.deliveryVisibleWithoutRefresh || !result?.streamReconnected || result?.targetRequests !== 1 || !result?.stackHealthyAfterRestart) process.exitCode = 1;
}

if (require.main === module) main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
module.exports = { main };
