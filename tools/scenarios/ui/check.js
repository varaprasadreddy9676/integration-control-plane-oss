#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { collectSpecSecrets, containsSecret, cleanText, defaultUi, uiClassify, mergeUiResults } = require('./lib');

const ROOT = path.resolve(__dirname, '../../..');
const FRONTEND = process.env.SCENARIO_FRONTEND_URL || 'http://localhost:4745';
const FRONTEND_BASE = `${FRONTEND}/integration-gateway`;
const PAGE_TIMEOUT = 12_000;
const WATCHDOG = 18 * 60_000;
const UI_CONCURRENCY = Math.max(1, Math.min(8, Number(process.env.SCENARIO_UI_CONCURRENCY) || 5));

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--results') args.results = argv[++i];
    else throw new Error(`Unknown option: ${argv[i]}`);
  }
  if (!args.results) throw new Error('Usage: node tools/scenarios/ui/check.js --results <dir>');
  return args;
}

function findChromium() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  const cache = path.join(process.env.HOME || '', 'Library/Caches/ms-playwright');
  if (fs.existsSync(cache)) {
    const candidates = fs.readdirSync(cache).filter((name) => /^chromium(-headless-shell)?-/.test(name)).sort().reverse();
    for (const candidate of candidates) {
      const executable = path.join(cache, candidate, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium');
      if (fs.existsSync(executable)) return executable;
      const shell = path.join(cache, candidate, 'chrome-headless-shell-mac-arm64/chrome-headless-shell');
      if (fs.existsSync(shell)) return shell;
    }
  }
  const system = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (fs.existsSync(system)) return system;
  throw new Error('Chromium not found; set PLAYWRIGHT_CHROMIUM_EXECUTABLE');
}

function loadPlaywright() {
  const candidates = [path.join(ROOT, 'frontend/package.json')];
  const common = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' });
  if (common.status === 0 && common.stdout.trim()) {
    const commonPath = path.resolve(ROOT, common.stdout.trim());
    candidates.push(path.join(path.dirname(commonPath), 'frontend/package.json'));
  }
  for (const pkg of candidates) {
    try { return createRequire(pkg)('playwright-core'); } catch { /* try next */ }
  }
  return require('playwright-core');
}

function themeSecrets(spec) { return collectSpecSecrets(spec); }

async function inspectScenario(browser, result, spec, options) {
  const checks = [];
  const add = (name, pass, reason = '', severity) => checks.push({ name, pass: Boolean(pass), ...(reason ? { reason: String(reason).slice(0, 250) } : {}), ...(severity ? { severity } : {}) });
  if (!result.logId || !result.integrationId) {
    add('delivery-visible', false, 'Scenario result has no delivery log id and integration id; this scenario did not produce a trace in the backend runner.');
    return { id: result.id, classification: uiClassify(checks), checks, screenshots: [] };
  }
  const secretValues = themeSecrets(spec);
  const responses = [];
  const failures = [];
  const consoleErrors = [];
  const screenshots = [];
  const scrub = (value) => secretValues.reduce((text, secret) => text.split(secret).join('[REDACTED]'), String(value || ''));
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'no-preference', colorScheme: 'light', timezoneId: 'Asia/Kolkata' });
  await context.addInitScript(({ token, orgId }) => {
    localStorage.setItem('integration_gateway_token', token);
    localStorage.setItem('integration_gateway_user', JSON.stringify({ id: 'scenario-ui-check', email: 'scenario-ui@localhost', role: 'ORG_ADMIN', orgId }));
    localStorage.setItem('integration_gateway_org_id', String(orgId));
    sessionStorage.setItem('integration_gateway_org_id', String(orgId));
  }, { token: options.orgToken, orgId: options.orgId });
  const page = await context.newPage();
  page.setDefaultTimeout(PAGE_TIMEOUT);
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    let source = 'browser';
    try { const url = new URL(message.location().url); source = `${url.host}${url.pathname}`; } catch { /* no source URL */ }
    consoleErrors.push(`${scrub(message.text())} (${source})`);
  });
  page.on('pageerror', (error) => consoleErrors.push(scrub(error.message)));
  page.on('requestfailed', (request) => failures.push(`${request.method()} ${new URL(request.url()).pathname}: ${request.failure()?.errorText || 'failed'}`));
  page.on('response', async (response) => {
    const request = response.request();
    if (response.status() === 401) {
      const url = new URL(response.url());
      consoleErrors.push(`HTTP 401 ${request.method()} ${url.host}${url.pathname} (${request.resourceType()})`);
    }
    if (request.resourceType() === 'xhr' || request.resourceType() === 'fetch') {
      if (response.status() >= 400) failures.push(`${request.method()} ${new URL(response.url()).pathname}: HTTP ${response.status()}`);
      try { responses.push({ url: response.url(), body: await response.text() }); } catch { /* body is unavailable */ }
    }
  });
  const resultDir = path.resolve(options.results);
  const uiDir = path.join(resultDir, 'ui');
  fs.mkdirSync(uiDir, { recursive: true });
  const started = Date.now();
  try {
    const list = new URL(`${FRONTEND_BASE}/logs`);
    list.searchParams.set('orgId', String(options.orgId));
    list.searchParams.set('integrationId', String(result.integrationId));
    list.searchParams.set('dateRange', 'all');
    await page.goto(list.toString(), { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT });
    await page.locator('h1, h2, [role="heading"], table, main').first().waitFor({ state: 'visible', timeout: PAGE_TIMEOUT }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
    const listText = await page.locator('body').innerText().catch(() => '');
    const headings = await page.locator('h1').count();
    add('one-h1', headings === 1, `found ${headings}`);
    const unnamedControls = await page.locator('button, a[href]').evaluateAll((nodes) => {
      const labelledText = (node, id) => id ? node.ownerDocument.getElementById(id)?.textContent?.trim() || '' : '';
      const accessibleName = (node) => {
        const labelledBy = (node.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => labelledText(node, id)).join(' ').trim();
        if (node.getAttribute('aria-label')?.trim()) return node.getAttribute('aria-label').trim();
        if (labelledBy) return labelledBy;
        if (node.getAttribute('title')?.trim()) return node.getAttribute('title').trim();
        const text = String(node.innerText || node.textContent || '').trim();
        if (text) return text;
        return [...node.querySelectorAll('img[alt], svg title')].map((child) => child.getAttribute?.('alt') || child.textContent || '').join(' ').trim();
      };
      return nodes.map((node) => {
        const style = getComputedStyle(node);
        const visible = style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0 && node.getClientRects().length > 0 && !node.closest('[aria-hidden="true"]');
        return visible && !accessibleName(node) ? `${node.tagName.toLowerCase()}.${String(node.className?.baseVal || node.className || '').trim().replace(/\s+/g, '.')} ${node.outerHTML.slice(0, 180)}` : null;
      }).filter(Boolean);
    });
    add('accessible-control-names', unnamedControls.length === 0, `${unnamedControls.length} visible button/link controls have no accessible name${unnamedControls.length ? `: ${unnamedControls.join(' | ')}` : '.'}`);
    add('delivery-row', listText.includes(`scenario ${result.id}`) || listText.includes(result.integrationId), 'Integration row/name was not visible in the delivery logs list.');
    let expectedTime = null;
    if (result.createdAt) {
      const created = new Date(result.createdAt);
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(created).map((part) => [part.type, part.value]));
      expectedTime = `${parts.month} ${parts.day}, ${parts.year} ${parts.hour}:${parts.minute}`;
    }
    add('list-clean-text', cleanText(listText), 'List contains an undefined/null/NaN/object/date artifact or raw stack trace.');
    const listSecretSafe = !containsSecret({ text: listText, html: await page.locator('body').evaluate((el) => [...el.querySelectorAll('*')].flatMap((node) => [...node.attributes].map((a) => a.value))) }, secretValues) && !responses.some((response) => containsSecret(response.body, secretValues));
    add('list-secret-free', listSecretSafe, 'A seeded secret appeared in DOM text, attributes, or a fetched response.', 'BUG-SUSPECT');
    const row = page.getByRole('row').filter({ hasText: `scenario ${result.id}` }).first();
    if (await row.count()) {
      const rowText = await row.innerText();
      add('row-action-keyboard', await row.locator('button, a').count() === 0 || await row.locator('button, a').first().evaluate((el) => el.tabIndex >= 0), 'Delivery row actions are not keyboard reachable.');
    }
    add('no-network-failures', failures.length === 0, failures.slice(0, 3).join('; '));
    add('no-console-errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join('; '));
    add('no-horizontal-overflow-desktop', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Document overflows horizontally at 1440px.');
    const initialInteractiveMs = Date.now() - started;
    add('interactive-under-3s', initialInteractiveMs < 3000, `Observed ${initialInteractiveMs} ms from navigation start to list rendering.`);
    const screenshotDesktop = path.join(uiDir, `${result.id}-desktop.png`);
    if (listSecretSafe) {
      await page.screenshot({ path: screenshotDesktop, fullPage: true, timeout: PAGE_TIMEOUT });
      screenshots.push(path.relative(resultDir, screenshotDesktop));
    }
    await page.setViewportSize({ width: 390, height: 844 });
    add('list-no-horizontal-overflow-mobile', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Logs list overflows horizontally at 390px.');
    await page.setViewportSize({ width: 1440, height: 1000 });

    const detail = new URL(`${FRONTEND_BASE}/logs/${encodeURIComponent(result.logId)}`);
    detail.searchParams.set('orgId', String(options.orgId));
    await page.goto(detail.toString(), { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT });
    await page.locator('h1, h2, [role="heading"], main').first().waitFor({ state: 'visible', timeout: PAGE_TIMEOUT }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
    const detailText = await page.locator('body').innerText().catch(() => '');
    if (expectedTime) {
      const visibleInList = listText.includes(expectedTime);
      const visibleInDetail = detailText.includes(expectedTime);
      add('timestamp-timezone', visibleInList || visibleInDetail, `Expected Asia/Kolkata timestamp ${expectedTime} for backend ${result.createdAt}; visible in ${visibleInList ? 'list' : visibleInDetail ? 'detail' : 'neither view'}.`);
    } else add('timestamp-timezone', false, 'Backend result did not include a delivery timestamp for timezone comparison.');
    const actualStatus = result.uiStatus || result.actual;
    const expectedLabel = require('./lib').STATUS_LABELS[String(actualStatus).toUpperCase()];
    if (expectedLabel) {
      const labelPattern = new RegExp(expectedLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const statusBadge = page.locator('[data-status], [class*="status-badge"]').filter({ hasText: labelPattern }).first();
      add('status-badge', await statusBadge.count() > 0, `Expected a status badge labelled ${expectedLabel} for backend status ${actualStatus}.`);
      if (await statusBadge.count()) {
        const contrast = await statusBadge.evaluate((el) => {
          const rgb = (value) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
          let bgEl = el;
          while (bgEl && (getComputedStyle(bgEl).backgroundColor === 'rgba(0, 0, 0, 0)' || getComputedStyle(bgEl).backgroundColor === 'transparent')) bgEl = bgEl.parentElement;
          const bgColor = bgEl ? getComputedStyle(bgEl).backgroundColor : 'rgb(255, 255, 255)';
          const luminance = (value) => { const channels = rgb(value).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722; };
          const fg = luminance(getComputedStyle(el).color); const bg = luminance(bgColor);
          return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        });
        add('status-contrast', contrast >= 4.5, `Computed badge contrast ${Number(contrast).toFixed(2)}:1 (minimum 4.5:1).`);
      } else add('status-contrast', false, 'Could not locate a status badge on the delivery detail.');
    }
    const traceResponse = [...responses].reverse().find((response) => /\/logs\//.test(new URL(response.url).pathname) && new URL(response.url).pathname.endsWith(encodeURIComponent(result.logId)));
    let traceData = null;
    if (traceResponse) {
      try {
        const parsed = JSON.parse(traceResponse.body);
        traceData = parsed?.data || parsed?.log || parsed;
      } catch { /* report the UI details check as unavailable below */ }
    }
    add('trace-readable', !/not found|access denied|failed to load/i.test(detailText) && cleanText(detailText), 'Trace view did not show readable delivery details or contains invalid data text.');
    if (['unicode-rtl'].includes(result.id)) {
      const unicodeStrings = [];
      const collectUnicode = (value) => {
        if (typeof value === 'string' && /[^\u0000-\u007f]/.test(value)) unicodeStrings.push(value);
        else if (value && typeof value === 'object') Object.values(value).forEach(collectUnicode);
      };
      collectUnicode(spec.steps);
      const missingUnicode = unicodeStrings.filter((value) => !detailText.includes(value));
      add('unicode-rtl-rendering', unicodeStrings.length > 0 && missingUnicode.length === 0, missingUnicode.length ? 'One or more seeded Unicode/RTL values are missing or rendered incorrectly.' : `${unicodeStrings.length} Unicode values are visible.`);
    }
    if (['five-mb-log-bounds', 'five-mb', 'response-10mb', 'deep-50'].includes(result.id)) {
      add('large-or-deep-payload-truncated', /truncat|show more|expand|collapsed|preview|redacted|omitted/i.test(detailText), 'Large or deeply nested content has no visible truncation, redaction, or preview hint.');
    }
    if (['gzip-bomb-ratio', 'malformed-json-200', 'wrong-content-type'].includes(result.id)) {
      add('response-placeholder', /unavailable|binary|invalid|could not|no response body|not valid json|unsupported/i.test(detailText), 'Malformed or binary response has no readable placeholder.');
    }
    const storeInfo = options.logStore || {};
    add('trace-store-source', Boolean(storeInfo.logShipper), storeInfo.logShipper ? `health.logShipper=${JSON.stringify(storeInfo.logShipper)}; store kind=${storeInfo.kind || 'not exposed by /health'}` : storeInfo.reason || 'Backend log shipper source could not be identified.');
    const traceSecretSafe = !containsSecret({ text: detailText, attrs: await page.locator('body').evaluate((el) => [...el.querySelectorAll('*')].flatMap((node) => [...node.attributes].map((a) => a.value))) }, secretValues) && !responses.some((response) => containsSecret(response.body, secretValues));
    add('trace-secret-free', traceSecretSafe, 'A seeded secret appeared in trace DOM or fetched response.', 'BUG-SUSPECT');
    if (traceData && typeof traceData === 'object') {
      const attemptCount = Number(traceData.attemptCount || traceData.attempts?.length || 0);
      if (attemptCount) add('attempt-count', detailText.includes(`${attemptCount} attempt`), `Backend trace contains ${attemptCount} attempts.`);
      if (typeof traceData.responseStatus === 'number') add('response-code', detailText.includes(String(traceData.responseStatus)), `Backend response code was ${traceData.responseStatus}.`);
      const duration = Number(traceData.responseTimeMs ?? traceData.durationMs ?? traceData.duration);
      if (Number.isFinite(duration)) add('duration', detailText.includes(`${duration}ms`) || detailText.includes(`${duration} ms`), `Backend trace duration was ${duration} ms.`);
      if (Array.isArray(traceData.steps) && traceData.steps.length) {
        const missingStep = traceData.steps.find((step) => step.name && !detailText.includes(String(step.name)));
        add('steps-timeline', !missingStep, missingStep ? `Trace step not visible: ${missingStep.name}` : `${traceData.steps.length} backend trace steps were visible.`);
        const failedStep = traceData.steps.find((step) => /fail|error/i.test(String(step.status || '')) && step.errorMessage);
        if (failedStep) add('step-error-readable', detailText.includes(String(failedStep.errorMessage)), 'Backend step failure message is missing from the trace view.');
      }
    } else add('trace-backend-comparison', false, 'The trace API response was not captured, so attempts/code/duration/steps could not be compared.');
    if (String(result.uiStatus || result.actual).toUpperCase() === 'FAILED') {
      const replayButton = page.getByRole('button', { name: /replay|retry/i }).first();
      const replayRefusalVisible = /cannot replay (?:protected|redacted)|replay.{0,40}(?:refus|block|redact|protected)/i.test(detailText);
      if (replayRefusalVisible && (await replayButton.count() === 0 || !await replayButton.isEnabled())) {
        add('redacted-replay-refusal', true, 'Replay is disabled and the detail explains the protected or redacted values.');
      } else if (spec.expect?.secretMustNotAppear || secretValues.length) {
        add('redacted-replay-refusal', replayRefusalVisible, 'Failed secret-bearing delivery did not show a clear replay refusal message.');
      } else {
        const replay = replayButton;
        if (await replay.count() && await replay.isEnabled()) {
          const before = responses.length;
          await replay.click();
          const confirm = page.getByRole('button', { name: /replay|retry|confirm/i }).last();
          const replayRequest = page.waitForRequest((request) => /\/logs\/[^/?]+\/replay$/i.test(new URL(request.url()).pathname) && request.method() === 'POST', { timeout: 3000 }).catch(() => null);
          if (await confirm.count() && await confirm.isVisible()) await confirm.click();
          const observedRequest = await replayRequest;
          if (!observedRequest) await page.waitForTimeout(1200);
          const retryResponse = responses.slice(before).find((response) => /\/logs\/[^/?]+\/(retry|replay)/i.test(new URL(response.url).pathname));
          const updatedText = await page.locator('body').innerText().catch(() => '');
          add('failed-delivery-replay', Boolean(observedRequest || retryResponse) && !/failed to replay|replay failed/i.test(updatedText), observedRequest || retryResponse ? 'Replay request was issued and the UI updated.' : 'Replay action did not produce a retry request through the UI.');
        } else add('failed-delivery-replay', false, 'Failed delivery has no keyboard-accessible replay/retry action.');
      }
    }
    if (String(result.uiStatus || result.actual).toUpperCase() === 'FAILED' && Number(spec.expect?.attemptsAtLeast) > 1) {
      const dlq = new URL(`${FRONTEND_BASE}/dlq`);
      dlq.searchParams.set('orgId', String(options.orgId));
      await page.goto(dlq.toString(), { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT });
      await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
      const dlqText = await page.locator('body').innerText().catch(() => '');
      const dlqResponse = [...responses].reverse().find((response) => /\/dlq(?:\?|$)/i.test(new URL(response.url).pathname));
      let dlqEntries = [];
      if (dlqResponse) {
        try {
          const body = JSON.parse(dlqResponse.body);
          const candidates = body?.data || body?.entries || body?.items || body;
          if (Array.isArray(candidates)) dlqEntries = candidates;
        } catch { /* API response is unavailable for the row match */ }
      }
      const matchingDlq = dlqEntries.find((entry) => [entry.traceId, entry.executionLogId, entry.deliveryId, entry.logId].some((value) => String(value || '') === String(result.logId)));
      const visibleDlqId = String(matchingDlq?.dlqId || matchingDlq?._id || matchingDlq?.id || '');
      const dlqVisible = dlqText.includes(result.logId) || dlqText.includes(`scenario ${result.id}`) || (visibleDlqId.length >= 8 && dlqText.includes(visibleDlqId.slice(0, 8)));
      add('exhausted-delivery-in-dlq', Boolean(matchingDlq && dlqVisible), matchingDlq ? 'Matching DLQ entry was not visible in the list.' : 'No DLQ entry referenced the exhausted delivery.');
      await page.goto(detail.toString(), { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT });
      await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
    }
    add('trace-no-horizontal-overflow-desktop', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Trace view overflows horizontally at 1440px.');
    const desktopDetail = path.join(uiDir, `${result.id}-desktop.png`);
    if (traceSecretSafe) {
      await page.screenshot({ path: desktopDetail, fullPage: true, timeout: PAGE_TIMEOUT });
      const relDesktop = path.relative(resultDir, desktopDetail);
      if (!screenshots.includes(relDesktop)) screenshots.push(relDesktop);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(100);
    add('no-horizontal-overflow-mobile', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Trace view overflows horizontally at 390px.');
    const mobile = path.join(uiDir, `${result.id}-mobile.png`);
    if (traceSecretSafe) {
      await page.screenshot({ path: mobile, fullPage: true, timeout: PAGE_TIMEOUT });
      screenshots.push(path.relative(resultDir, mobile));
    }
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.evaluate(() => localStorage.setItem('themeMode', 'dark'));
    await page.reload({ waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT });
    await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
    const preferenceState = await page.evaluate(() => ({ dark: matchMedia('(prefers-color-scheme: dark)').matches, reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, mode: localStorage.getItem('themeMode'), background: getComputedStyle(document.body).backgroundColor }));
    add('theme-preferences', preferenceState.dark && preferenceState.reduced && preferenceState.mode === 'dark', `dark=${preferenceState.dark}; reduced-motion=${preferenceState.reduced}; app-mode=${preferenceState.mode}; background=${preferenceState.background}`);
    add('no-console-errors-preferences', consoleErrors.length === 0, consoleErrors.slice(0, 3).join('; '));
  } catch (error) {
    add('ui-pass-completed', false, error.message, /timeout|Target closed|crash/i.test(error.message) ? 'BUG-SUSPECT' : undefined);
  } finally {
    await context.close().catch(() => {});
  }
  return { id: result.id, classification: uiClassify(checks), checks, screenshots };
}

async function captureUnavailable(browser, result, spec, options) {
  const resultDir = path.resolve(options.results);
  const uiDir = path.join(resultDir, 'ui');
  fs.mkdirSync(uiDir, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Kolkata' });
  await context.addInitScript(({ token, orgId }) => {
    localStorage.setItem('integration_gateway_token', token);
    localStorage.setItem('integration_gateway_user', JSON.stringify({ id: 'scenario-ui-check', email: 'scenario-ui@localhost', role: 'ORG_ADMIN', orgId }));
    localStorage.setItem('integration_gateway_org_id', String(orgId));
  }, { token: options.orgToken, orgId: options.orgId });
  const page = await context.newPage();
  const shots = [];
  const responses = [];
  const secrets = collectSpecSecrets(spec);
  page.on('response', async (response) => {
    if (['xhr', 'fetch'].includes(response.request().resourceType())) {
      try { responses.push(await response.text()); } catch { /* body unavailable */ }
    }
  });
  try {
    await page.goto(`${FRONTEND_BASE}/logs?orgId=${encodeURIComponent(options.orgId)}&dateRange=all`, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT });
    await page.locator('h1, h2, [role="heading"], table, main').first().waitFor({ state: 'visible', timeout: PAGE_TIMEOUT }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
    const text = await page.locator('body').innerText().catch(() => '');
    const attrs = await page.locator('body').evaluate((el) => [...el.querySelectorAll('*')].flatMap((node) => [...node.attributes].map((a) => a.value))).catch(() => []);
    const safe = !containsSecret({ text, attrs }, secrets) && !responses.some((body) => containsSecret(body, secrets));
    const desktop = path.join(uiDir, `${result.id}-desktop.png`);
    if (safe) {
      await page.screenshot({ path: desktop, fullPage: true, timeout: PAGE_TIMEOUT });
      shots.push(path.relative(resultDir, desktop));
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = path.join(uiDir, `${result.id}-mobile.png`);
    if (safe) {
      await page.screenshot({ path: mobile, fullPage: true, timeout: PAGE_TIMEOUT });
      shots.push(path.relative(resultDir, mobile));
    }
  } catch { /* the failing scenario row still gets explicit UI evidence in the report */ }
  await context.close().catch(() => {});
  return { id: result.id, classification: 'FAIL', checks: [{ name: 'delivery-visible', pass: false, reason: 'Scenario result has no delivery log id; UI page was captured, but delivery representation cannot be matched.' }], screenshots: shots };
}

async function readStoreInfo(apiBase) {
  if (!apiBase) return { logShipper: null, kind: null, reason: 'SCENARIO_UI_API_BASE was not provided' };
  const base = new URL(apiBase);
  if (!['localhost', '127.0.0.1', '::1'].includes(base.hostname)) throw new Error('UI diagnostics are restricted to localhost API URLs');
  const healthUrl = new URL('/health', base.origin);
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(2500) });
    const data = await response.json();
    const rawShipper = data.logShipper ?? data.services?.logShipper ?? data.health?.logShipper ?? null;
    const logShipper = rawShipper && typeof rawShipper === 'object'
      ? Object.fromEntries(['kind', 'status', 'enabled', 'healthy', 'queueSize'].filter((key) => rawShipper[key] !== undefined).map((key) => [key, rawShipper[key]]))
      : rawShipper;
    const kind = data.logsStore?.kind ?? data.logStore?.kind ?? data.store?.kind ?? null;
    return { logShipper, kind, status: response.status, reason: logShipper && kind ? null : 'health response did not expose both logShipper and store kind' };
  } catch (error) { return { logShipper: null, kind: null, reason: `health read failed: ${error.message}` }; }
}

function writeIndex(resultDir, uiResults) {
  const escape = (value) => String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const rows = uiResults.flatMap((result) => (result.screenshots || []).map((shot) => `<article><h2>${escape(result.id)} · ${escape(result.classification)}</h2><a href="${escape(shot)}"><img src="${escape(shot)}" loading="lazy" alt="${escape(result.id)} ${escape(shot)}"></a><p>${(result.checks || []).filter((check) => !check.pass).map((check) => escape(`${check.name}: ${check.reason || 'failed'}`)).join('<br>')}</p></article>`));
  fs.writeFileSync(path.join(resultDir, 'ui/index.html'), `<!doctype html><meta charset="utf-8"><title>Scenario UI screenshots</title><style>body{font:14px system-ui;margin:24px;background:#111;color:#eee}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:18px}article{padding:12px;background:#222;border-radius:8px}img{width:100%;height:auto}h2{font-size:16px}</style><h1>Scenario UI screenshots</h1><main>${rows.join('')}</main>`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const resultsDir = path.resolve(options.results);
  const resultFile = path.join(resultsDir, 'results.json');
  const data = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  const orgToken = process.env.SCENARIO_UI_ORG_TOKEN;
  const orgId = process.env.SCENARIO_UI_ORG_ID || data.orgId;
  if (!orgToken || !orgId) throw new Error('UI check requires run-scoped SCENARIO_UI_ORG_TOKEN and SCENARIO_UI_ORG_ID; credentials are intentionally not stored in results.json.');
  const specsDir = path.join(ROOT, 'tools/scenarios/specs');
  const specs = new Map(fs.readdirSync(specsDir).filter((file) => file.endsWith('.json')).map((file) => { const spec = JSON.parse(fs.readFileSync(path.join(specsDir, file), 'utf8')); return [spec.id, spec]; }));
  let browser = null;
  let launchError = null;
  try { browser = await loadPlaywright().chromium.launch({ headless: true, executablePath: findChromium(), args: ['--no-sandbox'] }); }
  catch (error) { launchError = error.message; }
  const timer = setTimeout(() => { process.stderr.write('UI overall watchdog expired\n'); process.exit(2); }, WATCHDOG);
  const uiResults = new Array(data.results.length);
  const logStore = await readStoreInfo(process.env.SCENARIO_UI_API_BASE);
  try {
    let cursor = 0;
    const workerCount = Math.min(UI_CONCURRENCY, Math.max(1, data.results.length));
    const runOne = async (result) => {
      const spec = specs.get(result.id) || {};
      const config = { ...defaultUi(result), ...(spec.ui || {}) };
      if (result.uiExpected === false) {
        return { id: result.id, classification: 'PASS', checks: [{ name: 'ui-not-applicable', pass: true, reason: 'This scenario asserts an API rejection or control-plane behavior and correctly produces no delivery UI row.' }], screenshots: [] };
      }
      if (!browser) {
        return { id: result.id, classification: 'FAIL', checks: [{ name: 'browser-launch', pass: false, reason: `Could not launch local Chromium: ${launchError}` }], screenshots: [] };
      }
      if (config.kind !== 'delivery' || !result.logId) {
        return captureUnavailable(browser, result, spec, { ...options, results: resultsDir, orgToken, orgId });
      }
      return Promise.race([
        inspectScenario(browser, result, spec, { ...options, results: resultsDir, orgToken, orgId, logStore }),
        new Promise((resolve) => setTimeout(() => resolve({ id: result.id, classification: 'BUG-SUSPECT', checks: [{ name: 'page-timeout', pass: false, severity: 'BUG-SUSPECT', reason: 'Scenario UI check exceeded the page timeout.' }], screenshots: [] }), PAGE_TIMEOUT * 3)),
      ]);
    };
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (cursor < data.results.length) {
        const index = cursor++;
        uiResults[index] = await runOne(data.results[index]);
      }
    }));
  } finally { clearTimeout(timer); if (browser) await browser.close(); }
  const merged = mergeUiResults(data.results, uiResults);
  data.ui = { checkedAt: new Date().toISOString(), baseUrl: FRONTEND, logStore, results: uiResults };
  fs.writeFileSync(resultFile, `${JSON.stringify(data, null, 2)}\n`);
  const reportFile = path.join(resultsDir, 'report.md');
  let report = fs.readFileSync(reportFile, 'utf8');
  report = report.replace('| ID | Family | Expected | Actual | Result | Evidence | Duration |', '| ID | Family | Expected | Actual | Result | UI | Evidence | Duration |');
  report = report.replace('|---|---|---|---|---|---|---:|', '|---|---|---|---|---|---|---|---:|');
  for (const result of merged) {
    const ui = result.ui;
    const reason = (ui.checks || []).filter((check) => !check.pass).map((check) => `${check.name}: ${check.reason || 'failed'}`).join('; ') || 'All configured checks passed';
    const shots = (ui.screenshots || []).map((shot) => `[${path.basename(shot)}](ui/${path.basename(shot)})`).join(', ');
    const cell = `${ui.classification} — ${reason}${shots ? `; ${shots}` : ''}`.replace(/[|\r\n]+/g, ' ').slice(0, 500);
    const needle = `| ${result.id} |`;
    const lines = report.split('\n');
    const index = lines.findIndex((line) => line.startsWith(needle));
    if (index >= 0) {
      const columns = lines[index].split(' | ');
      columns.splice(5, 0, cell);
      lines[index] = columns.join(' | ');
      report = lines.join('\n');
    }
  }
  fs.writeFileSync(reportFile, report);
  writeIndex(resultsDir, uiResults);
  const totals = uiResults.reduce((counts, result) => (counts[result.classification]++, counts), { PASS: 0, FAIL: 0, 'BUG-SUSPECT': 0 });
  process.stdout.write(`UI results: ${totals.PASS} PASS, ${totals.FAIL} FAIL, ${totals['BUG-SUSPECT']} BUG-SUSPECT (${uiResults.length} scenarios); LOGS_STORE kind=${logStore.kind || 'unknown'}, logShipper=${logStore.logShipper ? JSON.stringify(logStore.logShipper) : 'unknown'}\n`);
}

if (require.main === module) main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
module.exports = { parseArgs, findChromium, main };
