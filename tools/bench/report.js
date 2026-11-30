'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { classifyLimiter } = require('./metrics');

function readResults(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.json')) files.push(full);
    }
  };
  walk(dir);
  return files.sort().map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
}
function csvCell(value) {
  const str = String(value ?? '');
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}
function rowMetric(run, key) {
  const steps = run.steps || [run];
  return steps.map((step) => step.metrics?.[key]).filter((v) => v !== undefined && v !== null).join('; ');
}
function limiter(run) {
  return run.limitingFactor || classifyLimiter(run.resources, run.shipperLag || {});
}
function fmt(value, digits = 2) {
  if (value === undefined || value === null || value === '') return '';
  const n = Number(value);
  return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(digits)) : String(value);
}
function renderReport(resultsDir, outputDir = path.dirname(resultsDir)) {
  const runs = readResults(resultsDir);
  const profileOrder = { xs: 0, s: 1, m: 2, l: 3 };
  runs.sort((a, b) => (profileOrder[a.profile] ?? 99) - (profileOrder[b.profile] ?? 99) || String(a.scenario).localeCompare(String(b.scenario)));
  const scenarios = [...new Set(runs.map((r) => r.scenario))].sort();
  const lines = [
    '# Benchmark results', '',
    '> Indicative results from one laptop and its Docker Desktop VM. They are not a capacity guarantee.', '',
    '## Methodology', '',
    'Runs use a single host, a Docker Desktop VM, and a mock target on the same Docker network. This introduces shared-host contention and does not model a geographically separate or independently provisioned partner. Results include client-side request latency where available; they do not establish production capacity, network behavior, cross-region latency, durable storage guarantees, or real partner performance. CPU and memory are sampled once per second and may miss short spikes. Percentiles use exact sorted samples with nearest-rank selection.', '',
    '## Publication summary', '',
    `Runs recorded: ${runs.length}. Runs flagged FAIL by per-event parity: ${runs.filter((run) => run.status === 'FAIL' || (run.steps || []).some((step) => step.dataLossCheck?.pass === false)).length}. Publish only rows with complete parity and review the raw JSON for open-loop send drift, completion rate, backlog drain, shipper lag, retries, DLQ, and cleanup evidence.`, '',
    'Caveats: coordinated omission is described by intended-versus-actual send drift; event latency starts at the actual send and ends at the successful target receipt. Docker sampling is one second, synthetic read data uses a reserved test org ID, and one-host mock results are not production capacity guarantees.', '',
  ];
  for (const scenario of scenarios) {
    lines.push(`## ${scenario}`, '');
    for (const run of runs.filter((r) => r.scenario === scenario && r.limitations?.length)) {
      lines.push(`> Run limitations (${run.profile}): ${run.limitations.join(' ')}`, '');
    }
    lines.push('| Profile | Step | Status | Offered/s | Achieved/s | Completion | Goodput/s | p50 ms | p95 ms | p99 ms | API trace p95 ms | CH summary p95 ms | CH trace p95 ms | Drain s | Shipper Drain s | Shipper Lag p95/max s | Max Backlog | Events/s per backend CPU core | What limited it |', '|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|');
    for (const run of runs.filter((r) => r.scenario === scenario)) {
      const steps = run.steps || [run];
      for (const step of steps) {
        const m = step.metrics || {};
        const lat = m.latencyMs || {};
        const completion = step.completion || {};
        const read = step.readLatency || {};
        const maxBacklog = step.backlog?.length ? Math.max(0, ...step.backlog.map((row) => Number(row.pendingEvents || 0))) : '';
        const lagP95 = step.shipperLag?.p95Seconds ?? run.shipperLag?.p95Seconds;
        const lagMax = step.shipperLag?.maxSeconds ?? run.shipperLag?.maxSeconds;
        const lagCell = lagP95 !== undefined && lagP95 !== null ? `${fmt(lagP95, 1)} / ${fmt(lagMax, 1)}` : '';
        const status = step.readLatency?.error ? 'FAIL' : step.dataLossCheck?.pass === false ? 'FAIL' : step.dataLossCheck?.pass === true ? 'PASS' : 'NOT MEASURED';
        lines.push(`| ${run.profile} | ${step.step ?? ''} | ${status} | ${fmt(m.offeredRate)} | ${fmt(m.achievedRate)} | ${fmt(completion.completionRate, 4)} | ${fmt(step.goodputPerSecond)} | ${fmt(completion.latencyMs?.p50 ?? lat.p50 ?? read.apiLatencyMs?.summary?.p50)} | ${fmt(completion.latencyMs?.p95 ?? lat.p95 ?? read.apiLatencyMs?.summary?.p95)} | ${fmt(completion.latencyMs?.p99 ?? lat.p99)} | ${fmt(read.apiLatencyMs?.trace?.p95)} | ${fmt(read.clickHouseLatencyMs?.summary?.p95)} | ${fmt(read.clickHouseLatencyMs?.trace?.p95)} | ${Number.isFinite(step.drainTimeMs) ? (step.drainTimeMs / 1000).toFixed(2) : ''} | ${fmt(step.shipperDrainTimeSeconds)} | ${lagCell} | ${maxBacklog} | ${fmt(m.eventsPerBackendCpuCore)} | ${limiter(run)} |`);
      }
    }
    lines.push('');
  }
  lines.push('## Per-event parity verification', '', '| Profile | Scenario | Step | Parity | Sent | Accepted | Target 200 | Mongo Terminal | Delivery Logs API | ClickHouse | Duplicates |', '|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const run of runs) {
    for (const step of (run.steps || [run])) {
      const counts = step.delivery?.counts;
      if (!counts) continue;
      const parity = step.dataLossCheck?.pass === true ? 'PASS' : 'FAIL';
      lines.push(`| ${run.profile} | ${run.scenario} | ${step.step ?? ''} | ${parity} | ${counts.sent} | ${counts.accepted} | ${counts.receivedAtTarget} | ${counts.executionLogs} | ${counts.deliveryLogsApi} | ${counts.clickHouseRows} | ${counts.duplicates ?? 0} |`);
    }
  }
  lines.push('', '## Container CPU and memory', '', '| Profile | Scenario | Container | CPU Avg % | CPU Peak % | CPU Peak % of Limit | Mem Avg MB | Mem Peak MB | Mem Peak % of Limit |', '|---|---|---|---:|---:|---:|---:|---:|---:|');
  for (const run of runs) {
    for (const service of ['backend', 'mongodb', 'clickhouse']) {
      const r = run.resources?.[service];
      if (!r) continue;
      lines.push(`| ${run.profile} | ${run.scenario} | ${service} | ${fmt(r.cpuAvgPercent)} | ${fmt(r.cpuPeakPercent)} | ${fmt(r.cpuPeakPercentOfLimit)} | ${fmt(r.memoryAvgMB, 1)} | ${fmt(r.memoryPeakMB, 1)} | ${fmt(r.memoryPeakPercentOfLimit, 1)} |`);
    }
  }
  lines.push('');
  const csvHeader = ['profile', 'scenario', 'step', 'status', 'offeredRate', 'achievedRate', 'completionRate', 'goodputPerSecond', 'sentCount', 'acceptedCount', 'targetReceivedCount', 'executionLogCount', 'deliveryLogsApiTerminalCount', 'clickHouseRowCount', 'p50Ms', 'p90Ms', 'p95Ms', 'p99Ms', 'maxMs', 'readApiSummaryP95Ms', 'readApiTraceP95Ms', 'readClickHouseSummaryP95Ms', 'readClickHouseTraceP95Ms', 'drainMs', 'shipperDrainSeconds', 'shipperLagP95Seconds', 'maxBacklog', 'eventsPerBackendCpuCore', 'limitingFactor'];
  const csv = [csvHeader.join(',')];
  for (const run of runs) for (const step of (run.steps || [run])) {
    const m = step.metrics || {}; const lat = m.latencyMs || {};
    const completion = step.completion || {}; const counts = step.delivery?.counts || {};
    const read = step.readLatency || {};
    const status = step.dataLossCheck?.pass === false ? 'FAIL' : step.dataLossCheck?.pass === true ? 'PASS' : 'NOT MEASURED';
    const maxBacklog = Math.max(0, ...(step.backlog || []).map((row) => Number(row.pendingEvents || 0)));
    csv.push([run.profile, run.scenario, step.step ?? '', status, m.offeredRate ?? '', m.achievedRate ?? '', completion.completionRate ?? '', step.goodputPerSecond ?? '', counts.sent ?? m.sentCount ?? '', counts.accepted ?? '', counts.receivedAtTarget ?? '', counts.executionLogs ?? '', counts.deliveryLogsApi ?? '', counts.clickHouseRows ?? '', completion.latencyMs?.p50 ?? lat.p50 ?? read.apiLatencyMs?.summary?.p50 ?? '', completion.latencyMs?.p90 ?? '', completion.latencyMs?.p95 ?? lat.p95 ?? read.apiLatencyMs?.summary?.p95 ?? '', completion.latencyMs?.p99 ?? lat.p99 ?? '', completion.latencyMs?.max ?? '', read.apiLatencyMs?.summary?.p95 ?? '', read.apiLatencyMs?.trace?.p95 ?? '', read.clickHouseLatencyMs?.summary?.p95 ?? '', read.clickHouseLatencyMs?.trace?.p95 ?? '', step.drainTimeMs ?? '', step.shipperDrainTimeSeconds ?? '', step.shipperLag?.p95Seconds ?? '', maxBacklog, m.eventsPerBackendCpuCore ?? '', limiter(run)].map(csvCell).join(','));
  }
  fs.mkdirSync(outputDir, { recursive: true });
  const markdownPath = path.join(outputDir, 'RESULTS.md');
  const csvPath = path.join(outputDir, 'results.csv');
  fs.writeFileSync(markdownPath, `${lines.join('\n')}\n`);
  fs.writeFileSync(csvPath, `${csv.join('\n')}\n`);
  return { markdown: lines.join('\n'), markdownPath, csvPath };
}
if (require.main === module) {
  const dir = process.argv[2] || path.join(__dirname, '..', '..', 'docs', 'benchmarks', 'results');
  const out = renderReport(dir, path.join(__dirname, '..', '..', 'docs', 'benchmarks'));
  process.stdout.write(`${out.markdownPath}\n${out.csvPath}\n`);
}
module.exports = { readResults, renderReport };
