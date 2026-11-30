const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { percentiles, completionMetrics, checkParity, assertSyntheticOrg, classifyLimiter, openLoopSchedule } = require('../metrics');
const { loadProfile } = require('../profiles');
const { validateSafety } = require('../safety');
const { renderReport } = require('../report');
const { validateComposePrefix } = require('../run');

test('percentiles return exact nearest-rank values for known samples', () => {
  assert.deepEqual(percentiles([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), {
    min: 1, p50: 5, p90: 9, p95: 10, p99: 10, max: 10,
  });
  assert.deepEqual(percentiles([9, 1, 5]), { min: 1, p50: 5, p90: 9, p95: 9, p99: 9, max: 9 });
});

test('completion latency joins sent ids to target receive times and excludes lost or duplicate rows', () => {
  const result = completionMetrics(
    [{ id: 'a', intendedAt: '2026-01-01T00:00:00.000Z' }, { id: 'b', intendedAt: '2026-01-01T00:00:01.000Z' }, { id: 'lost', intendedAt: '2026-01-01T00:00:02.000Z' }],
    [{ id: 'a', receivedAt: '2026-01-01T00:00:00.100Z' }, { id: 'a', receivedAt: '2026-01-01T00:00:00.120Z' }, { id: 'b', receivedAt: '2026-01-01T00:00:01.250Z' }],
    [{ id: 'a', status: 'success' }, { id: 'b', status: 'delivered' }],
  );
  assert.equal(result.sentCount, 3);
  assert.equal(result.completedCount, 2);
  assert.equal(result.completionRate, 2 / 3);
  assert.equal(result.latencyMs.p50, 100);
  assert.equal(result.latencyMs.max, 250);
  assert.equal(result.duplicates, 1);
});

test('open-loop scheduler reports intended versus actual send drift', () => {
  const result = openLoopSchedule({ rate: 2, durationMs: 1000, startedAt: 1000, actualTimes: [1003, 1515] });
  assert.deepEqual(result.planned.map((row) => row.intendedAt), [1000, 1500]);
  assert.deepEqual(result.planned.map((row) => row.driftMs), [3, 15]);
  assert.equal(result.driftMs.p95, 15);
});

test('parity checker flags gaps and duplicates', () => {
  assert.equal(checkParity({ sent: 3, accepted: 3, receivedAtTarget: 2, executionLogs: 3, clickHouseRows: 3 }).pass, false);
  assert.equal(checkParity({ sent: 2, accepted: 2, receivedAtTarget: 2, executionLogs: 2, clickHouseRows: 2, duplicates: 1 }).pass, false);
  assert.equal(checkParity({ sent: 2, accepted: 2, receivedAtTarget: 2, executionLogs: 2, clickHouseRows: 2 }).pass, true);
});

test('synthetic cleanup refuses every real org id', () => {
  assert.equal(assertSyntheticOrg(999999), 999999);
  assert.equal(assertSyntheticOrg(-999999), -999999);
  assert.throws(() => assertSyntheticOrg(42), /Refusing synthetic-row cleanup/);
});

test('limiting-factor classifier identifies CPU, memory, and shipper bottlenecks', () => {
  assert.equal(classifyLimiter({ backend: { cpuPeakPercentOfLimit: 97 } }), 'backend CPU cap');
  assert.equal(classifyLimiter({ clickhouse: { memoryPeakPercentOfLimit: 92 } }), 'clickhouse memory cap');
  assert.equal(classifyLimiter({}, { maxSeconds: 3 }), 'log shipper lag');
});

test('profile parser accepts a known profile and validates its limits', () => {
  const profile = loadProfile('s');
  assert.equal(profile.backend.cpus, 1);
  assert.equal(profile.backend.memory, '1g');
  assert.throws(() => loadProfile('unknown'), /Unknown profile/);
  assert.throws(() => loadProfile('bad', { bad: { backend: { cpus: 0, memory: '1g' } } }), /cpus/);
  assert.throws(() => loadProfile('bad', { bad: { backend: { cpus: 1, memory: '1x' } } }), /memory/);
});

test('safety guard accepts local icptest and rejects remote or other projects', () => {
  assert.doesNotThrow(() => validateSafety('http://localhost:3645', 'icptest'));
  assert.throws(() => validateSafety('https://example.com', 'icptest'), /localhost/);
  assert.throws(() => validateSafety('http://127.0.0.1:3645', 'other'), /icptest/);
  assert.throws(() => validateSafety('http://[::1]:3645', 'icptest'), /localhost/);
  assert.throws(() => validateSafety('http://user:secret@localhost:3645', 'icptest'), /credentials/);
});

test('compose safety requires explicit icptest project and dedicated env file', () => {
  assert.doesNotThrow(() => validateComposePrefix(['compose', '-p', 'icptest', '--env-file', '/tmp/bench.env']));
  assert.throws(() => validateComposePrefix(['compose', '-p', 'other', '--env-file', '/tmp/bench.env']), /icptest/);
  assert.throws(() => validateComposePrefix(['compose', '-p', 'icptest']), /env-file/);
  assert.throws(() => validateComposePrefix(['compose', '-p', 'icptest', '--env-file', '.env']), /never accepted/);
});

test('report contains both result rows and writes a CSV', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-report-'));
  const results = path.join(tmp, 'results');
  fs.mkdirSync(results);
  for (const [profile, achieved] of [['s', 100], ['m', 180]]) {
    fs.writeFileSync(path.join(results, `${profile}.json`), JSON.stringify({
      fingerprint: { date: '2026-11-28T00:00:00.000Z', gitSha: 'abc' },
      profile, scenario: 'inbound', step: 10,
      metrics: { offeredRate: 120, achievedRate: achieved, successCount: achieved, errorCount: 0, latencyMs: { p50: 10, p95: 20, p99: 30 } },
      resources: { backend: { cpuPeakPercentOfLimit: 95, memoryPeakMB: 200 } },
    }));
  }
  const output = renderReport(results, tmp);
  assert.match(output.markdown, /\| s \|/);
  assert.match(output.markdown, /\| m \|/);
  assert.match(fs.readFileSync(output.csvPath, 'utf8'), /s,inbound,10,NOT MEASURED,120,100/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('mock target honors error and timeout rates within tolerance', async (t) => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'mock-target.js'), '--port', String(port), '--error-rate', '0.2', '--timeout-rate', '0.1', '--timeout-ms', '1000'], { stdio: 'ignore' });
  t.after(() => child.kill('SIGTERM'));
  await once(child, 'spawn');
  let ready = false;
  for (let i = 0; i < 50 && !ready; i += 1) {
    try { ready = (await fetch(`http://127.0.0.1:${port}/stats`)).ok; } catch {}
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(ready, true);
  let failures = 0;
  let timedOut = 0;
  const total = 120;
  for (let i = 0; i < total; i += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1200);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: '{}', signal: controller.signal });
      if (response.status >= 500) failures += 1;
      await response.arrayBuffer();
    } catch { timedOut += 1; }
    finally { clearTimeout(timeout); }
  }
  const stats = await (await fetch(`http://127.0.0.1:${port}/stats`)).json();
  assert.equal(stats.received, total);
  assert.ok(failures >= 10 && failures <= 38, `5xx count ${failures}`);
  assert.ok(timedOut >= 2 && timedOut <= 25, `timeout count ${timedOut}`);
});

test('mock target exposes per-event target receipt timestamps at /__log', async (t) => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'mock-target.js'), '--port', String(port)], { stdio: 'ignore' });
  t.after(() => child.kill('SIGTERM'));
  await once(child, 'spawn');
  let ready = false;
  for (let i = 0; i < 50 && !ready; i += 1) {
    try { ready = (await fetch(`http://127.0.0.1:${port}/health`)).ok; } catch {}
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(ready, true);
  await fetch(`http://127.0.0.1:${port}/ok`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payload: { id: 'unique-bench-id' } }) });
  const log = await (await fetch(`http://127.0.0.1:${port}/__log`)).json();
  assert.equal(log.events[0].id, 'unique-bench-id');
  assert.ok(Date.parse(log.events[0].receivedAt));
  assert.equal(log.events[0].status, 200);
});
