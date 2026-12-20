// Deterministic review scenarios for the console fixture server.
//
// Every number the console shows (dashboard totals, per-integration health,
// the hourly series, the log list and log stats) is derived from ONE list of
// deliveries, so the endpoints can never disagree. All names, hosts and people
// are invented (example.test hosts only).
//
// Scenarios: quiet | busy | cases   (the original two-integration data is the
// 'default' scenario and stays in review-fixture-server.mjs).
//
// Stable ids for every case are exported as REVIEW_CASE_IDS and listed in
// frontend/scripts/README.md.

export const SCENARIOS = ['quiet', 'busy', 'cases'];
export const ORG_ID = 33;
export const PARENT_ORG_ID = 30;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// A small seeded generator so every run produces the same numbers.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export const REVIEW_CASE_IDS = {
  quiet: { integration: 'quiet-calendar-sync' },
  busy: { integrationPrefix: 'busy-integration-', integrationCount: 12 },
  inheritedRule: 'case-inherited-rule',
  twoDestinations: {
    integration: 'case-two-destinations',
    partnerA: 'dest-partner-a',
    partnerB: 'dest-partner-b',
    event: 'case-two-dest-event',
  },
  queuedRetrying: { integration: 'case-queued-retrying', retryingLogPrefix: 'case-retrying-', queuedLogPrefix: 'case-queued-' },
  outcomeUnknown: { integration: 'case-outcome-unknown', log: 'case-log-outcome-unknown' },
  heldIntegration: 'case-held',
  credentialRefused: 'case-credential-refused',
  quiet_for_days: 'case-quiet-for-days',
  paused: 'case-paused',
  neverRun: 'case-never-run',
  viewerRole: { env: 'REVIEW_ROLE=viewer', user: 'review-viewer' },
  twoEditors: { integration: 'case-two-editors', baseRevision: 7, currentRevision: 8 },
  hl7: { integration: 'case-hl7', acceptedLog: 'case-log-hl7-accepted', rejectedLog: 'case-log-hl7-rejected' },
  jobs: {
    succeeded: 'job-succeeded',
    failed: 'job-failed',
    disabled: 'job-disabled',
    neverRun: 'job-never-run',
  },
};

function integration(id, name, eventType, extra = {}) {
  return {
    id,
    direction: 'OUTBOUND',
    name,
    eventType,
    tenantId: ORG_ID,
    scope: 'ENTITY_ONLY',
    targetUrl: `https://${id}.partner.example.test/hooks`,
    httpMethod: 'POST',
    outgoingAuthType: 'BEARER',
    isActive: true,
    timeoutMs: 5000,
    retryCount: 3,
    transformationMode: 'NONE',
    revision: 1,
    ...extra,
  };
}

function delivery(id, integ, at, status, extra = {}) {
  return {
    id,
    integrationConfigId: integ.id,
    integrationName: integ.name,
    eventType: integ.eventType,
    direction: 'OUTBOUND',
    status,
    responseStatus: status === 'SUCCESS' ? 200 : status === 'FAILED' ? 503 : null,
    responseTimeMs: status === 'SUCCESS' ? 120 : 3000,
    attemptCount: status === 'SUCCESS' ? 1 : status === 'FAILED' ? 3 : 1,
    createdAt: new Date(at).toISOString(),
    ...(status === 'FAILED' ? { errorMessage: 'Remote service temporarily unavailable' } : {}),
    ...extra,
  };
}

function job(id, name, extra = {}) {
  return {
    _id: id,
    id,
    orgId: ORG_ID,
    name,
    type: 'SCRIPT_JOB',
    direction: 'SCRIPT_JOB',
    isActive: true,
    runtime: 'VM_SANDBOX',
    script: 'return { ok: true };',
    schedule: { type: 'CRON', expression: '0 7 * * *', timezone: 'America/Chicago' },
    environmentVariables: [],
    dependencies: [],
    ...extra,
  };
}

function quiet(now) {
  const integ = integration('quiet-calendar-sync', 'Calendar sync', 'APPOINTMENT_CREATED');
  const deliveries = [];
  for (let i = 0; i < 6; i += 1) {
    deliveries.push(delivery(`quiet-log-${i + 1}`, integ, now - (i + 1) * 3 * HOUR, 'SUCCESS'));
  }
  return { integrations: [integ], deliveries, jobs: [], dlq: [], user: userFor('admin') };
}

function busy(now) {
  const rand = rng(33);
  const integrations = Array.from({ length: REVIEW_CASE_IDS.busy.integrationCount }, (_, i) =>
    integration(
      `${REVIEW_CASE_IDS.busy.integrationPrefix}${String(i + 1).padStart(2, '0')}`,
      `Busy partner ${String(i + 1).padStart(2, '0')}`,
      `BUSY_EVENT_${String(i + 1).padStart(2, '0')}`,
      { isActive: i !== 11 }
    )
  );
  const deliveries = [];
  let n = 0;
  integrations.forEach((integ, index) => {
    const count = 180 + index * 40; // thousands in 24 h across all integrations
    for (let i = 0; i < count; i += 1) {
      const r = rand();
      const status = r < 0.03 ? 'FAILED' : r < 0.05 ? 'RETRYING' : r < 0.07 ? 'SKIPPED' : 'SUCCESS';
      n += 1;
      deliveries.push(delivery(`busy-log-${n}`, integ, now - Math.floor(rand() * DAY), status));
    }
  });
  return { integrations, deliveries, jobs: [], dlq: [], user: userFor('admin') };
}

function userFor(kind) {
  if (kind === 'viewer') {
    return { id: REVIEW_CASE_IDS.viewerRole.user, email: 'review.viewer@example.test', role: 'VIEWER', orgId: ORG_ID };
  }
  return { id: 'review-admin', email: 'review.admin@example.test', role: 'SUPER_ADMIN', orgId: ORG_ID };
}

function cases(now, role) {
  const ids = REVIEW_CASE_IDS;
  const inherited = integration(ids.inheritedRule, 'Inherited consent rule', 'CONSENT_UPDATED', {
    tenantId: PARENT_ORG_ID,
    scope: 'INCLUDE_CHILDREN',
    isInherited: true,
    inheritedFromOrgId: PARENT_ORG_ID,
    inheritedFromName: 'Parent organization (invented)',
  });
  const twoDest = integration(ids.twoDestinations.integration, 'Order shipped to two partners', 'ORDER_SHIPPED', {
    actions: [
      { id: ids.twoDestinations.partnerA, name: 'Partner A', targetUrl: 'https://a.partner.example.test/orders', httpMethod: 'POST' },
      { id: ids.twoDestinations.partnerB, name: 'Partner B', targetUrl: 'https://b.partner.example.test/orders', httpMethod: 'POST' },
    ],
  });
  const queuedRetrying = integration(ids.queuedRetrying.integration, 'Invoice posted to billing', 'INVOICE_POSTED');
  const unknown = integration(ids.outcomeUnknown.integration, 'Refund issued to payments', 'REFUND_ISSUED');
  const held = integration(ids.heldIntegration, 'Held: stock level to warehouse', 'STOCK_CHANGED', {
    isActive: true,
    held: true,
    heldEventCount: 14,
  });
  const refused = integration(ids.credentialRefused, 'Credential refused: loyalty points', 'POINTS_EARNED', {
    healthHint: { reason: 'AUTH_REFUSED', httpStatus: 401, since: new Date(now - 5 * HOUR).toISOString() },
  });
  const quietDays = integration(ids.quiet_for_days, 'Usually busy: daily orders feed', 'ORDER_PLACED', {
    typicalDailyVolume: 400,
  });
  const paused = integration(ids.paused, 'Paused: shipment tracking', 'SHIPMENT_UPDATED', { isActive: false });
  const never = integration(ids.neverRun, 'Never run: new returns feed', 'RETURN_REQUESTED');
  const editors = integration(ids.twoEditors.integration, 'Contested: customer profile sync', 'PROFILE_UPDATED', {
    revision: ids.twoEditors.currentRevision,
    editors: [
      { user: 'Avery Example', revision: ids.twoEditors.baseRevision, at: new Date(now - 4 * 60_000).toISOString() },
      { user: 'Jordan Example', revision: ids.twoEditors.baseRevision, at: new Date(now - 2 * 60_000).toISOString() },
    ],
  });
  const hl7 = integration(ids.hl7.integration, 'Admissions to HL7 partner', 'ADMISSION_CREATED', {
    targetUrl: 'mllp://hl7.partner.example.test:2575',
    httpMethod: 'HL7_MLLP',
  });
  const integrations = [inherited, twoDest, queuedRetrying, unknown, held, refused, quietDays, paused, never, editors, hl7];

  const d = [];
  // Two destinations: one event, two intended destinations, three sends (B retries).
  const ev = ids.twoDestinations.event;
  d.push(delivery('case-two-dest-a-1', twoDest, now - 50 * 60_000, 'SUCCESS', { eventId: ev, actionId: ids.twoDestinations.partnerA, actionIndex: 0 }));
  d.push(delivery('case-two-dest-b-1', twoDest, now - 50 * 60_000, 'FAILED', { eventId: ev, actionId: ids.twoDestinations.partnerB, actionIndex: 1, attemptCount: 1, errorMessage: 'Partner B returned a temporary failure' }));
  d.push(delivery('case-two-dest-b-2', twoDest, now - 40 * 60_000, 'SUCCESS', { eventId: ev, actionId: ids.twoDestinations.partnerB, actionIndex: 1, attemptCount: 2 }));
  // Queued and retrying, with matches beyond page one (page size 20).
  for (let i = 1; i <= 30; i += 1) {
    d.push(delivery(`${ids.queuedRetrying.retryingLogPrefix}${i}`, queuedRetrying, now - (i + 1) * 60_000, 'RETRYING', { attemptCount: 2, responseStatus: 502 }));
  }
  for (let i = 1; i <= 8; i += 1) {
    d.push(delivery(`${ids.queuedRetrying.queuedLogPrefix}${i}`, queuedRetrying, now - i * 30_000, 'PENDING', { attemptCount: 0, responseStatus: null }));
  }
  // Outcome unknown: timeout after the partner may have accepted.
  d.push(delivery(ids.outcomeUnknown.log, unknown, now - 20 * 60_000, 'FAILED', {
    responseStatus: null,
    responseTimeMs: 30000,
    errorMessage: 'Timed out waiting for the partner. The partner may have accepted the delivery.',
    outcomeUnknown: true,
  }));
  // Credential refused since 5 hours ago.
  for (let i = 0; i < 10; i += 1) {
    d.push(delivery(`case-refused-${i + 1}`, refused, now - (5 * HOUR - i * 20 * 60_000), 'FAILED', { responseStatus: 401, attemptCount: 3, errorMessage: 'Partner returned 401' }));
  }
  // Quiet for days: busy until 4 days ago, nothing since.
  for (let i = 0; i < 12; i += 1) {
    d.push(delivery(`case-quiet-${i + 1}`, quietDays, now - (4 * DAY + i * HOUR), 'SUCCESS'));
  }
  // Held integration with waiting events.
  for (let i = 1; i <= 14; i += 1) {
    d.push(delivery(`case-held-${i}`, held, now - i * 5 * 60_000, 'PENDING', { held: true, attemptCount: 0, responseStatus: null }));
  }
  // Some normal traffic for inherited, editors and paused.
  for (let i = 0; i < 5; i += 1) d.push(delivery(`case-inherited-${i + 1}`, inherited, now - (i + 1) * HOUR, 'SUCCESS'));
  for (let i = 0; i < 4; i += 1) d.push(delivery(`case-editors-${i + 1}`, editors, now - (i + 1) * HOUR, 'SUCCESS'));
  for (let i = 0; i < 3; i += 1) d.push(delivery(`case-paused-${i + 1}`, paused, now - (2 * DAY + i * HOUR), 'SUCCESS'));
  // HL7: accepted and rejected acknowledgements.
  d.push(delivery(ids.hl7.acceptedLog, hl7, now - 30 * 60_000, 'SUCCESS', {
    httpMethod: 'HL7_MLLP',
    responseStatus: 200,
    metadata: { hl7: { accepted: true, ackCode: 'AA' } },
    responseBody: 'MSH|^~\\&|ICP|HOSP|PARTNER|HOSP|202611230930||ACK|ACK-DEMO-1|P|2.5\rMSA|AA|MSG-DEMO-1|Accepted',
  }));
  d.push(delivery(ids.hl7.rejectedLog, hl7, now - 25 * 60_000, 'FAILED', {
    httpMethod: 'HL7_MLLP',
    responseStatus: 422,
    attemptCount: 1,
    errorMessage: 'The partner rejected the message (AE)',
    metadata: { hl7: { accepted: false, ackCode: 'AE' } },
    responseBody: 'MSH|^~\\&|ICP|HOSP|PARTNER|HOSP|202611230931||ACK|ACK-DEMO-2|P|2.5\rMSA|AE|MSG-DEMO-2|Rejected',
  }));

  const jobs = [
    job(ids.jobs.succeeded, 'Nightly summary (succeeded)', { lastRun: { status: 'SUCCESS', at: new Date(now - 6 * HOUR).toISOString() } }),
    job(ids.jobs.failed, 'Partner export (failed)', { lastRun: { status: 'FAILED', at: new Date(now - 3 * HOUR).toISOString(), reason: 'The script exceeded its time limit of 60 seconds.' } }),
    job(ids.jobs.disabled, 'Legacy cleanup (disabled)', { isActive: false }),
    job(ids.jobs.neverRun, 'New report (never run)'),
  ];
  const dlq = [
    {
      dlqId: 'case-dlq-1',
      traceId: 'case-trace-1',
      integrationConfigId: ids.twoDestinations.integration,
      orgId: ORG_ID,
      direction: 'OUTBOUND',
      status: 'pending',
      payload: { orderId: 'order-demo-1' },
      error: { category: 'TIMEOUT', message: 'Partner B returned a temporary failure' },
    },
  ];
  return { integrations, deliveries: d, jobs, dlq, user: userFor(role) };
}

function bucketByHour(deliveries, now) {
  const hours = [];
  for (let h = 23; h >= 0; h -= 1) {
    const start = now - (h + 1) * HOUR;
    const end = now - h * HOUR;
    const rows = deliveries.filter((x) => {
      const t = Date.parse(x.createdAt);
      return t >= start && t < end;
    });
    hours.push({ timestamp: new Date(end).toISOString(), ...count(rows) });
  }
  return hours;
}

function count(rows) {
  const out = { total: rows.length, successful: 0, failed: 0, skipped: 0, retrying: 0, pending: 0 };
  for (const r of rows) {
    if (r.status === 'SUCCESS') out.successful += 1;
    else if (r.status === 'FAILED' || r.status === 'ABANDONED') out.failed += 1;
    else if (r.status === 'SKIPPED') out.skipped += 1;
    else if (r.status === 'RETRYING') out.retrying += 1;
    else if (r.status === 'PENDING') out.pending += 1;
  }
  return out;
}

function reviewBucket(params) {
  // The one-day view sends a fixed offset, which older Node versions do not
  // support as an Intl time zone. Longer windows send a calendar zone.
  const timezone = params.get('timezone') || 'UTC';
  if (params.get('days') === '1') {
    const offset = /^([+-])(\d{2}):(\d{2})$/.exec(timezone);
    const minutes = offset ? (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3])) : 0;
    return (at) => new Date(Date.parse(at) + minutes * 60000).toISOString().slice(11, 13);
  }
  try {
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short' });
    return (at) => date.format(new Date(at));
  } catch {
    return (at) => at.slice(0, 10);
  }
}

// Each fixture log represents one message, including logs with multiple attempts.
export function reviewMessages(rows, params, now) {
  const bucketKey = reviewBucket(params);
  const contributors = new Map();
  const timeline = new Map();
  for (const row of rows) {
    const id = row.integrationConfigId;
    const key = bucketKey(row.createdAt);
    const bucket = timeline.get(key) ?? { key, total: 0, failed: 0 };
    const item = contributors.get(id) ?? {
      id, name: row.integrationName, scheduled: ['SCHEDULE', 'SCHEDULED'].includes(row.triggerType),
      total: 0, failed: 0, version: `review-${id}`,
    };
    bucket.total++;
    item.total++;
    if (row.status === 'FAILED' || row.status === 'ABANDONED') {
      bucket.failed++;
      item.failed++;
      if (!item.lastFailure || row.createdAt > item.lastFailure) item.lastFailure = row.createdAt;
    }
    contributors.set(id, item);
    timeline.set(key, bucket);
  }
  const { total, successful, failed, skipped } = count(rows);
  return {
    summaryUnit: 'messages',
    summary: { total, successful, failed, skipped },
    contributors: [...contributors.values()],
    timeline: [...timeline.values()].sort((a, b) => a.key.localeCompare(b.key)),
    comparison: { available: false, reason: 'no_data', changes: {} },
    asOf: new Date(now).toISOString(),
    canAcknowledge: false,
  };
}

function healthFor(integ, rows24h) {
  const failed = rows24h.filter((r) => r.status === 'FAILED').length;
  let status = 'GREEN';
  if (!integ.isActive || integ.held) status = 'YELLOW';
  else if (failed > 0 && integ.healthHint) status = 'RED';
  else if (failed > 0) status = 'YELLOW';
  return { id: integ.id, name: integ.name, status, failureCount24h: failed, total24h: rows24h.length };
}

/**
 * Build a scenario. `now` is injectable so tests are deterministic.
 * Returns the raw data plus pre-derived views for each console endpoint.
 */
export function buildScenario(name, { now = Date.now(), role = 'admin' } = {}) {
  if (!SCENARIOS.includes(name)) {
    throw new Error(`Unknown review scenario "${name}". Use one of: ${SCENARIOS.join(', ')}`);
  }
  const base = name === 'quiet' ? quiet(now) : name === 'busy' ? busy(now) : cases(now, role);
  const windowStart = now - DAY;
  const deliveries = [...base.deliveries].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const last24 = deliveries.filter((r) => Date.parse(r.createdAt) >= windowStart);
  const totals = count(last24);
  const integrationHealth = base.integrations.map((i) =>
    healthFor(i, last24.filter((r) => r.integrationConfigId === i.id))
  );
  const decided = totals.successful + totals.failed;
  const successRate = decided ? Math.round((totals.successful / decided) * 1000) / 10 : 100;

  return {
    name,
    now,
    ...base,
    deliveries,
    dashboard: {
      totalDeliveries24h: totals.total,
      successRate24h: successRate,
      failedCount24h: totals.failed,
      avgResponseTimeMs24h: last24.length
        ? Math.round(last24.reduce((s, r) => s + (r.responseTimeMs || 0), 0) / last24.length)
        : 0,
      integrationHealth,
      recentFailures: last24.filter((r) => r.status === 'FAILED').slice(0, 10),
    },
    analyticsOverview: {
      summary: { ...totals, successRate },
      performance: { avgResponseTime: 0, p95ResponseTime: 0, totalRequests: totals.total },
      integrationPerformance: base.integrations.map((i) => {
        const c = count(last24.filter((r) => r.integrationConfigId === i.id));
        return { id: i.id, name: i.name, ...c };
      }),
    },
    timeseries: { data: bucketByHour(last24, now) },
    logStats: (() => {
      const all = count(deliveries);
      return {
        total: all.total,
        success: all.successful,
        failed: all.failed,
        queued: all.pending,
        retrying: all.retrying,
        skipped: all.skipped,
      };
    })(),
  };
}

/** Page and filter the delivery list the way GET /logs does. */
export function queryLogs(scenario, params) {
  const status = params.get('status');
  const integrationId = params.get('integrationConfigId') || params.get('integrationId');
  const search = params.get('search')?.toLowerCase();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const limit = Math.min(200, Math.max(1, Number(params.get('limit')) || 20));
  const rows = scenario.deliveries.filter(
    (r) =>
      (!status || r.status === status) &&
      (!integrationId || r.integrationConfigId === integrationId) &&
      (!search || [r.integrationName, r.eventType, r.errorMessage].some((v) => v?.toLowerCase().includes(search)))
  );
  return {
    data: rows.slice((page - 1) * limit, page * limit),
    pagination: { page, limit, total: rows.length, pages: Math.max(1, Math.ceil(rows.length / limit)) },
  };
}

/**
 * Answer the endpoints a scenario owns. Returns undefined for everything else,
 * so the fixture server falls back to its default responses.
 */
export function respondScenario(scenario, pathname, params) {
  if (pathname === '/auth/me' || pathname === '/auth/login') {
    return { accessToken: 'local-review-fixture-token', user: scenario.user };
  }
  if (pathname === '/dashboard') return scenario.dashboard;
  if (pathname === '/outbound-integrations') return scenario.integrations;
  const one = pathname.match(/^\/outbound-integrations\/([^/]+)$/);
  if (one && one[1] !== 'event-types' && one[1] !== 'follow-up-preset') {
    return scenario.integrations.find((i) => i.id === one[1]);
  }
  if (pathname === '/logs') return queryLogs(scenario, params);
  if (pathname === '/logs/stats/summary') {
    const s = scenario.logStats;
    const settled = s.success + s.failed;
    return {
      ...s,
      successRate: settled ? Math.round((s.success / settled) * 1000) / 10 : 100,
      averageResponseTime: 0,
      byStatus: { SUCCESS: s.success, FAILED: s.failed, PENDING: s.queued, RETRYING: s.retrying, SKIPPED: s.skipped },
    };
  }
  const log = pathname.match(/^\/logs\/([^/]+)$/);
  if (log && log[1] !== 'stats') return scenario.deliveries.find((r) => r.id === log[1]);
  if (pathname === '/analytics/overview') {
    if (params.get('includeMessages') !== 'true') return scenario.analyticsOverview;
    const rows = scenario.deliveries.filter((row) => Date.parse(row.createdAt) >= scenario.now - DAY);
    return { ...scenario.analyticsOverview, messages: reviewMessages(rows, params, scenario.now) };
  }
  if (pathname === '/analytics/timeseries') return scenario.timeseries;
  if (pathname === '/scheduled-jobs') return scenario.jobs;
  const j = pathname.match(/^\/scheduled-jobs\/([^/]+)$/);
  if (j) return scenario.jobs.find((x) => x.id === j[1]);
  if (pathname === '/dlq/stats') {
    return { success: true, data: { total: scenario.dlq.length, pending: scenario.dlq.length, retrying: 0, resolved: 0, abandoned: 0 } };
  }
  if (pathname === '/dlq') {
    return { success: true, data: scenario.dlq, pagination: { total: scenario.dlq.length, limit: 20, offset: 0, hasMore: false } };
  }
  return undefined;
}

/** A save made from an older revision of the contested integration is refused. */
export function checkSave(scenario, pathname, method, body) {
  const m = pathname.match(/^\/outbound-integrations\/([^/]+)$/);
  if (!m || (method !== 'PUT' && method !== 'PATCH')) return null;
  const current = scenario.integrations.find((i) => i.id === m[1]);
  if (!current || current.id !== REVIEW_CASE_IDS.twoEditors.integration) return null;
  const sent = Number(body?.baseRevision);
  if (sent && sent !== current.revision) {
    return { status: 409, body: { error: `Someone else changed this integration. Reload to see revision ${current.revision}.` } };
  }
  return null;
}
