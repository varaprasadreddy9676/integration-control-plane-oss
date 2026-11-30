'use strict';

function percentiles(samples) {
  if (!Array.isArray(samples) || samples.length === 0) return { min: null, p50: null, p90: null, p95: null, p99: null, max: null };
  const sorted = samples.slice().sort((a, b) => a - b);
  const at = (p) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
  return { min: sorted[0], p50: at(50), p90: at(90), p95: at(95), p99: at(99), max: sorted[sorted.length - 1] };
}

function completionMetrics(sent, received, terminal) {
  const sentById = new Map();
  for (const item of sent || []) {
    const id = String(item.id);
    if (!sentById.has(id)) sentById.set(id, item);
  }
  const receivedById = countById(received);
  const terminalById = countById(terminal);
  const latencies = [];
  let completed = 0;
  for (const [id, item] of sentById) {
    const target = (received || []).find((row) => String(row.id) === id && (row.status === undefined || row.status === 200 || row.status === 'success'));
    const log = (terminal || []).find((row) => String(row.id) === id);
    if (target && log && ['success', 'succeeded', 'completed', 'delivered'].includes(String(log.status).toLowerCase())) {
      completed += 1;
      const sentAt = Date.parse(item.actualAt || item.sentAt || item.intendedAt);
      const receivedAt = Date.parse(target.receivedAt);
      if (Number.isFinite(sentAt) && Number.isFinite(receivedAt)) latencies.push(receivedAt - sentAt);
    }
  }
  const duplicates = [...receivedById.values()].reduce((n, count) => n + Math.max(0, count - 1), 0)
    + [...terminalById.values()].reduce((n, count) => n + Math.max(0, count - 1), 0);
  return {
    sentCount: sentById.size,
    receivedCount: (received || []).length,
    terminalCount: (terminal || []).length,
    completedCount: completed,
    completionRate: sentById.size ? completed / sentById.size : 0,
    duplicates,
    latencyMs: percentiles(latencies),
  };
}

function countById(rows = []) {
  const counts = new Map();
  for (const row of rows) counts.set(String(row.id), (counts.get(String(row.id)) || 0) + 1);
  return counts;
}

function checkParity(counts) {
  const names = ['sent', 'accepted', 'receivedAtTarget', 'executionLogs', 'clickHouseRows'];
  if (counts?.deliveryLogsApi !== undefined) names.push('deliveryLogsApi');
  const normalized = Object.fromEntries(names.map((name) => [name, Number(counts?.[name] ?? 0)]));
  const duplicates = Number(counts?.duplicates || 0);
  const gaps = names.filter((name) => normalized[name] !== normalized.sent).map((name) => ({
    count: name, expected: normalized.sent, actual: normalized[name], delta: normalized[name] - normalized.sent,
  })).filter((gap) => gap.delta !== 0);
  if (duplicates) gaps.push({ count: 'duplicates', expected: 0, actual: duplicates, delta: duplicates });
  return { pass: gaps.length === 0, counts: normalized, duplicates, gaps };
}

function assertSyntheticOrg(orgId, allowedSyntheticIds = [-999999, 999999]) {
  const id = Number(orgId);
  if (!Number.isSafeInteger(id) || !allowedSyntheticIds.includes(id)) {
    throw new Error(`Refusing synthetic-row cleanup for non-synthetic org id: ${orgId}`);
  }
  return id;
}

function classifyLimiter(resources = {}, shipperLag = {}) {
  const candidates = [];
  for (const [service, row] of Object.entries(resources)) {
    if ((row.cpuPeakPercentOfLimit || 0) >= 95) candidates.push(`${service} CPU cap`);
    if ((row.memoryPeakPercentOfLimit || 0) >= 90) candidates.push(`${service} memory cap`);
  }
  if ((shipperLag.maxSeconds || 0) > 0) candidates.push('log shipper lag');
  return candidates.join('; ') || 'No sampled limit reached';
}

function openLoopSchedule({ rate, durationMs, startedAt = Date.now(), actualTimes = [] }) {
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('rate must be positive');
  const interval = 1000 / rate;
  const planned = [];
  for (let i = 0; i * interval < durationMs; i += 1) {
    const intendedAt = startedAt + i * interval;
    const actualAt = actualTimes[i] ?? intendedAt;
    planned.push({ index: i, intendedAt, actualAt, driftMs: actualAt - intendedAt });
  }
  return { planned, driftMs: percentiles(planned.map((row) => row.driftMs)) };
}

module.exports = { percentiles, completionMetrics, checkParity, assertSyntheticOrg, classifyLimiter, openLoopSchedule };
