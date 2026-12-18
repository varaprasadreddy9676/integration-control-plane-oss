// Performance baseline for the console (issue #13).
//
//   npm run perf:baseline
//
// Runs the synthetic review API (busy scenario), builds the console for production
// (`vite build`), serves it with `vite preview`, and measures it in headless Chrome with
// playwright-core. Writes docs/perf/baseline-2026-12.json and a markdown summary next to it.
// Nothing here changes the app. Method notes: docs/perf/README.md.
//
// Environment (all optional):
//   PERF_SCENARIO        review scenario to serve (default busy)
//   PERF_COLD_RUNS       cold loads per route (default 5)
//   PERF_WARM_RUNS       warm open-row measurements (default 15)
//   PERF_TYPING_ROUNDS   rounds of typing in list search (default 5)
//   PERF_IDLE_MINUTES    idle time before the idle memory sample (default 30)
//   PERF_CYCLES          open/close cycles of a delivery detail (default 100)
//   PERF_CPU_SLOWDOWN    CPU throttling factor (default 1 = none)
//   PERF_OUT_DIR         output folder (default <repo>/docs/perf)
//   PERF_NAME            output file name without extension (default baseline-2026-12)
//   CHROME_PATH          Chrome or Edge executable (auto-detected otherwise)
//   PERF_FROM_JSON       re-render the markdown from an existing result .json (no measuring)
//   PERF_QUICK=1         smoke settings: 2 cold runs, 3 warm runs, 1 typing round, 0.1 idle minutes, 5 cycles

import { spawn, execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';

const frontendRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = dirname(frontendRoot);
const quick = process.env.PERF_QUICK === '1';
const num = (name, fallback, quickValue) => {
  if (process.env[name] !== undefined) return Number(process.env[name]);
  return quick && quickValue !== undefined ? quickValue : fallback;
};
const cfg = {
  scenario: process.env.PERF_SCENARIO || 'busy',
  coldRuns: num('PERF_COLD_RUNS', 5, 2),
  warmRuns: num('PERF_WARM_RUNS', 15, 3),
  typingRounds: num('PERF_TYPING_ROUNDS', 5, 1),
  idleMinutes: num('PERF_IDLE_MINUTES', 30, 0.1),
  cycles: num('PERF_CYCLES', 100, 5),
  cpuSlowdown: num('PERF_CPU_SLOWDOWN', 1),
  outDir: process.env.PERF_OUT_DIR || join(repoRoot, 'docs', 'perf'),
  name: process.env.PERF_NAME || 'baseline-2026-12',
  apiPort: Number(process.env.PERF_API_PORT || 3571),
  appPort: Number(process.env.PERF_APP_PORT || 4571),
};
const ORG = '?orgId=33';

// --- small helpers ---------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n, d = 1) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);
const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
};
const median = (values) => percentile(values, 50);
const stats = (values) => ({
  runs: values.length,
  p50: round(percentile(values, 50)),
  p75: round(percentile(values, 75)),
  max: round(values.length ? Math.max(...values) : null),
  values: values.map((v) => round(v)),
});
const log = (...args) => console.log(`[perf ${new Date().toISOString().slice(11, 19)}]`, ...args);

async function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* try the next one */
    }
  }
  throw new Error('No Chrome or Edge found. Set CHROME_PATH to a Chrome/Chromium executable.');
}

function gitSha() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot }).toString().trim();
  } catch {
    return 'unknown';
  }
}

// --- what "useful data" means on each route, evaluated inside the page -------------
// Each predicate returns true once real fixture data is on screen.
const READY = {
  dashboard: `(() => {
    const tile = document.querySelector('[aria-label^="View details for Deliveries"]');
    return Boolean(tile && /:\\s*[0-9]/.test(tile.getAttribute('aria-label') || ''));
  })()`,
  integrations: `document.querySelectorAll('.ant-table-tbody tr.ant-table-row').length >= 10`,
  logs: `document.querySelectorAll('.ant-table-tbody tr.ant-table-row').length >= 10`,
};
const ROUTES = {
  dashboard: `/dashboard${ORG}`,
  integrations: `/integrations?tab=outbound&orgId=33`,
  logs: `/logs${ORG}`,
};

// Installed before any page script: records long tasks, event timings and the first time
// the route's data predicate holds (measured from navigation start).
const instrumentation = (readySource) => `
(() => {
  const perf = (window.__perf = { longTasks: [], events: [], readyAt: null });
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) perf.longTasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) perf.events.push({ name: e.name, duration: e.duration, interactionId: e.interactionId });
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  } catch {}
  const ready = () => { try { return Boolean(${readySource}); } catch { return false; } };
  const check = () => {
    if (perf.readyAt === null && ready()) { perf.readyAt = performance.now(); return; }
    if (perf.readyAt === null) requestAnimationFrame(check);
  };
  document.addEventListener('DOMContentLoaded', () => requestAnimationFrame(check));
})();`;

// --- servers ----------------------------------------------------------------------
async function startApi() {
  const child = spawn(process.execPath, [join(frontendRoot, 'scripts', 'review-fixture-server.mjs')], {
    cwd: frontendRoot,
    env: { ...process.env, REVIEW_SCENARIO: cfg.scenario, REVIEW_API_ONLY: '1', REVIEW_API_PORT: String(cfg.apiPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error('Fixture API did not start in 30 s')), 30000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('Synthetic fixture API')) {
        clearTimeout(timer);
        resolveReady();
      }
    });
    child.on('exit', (code) => reject(new Error(`Fixture API exited early (${code})`)));
  });
  return child;
}

async function buildAndServe(distDir) {
  const apiBase = `http://127.0.0.1:${cfg.apiPort}/api/v1`;
  process.env.VITE_API_BASE_URL = apiBase;
  process.env.VITE_API_BASE_URL_val = '';
  log('building the console for production (vite build)');
  const started = Date.now();
  await build({
    root: frontendRoot,
    logLevel: 'warn',
    build: { outDir: distDir, emptyOutDir: true },
  });
  const buildSeconds = round((Date.now() - started) / 1000);
  const server = await preview({
    root: frontendRoot,
    logLevel: 'warn',
    build: { outDir: distDir },
    preview: { host: '127.0.0.1', port: cfg.appPort, strictPort: true },
  });
  return { server, buildSeconds, baseUrl: `http://127.0.0.1:${cfg.appPort}` };
}

// --- browser session ----------------------------------------------------------------
async function newSession(browser, baseUrl, storageState, readySource) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, storageState });
  await context.addInitScript(() => {
    localStorage.setItem('themeMode', 'light');
    localStorage.setItem('density', 'middle');
  });
  if (readySource) await context.addInitScript(instrumentation(readySource));
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Performance.enable');
  if (cfg.cpuSlowdown > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cfg.cpuSlowdown });
  const net = { requests: [], bytes: 0, apiRequests: 0, apiBytes: 0 };
  const pending = new Map();
  cdp.on('Network.requestWillBeSent', (e) => pending.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => {
    const url = pending.get(e.requestId) || '';
    const isApi = url.includes('/api/v1/');
    net.requests.push(url);
    net.bytes += e.encodedDataLength || 0;
    if (isApi) {
      net.apiRequests += 1;
      net.apiBytes += e.encodedDataLength || 0;
    }
  });
  const resetNet = () => Object.assign(net, { requests: [], bytes: 0, apiRequests: 0, apiBytes: 0 });
  return { context, page, cdp, net, resetNet, baseUrl };
}

async function login(browser, baseUrl) {
  for (let attempt = 1; ; attempt += 1) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await context.newPage();
      await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
      // Fixture-only credentials; the review API accepts anything.
      await page.getByLabel('Email').fill('review.admin@example.test');
      await page.getByLabel('Password').fill('local-fixture-only');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.waitForURL(/dashboard|admin/, { timeout: 30000, waitUntil: 'commit' });
      return await context.storageState();
    } catch (error) {
      if (attempt >= 3) throw error;
      log(`login attempt ${attempt} failed (${error.message.split('\n')[0]}); retrying`);
    } finally {
      await context.close();
    }
  }
}

async function waitQuiet(session, quietMs = 800, maxMs = 15000) {
  const started = Date.now();
  let last = session.net.requests.length;
  let lastChange = Date.now();
  while (Date.now() - started < maxMs) {
    await sleep(100);
    if (session.net.requests.length !== last) {
      last = session.net.requests.length;
      lastChange = Date.now();
    }
    if (Date.now() - lastChange >= quietMs) return;
  }
}

async function heap(session) {
  await session.cdp.send('HeapProfiler.enable');
  await session.cdp.send('HeapProfiler.collectGarbage');
  await session.cdp.send('HeapProfiler.collectGarbage');
  const { metrics } = await session.cdp.send('Performance.getMetrics');
  const get = (name) => metrics.find((m) => m.name === name)?.value ?? null;
  return {
    jsHeapUsedMB: round(get('JSHeapUsedSize') / 1048576, 2),
    domNodes: get('Nodes'),
    eventListeners: get('JSEventListeners'),
  };
}

// --- measurements -----------------------------------------------------------------------
async function coldLoads(browser, baseUrl, state, route) {
  const first = [];
  const longTaskCounts = [];
  const blocking = [];
  const requests = [];
  const bytes = [];
  const apiRequests = [];
  const apiBytes = [];
  for (let i = 0; i < cfg.coldRuns; i += 1) {
    const session = await newSession(browser, baseUrl, state, READY[route]);
    await session.page.goto(`${baseUrl}${ROUTES[route]}`, { waitUntil: 'commit' });
    await session.page.waitForFunction(() => window.__perf?.readyAt !== null && window.__perf?.readyAt !== undefined, undefined, {
      timeout: 60000,
      polling: 50,
    });
    await waitQuiet(session, 1000, 10000);
    const perf = await session.page.evaluate(() => window.__perf);
    const lt = perf.longTasks.filter((t) => t.start < perf.readyAt + 1000);
    first.push(perf.readyAt);
    longTaskCounts.push(lt.length);
    blocking.push(lt.reduce((sum, t) => sum + Math.max(0, t.duration - 50), 0));
    requests.push(session.net.requests.length);
    bytes.push(session.net.bytes);
    apiRequests.push(session.net.apiRequests);
    apiBytes.push(session.net.apiBytes);
    await session.context.close();
  }
  return {
    firstUsefulDataMs: stats(first),
    longTasksOver50ms: { runs: longTaskCounts.length, median: median(longTaskCounts), values: longTaskCounts },
    totalBlockingTimeMs: stats(blocking),
    requests: { median: median(requests), values: requests },
    transferredKB: { median: round(median(bytes) / 1024), values: bytes.map((b) => round(b / 1024)) },
    apiRequests: { median: median(apiRequests), values: apiRequests },
    apiTransferredKB: { median: round(median(apiBytes) / 1024, 1), values: apiBytes.map((b) => round(b / 1024, 1)) },
  };
}

async function loadWarm(browser, baseUrl, state, route) {
  const session = await newSession(browser, baseUrl, state, READY[route]);
  await session.page.goto(`${baseUrl}${ROUTES[route]}`, { waitUntil: 'commit' });
  await session.page.waitForFunction(() => window.__perf?.readyAt != null, undefined, { timeout: 60000, polling: 50 });
  await waitQuiet(session, 1000, 10000);
  return session;
}

/** Typing in the list search: event latency (p75) and the requests one search causes. */
async function typingInLogs(browser, baseUrl, state) {
  const session = await loadWarm(browser, baseUrl, state, 'logs');
  const { page } = session;
  const box = page.getByRole('searchbox', { name: 'Search delivery logs' }).or(page.getByPlaceholder('Search delivery logs')).first();
  await box.waitFor({ state: 'visible', timeout: 30000 });
  await page.evaluate(() => {
    window.__perf.events = [];
  });
  // A different term each round, so the app's query cache cannot answer for us.
  const terms = ['partner 05', 'partner 07', 'partner 09', 'partner 11', 'partner 03', 'partner 02', 'partner 04'];
  let keystrokes = 0;
  const perSearch = [];
  for (let attempt = 0; attempt < cfg.typingRounds; attempt += 1) {
    await box.fill('');
    await waitQuiet(session, 800, 10000);
    session.resetNet();
    const text = terms[attempt % terms.length];
    await box.click();
    await page.keyboard.type(text, { delay: 70 });
    keystrokes += text.length;
    await waitQuiet(session, 1000, 10000);
    perSearch.push({ apiRequests: session.net.apiRequests, apiKB: round(session.net.apiBytes / 1024, 1) });
  }
  const events = await page.evaluate(() => window.__perf.events);
  // Browsers only report events slower than 16 ms; count the rest as 16 ms (an upper bound).
  const keyEvents = events.filter((e) => ['keydown', 'keypress', 'keyup', 'input'].includes(e.name));
  const slow = keyEvents.map((e) => e.duration);
  const totalKeyEvents = keystrokes * 3; // keydown, keypress/input, keyup per character
  const padded = [...slow, ...Array(Math.max(0, totalKeyEvents - slow.length)).fill(16)];
  await session.context.close();
  return {
    keystrokes,
    keyEventsSlowerThan16ms: slow.length,
    inputResponseMs: { p50: round(percentile(padded, 50)), p75: round(percentile(padded, 75)), max: round(Math.max(...padded)) },
    perSearch,
    requestsPerSearch: median(perSearch.map((s) => s.apiRequests)),
  };
}

async function openRowInLogs(browser, baseUrl, state) {
  const session = await loadWarm(browser, baseUrl, state, 'logs');
  const { page } = session;
  const rows = page.locator('.ant-table-tbody tr.ant-table-row');
  await rows.first().waitFor({ state: 'visible' });
  await page.evaluate(() => {
    window.__perf.events = [];
  });
  const times = [];
  for (let i = 0; i < cfg.warmRuns; i += 1) {
    const index = i % 8;
    const row = rows.nth(index);
    const label = (await row.locator('td').nth(2).innerText().catch(() => '')) || '';
    const t0 = await page.evaluate(() => performance.now());
    await row.locator('td').nth(1).click();
    await page.waitForFunction(
      () => {
        const panel = document.querySelector('.logs-inspector, .logs-detail-drawer');
        return Boolean(panel && panel.getBoundingClientRect().width > 0 && !panel.querySelector('.ant-spin-spinning'));
      },
      undefined,
      { timeout: 30000, polling: 'raf' }
    );
    const t1 = await page.evaluate(() => performance.now());
    times.push(t1 - t0);
    void label;
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.logs-inspector, .logs-detail-drawer'), undefined, { timeout: 10000 }).catch(() => undefined);
  }
  const events = await page.evaluate(() => window.__perf.events.filter((e) => ['click', 'pointerdown', 'pointerup', 'mousedown', 'mouseup'].includes(e.name)));
  const clickCount = cfg.warmRuns * 5;
  const slow = events.map((e) => e.duration);
  const padded = [...slow, ...Array(Math.max(0, clickCount - slow.length)).fill(16)];
  await session.context.close();
  return {
    warmListToDetailUsableMs: stats(times),
    openRowInputResponseMs: { p50: round(percentile(padded, 50)), p75: round(percentile(padded, 75)), max: round(Math.max(...padded)) },
  };
}

async function dashboardUpdate(browser, baseUrl, state) {
  const session = await loadWarm(browser, baseUrl, state, 'dashboard');
  const { page } = session;
  const perUpdate = [];
  for (let i = 0; i < Math.max(3, cfg.typingRounds); i += 1) {
    session.resetNet();
    await page.getByRole('button', { name: 'Refresh dashboard data' }).click();
    await waitQuiet(session, 1000, 15000);
    perUpdate.push({ apiRequests: session.net.apiRequests, apiKB: round(session.net.apiBytes / 1024, 1) });
  }
  await session.context.close();
  return { perUpdate, requestsPerUpdate: median(perUpdate.map((u) => u.apiRequests)) };
}

async function memory(browser, baseUrl, state) {
  const session = await loadWarm(browser, baseUrl, state, 'logs');
  const { page } = session;
  const rows = page.locator('.ant-table-tbody tr.ant-table-row');
  await rows.first().waitFor({ state: 'visible' });
  const start = await heap(session);

  log(`${cfg.cycles} open/close cycles of a delivery detail`);
  for (let i = 0; i < cfg.cycles; i += 1) {
    await rows.nth(i % 8).locator('td').nth(1).click();
    await page.waitForSelector('.logs-inspector, .logs-detail-drawer', { state: 'visible', timeout: 30000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.logs-inspector, .logs-detail-drawer'), undefined, { timeout: 10000 }).catch(() => undefined);
  }
  await waitQuiet(session, 500, 5000);
  const afterCycles = await heap(session);

  log(`idle for ${cfg.idleMinutes} minutes`);
  session.resetNet();
  const idleStart = Date.now();
  await sleep(cfg.idleMinutes * 60_000);
  const idleRequests = session.net.apiRequests;
  const idleByPath = {};
  for (const url of session.net.requests.filter((u) => u.includes('/api/v1/'))) {
    const path = new URL(url).pathname.replace(/^.*\/api\/v1/, '');
    idleByPath[path] = (idleByPath[path] || 0) + 1;
  }
  const afterIdle = await heap(session);
  await session.context.close();
  return {
    start,
    after100OpenCloseCycles: { cycles: cfg.cycles, ...afterCycles },
    afterIdle: { idleMinutes: cfg.idleMinutes, idleSecondsMeasured: round((Date.now() - idleStart) / 1000), apiRequestsWhileIdle: idleRequests, apiRequestsWhileIdleByPath: idleByPath, ...afterIdle },
    heapGrowthCyclesMB: round(afterCycles.jsHeapUsedMB - start.jsHeapUsedMB, 2),
    heapGrowthIdleMB: round(afterIdle.jsHeapUsedMB - afterCycles.jsHeapUsedMB, 2),
  };
}

// --- report -------------------------------------------------------------------------------
function markdown(r) {
  const row = (name, s) => `| ${name} | ${s.p50} | ${s.p75} | ${s.max} | ${s.runs} |`;
  const lines = [];
  lines.push(`# Console performance baseline (${r.meta.name})`);
  lines.push('');
  lines.push('Measured before the redesign so later phases compare against numbers, not memory. Rerun with `npm run perf:baseline` from `frontend/`; method in [README.md](README.md).');
  lines.push('');
  lines.push('## Setup');
  lines.push('');
  lines.push(`- Commit: \`${r.meta.commit}\` · measured ${r.meta.measuredAt}`);
  lines.push(`- Machine: ${r.meta.machine.cpuModel}, ${r.meta.machine.cpuCount} logical cores, ${r.meta.machine.memoryGB} GB RAM, ${r.meta.machine.platform}`);
  lines.push(`- Browser: ${r.meta.browser} (headless, fresh context per cold run, 1440×900)`);
  lines.push(`- Network profile: ${r.meta.networkProfile}`);
  lines.push(`- CPU throttling: ${r.meta.cpuSlowdown === 1 ? 'none' : `${r.meta.cpuSlowdown}× slowdown`}`);
  lines.push(`- Fixture scenario: \`${r.meta.scenario}\` (${r.meta.scenarioSummary})`);
  lines.push(`- Build: \`vite build\` + \`vite preview\` (production, ${r.meta.buildSeconds} s to build)`);
  lines.push(`- Runs: ${r.meta.settings.coldRuns} cold loads per route, ${r.meta.settings.warmRuns} warm opens, ${r.meta.settings.typingRounds} typing rounds, ${r.meta.settings.idleMinutes} min idle, ${r.meta.settings.cycles} open/close cycles${r.meta.quick ? ' (**quick smoke settings; not a real baseline**)' : ''}`);
  lines.push('');
  lines.push('## Cold first useful data (ms, no cache)');
  lines.push('');
  lines.push('| Route | p50 | p75 | max | runs |');
  lines.push('|---|---|---|---|---|');
  for (const [route, data] of Object.entries(r.cold)) lines.push(row(route, data.firstUsefulDataMs));
  lines.push('');
  lines.push('Target later: < 2000 ms.');
  lines.push('');
  lines.push('## Per route load: requests, bytes, long tasks');
  lines.push('');
  lines.push('| Route | Requests (median) | Transferred KB | API requests | API KB | Long tasks > 50 ms | Total blocking ms (p50) |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const [route, d] of Object.entries(r.cold)) {
    lines.push(`| ${route} | ${d.requests.median} | ${d.transferredKB.median} | ${d.apiRequests.median} | ${d.apiTransferredKB.median} | ${d.longTasksOver50ms.median} | ${d.totalBlockingTimeMs.p50} |`);
  }
  lines.push('');
  lines.push('## Interaction');
  lines.push('');
  lines.push('| Measure | p50 | p75 | max | note |');
  lines.push('|---|---|---|---|---|');
  lines.push(`| Typing in logs search, event response (ms) | ${r.typing.inputResponseMs.p50} | ${r.typing.inputResponseMs.p75} | ${r.typing.inputResponseMs.max} | target later p75 < 100; events under 16 ms counted as 16 |`);
  lines.push(`| Opening a row, event response (ms) | ${r.openRow.openRowInputResponseMs.p50} | ${r.openRow.openRowInputResponseMs.p75} | ${r.openRow.openRowInputResponseMs.max} | target later p75 < 100 |`);
  lines.push(`| Warm list → detail usable (ms) | ${r.openRow.warmListToDetailUsableMs.p50} | ${r.openRow.warmListToDetailUsableMs.p75} | ${r.openRow.warmListToDetailUsableMs.max} | target later < 500 |`);
  lines.push('');
  lines.push(`API requests per update: logs search **${r.typing.requestsPerSearch}** per search (median; the first search after load made ${r.typing.perSearch[0].apiRequests}), dashboard refresh **${r.dashboardUpdate.requestsPerUpdate}** per refresh.`);
  lines.push('');
  lines.push('## Memory (logs page, after forced garbage collection)');
  lines.push('');
  lines.push('| Point | JS heap MB | DOM nodes | Event listeners |');
  lines.push('|---|---|---|---|');
  lines.push(`| After first load | ${r.memory.start.jsHeapUsedMB} | ${r.memory.start.domNodes} | ${r.memory.start.eventListeners} |`);
  lines.push(`| After ${r.memory.after100OpenCloseCycles.cycles} open/close cycles | ${r.memory.after100OpenCloseCycles.jsHeapUsedMB} | ${r.memory.after100OpenCloseCycles.domNodes} | ${r.memory.after100OpenCloseCycles.eventListeners} |`);
  lines.push(`| After ${r.memory.afterIdle.idleMinutes} min idle | ${r.memory.afterIdle.jsHeapUsedMB} | ${r.memory.afterIdle.domNodes} | ${r.memory.afterIdle.eventListeners} |`);
  lines.push('');
  lines.push(`Heap change over the cycles: ${r.memory.heapGrowthCyclesMB} MB. Heap change while idle: ${r.memory.heapGrowthIdleMB} MB. API requests made by the browser while idle: **${r.memory.afterIdle.apiRequestsWhileIdle}** (${Object.entries(r.memory.afterIdle.apiRequestsWhileIdleByPath || {}).map(([p, n]) => `${p} ×${n}`).join(', ') || 'none'}). The fixture has no realtime stream, so these are reconnect attempts, not data polling.`);
  lines.push('');
  return `${lines.join('\n')}\n`;
}

// --- main ------------------------------------------------------------------------------------
if (process.env.PERF_FROM_JSON) {
  // Re-render the markdown summary from an existing result file (no measuring).
  const { readFile } = await import('node:fs/promises');
  const result = JSON.parse(await readFile(process.env.PERF_FROM_JSON, 'utf8'));
  const target = process.env.PERF_FROM_JSON.replace(/\.json$/, '.md');
  await writeFile(target, markdown(result));
  log(`wrote ${target}`);
  process.exit(0);
}
const chromePath = await findChrome();
const tempRoot = await mkdtemp(join(os.tmpdir(), 'icp-perf-'));
const distDir = join(tempRoot, 'dist');
let api;
let served;
let browser;
try {
  log(`scenario ${cfg.scenario}${quick ? ' (quick smoke settings)' : ''}`);
  api = await startApi();
  served = await buildAndServe(distDir);
  browser = await chromium.launch({
    headless: true,
    executablePath: chromePath,
    args: ['--enable-precise-memory-info', '--js-flags=--expose-gc', '--disable-background-timer-throttling'],
  });
  const state = await login(browser, served.baseUrl);

  const cold = {};
  for (const route of Object.keys(ROUTES)) {
    log(`cold loads: ${route}`);
    cold[route] = await coldLoads(browser, served.baseUrl, state, route);
  }
  log('typing in logs search');
  const typing = await typingInLogs(browser, served.baseUrl, state);
  log('opening a row');
  const openRow = await openRowInLogs(browser, served.baseUrl, state);
  log('dashboard refresh');
  const dashboardRefresh = await dashboardUpdate(browser, served.baseUrl, state);
  const mem = await memory(browser, served.baseUrl, state);

  const scenarioData = await fetch(`http://127.0.0.1:${cfg.apiPort}/api/v1/dashboard`).then((res) => res.json());
  const result = {
    meta: {
      name: cfg.name,
      commit: gitSha(),
      measuredAt: new Date().toISOString(),
      quick,
      machine: {
        cpuModel: os.cpus()[0]?.model?.trim() || 'unknown',
        cpuCount: os.cpus().length,
        memoryGB: round(os.totalmem() / 1024 ** 3, 1),
        platform: `${os.type()} ${os.release()} (${os.arch()})`,
        node: process.version,
      },
      browser: `${browser.version()} at ${chromePath}`,
      networkProfile: 'none: loopback, no throttling, no added latency (relative comparisons only)',
      cpuSlowdown: cfg.cpuSlowdown,
      scenario: cfg.scenario,
      scenarioSummary: `${scenarioData.integrationHealth?.length ?? '?'} integrations, ${scenarioData.totalDeliveries24h?.toLocaleString?.('en-US') ?? '?'} deliveries in 24 h`,
      buildSeconds: served.buildSeconds,
      settings: { coldRuns: cfg.coldRuns, warmRuns: cfg.warmRuns, typingRounds: cfg.typingRounds, idleMinutes: cfg.idleMinutes, cycles: cfg.cycles },
    },
    cold,
    typing,
    openRow,
    dashboardUpdate: dashboardRefresh,
    memory: mem,
  };
  await mkdir(cfg.outDir, { recursive: true });
  const jsonPath = resolve(cfg.outDir, `${cfg.name}.json`);
  const mdPath = resolve(cfg.outDir, `${cfg.name}.md`);
  await writeFile(jsonPath, `${JSON.stringify(result, null, 2)}\n`);
  await writeFile(mdPath, markdown(result));
  log(`wrote ${jsonPath}`);
  log(`wrote ${mdPath}`);
} finally {
  await browser?.close().catch(() => undefined);
  await new Promise((done) => (served?.server?.httpServer ? served.server.httpServer.close(() => done()) : done()));
  api?.kill();
  await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
}
process.exit(0);
