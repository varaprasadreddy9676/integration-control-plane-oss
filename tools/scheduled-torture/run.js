#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { scenarios, summarize } = require('./lib/catalog');
const { assertLocalUrl, assertProject } = require('../scenarios/lib/safety');
const {
  PROJECT,
  API_DEFAULT,
  TARGET,
  WAIT_MS,
  sleep,
  api,
  docker,
  containerRunning,
  startTarget,
  stopTarget,
  waitReady,
  targetLogs,
  configureTarget,
  mongoRow,
  mongoRows,
  mongoSetDue,
  mongoSetDueMany,
  mongoDeleteSuiteRows,
  mongoBackdateProcessing,
  waitBackendHealthy,
  waitMongoHealthy,
  waitClickhouseHealthy,
  killAndRestoreBackend,
  stopSecondBackend,
  waitUntil,
  waitForEvent,
  fetchExecutionEvidence,
  verifyAllIcptestHealthy,
  withRuntimeSchedulerConfig,
} = require('./lib/helpers');
const { SMOKE_UPGRADE_HANDLERS } = require('./lib/scenarios-smoke-upgrade');
const { GROUP_B_HANDLERS } = require('./lib/scenarios-group-b');

const ROOT = path.resolve(__dirname, '../..');
const GROUP_A_IDS = new Set([
  'due-in-future-not-early', 'past-due-burst-after-downtime', 'kill-9-mid-send', 'stuck-processing-reset',
  'slow-send-over-reset-window', 'two-backends', 'cycle-overlap', 'cancel-before-due', 'cancel-while-processing',
  'reschedule-same-appointment', 'reschedule-in-the-past', 'cancel-event-before-reminder-created',
  'duplicate-create-same-appointment', 'cancel-nonexistent', 'cancel-on-events-org-boundary',
  'recurring-daily-weekly-crash-window', 'target-500-then-200', 'target-down-retry-window-dlq',
  'scheduled-job-once-two-backends', 'scheduled-job-disabled', 'multi-action-reset-window-backdated',
  'multi-action-61-real', 'scheduler-cycle-blocked-by-long-send',
]);

function parseArgs(argv) {
  const out = { help: false, dryRun: false, only: null, groupA: false, groupB: false, all: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--help' || argv[i] === '-h') out.help = true;
    else if (argv[i] === '--dry-run') out.dryRun = true;
    else if (argv[i] === '--group-a') out.groupA = true;
    else if (argv[i] === '--group-b') out.groupB = true;
    else if (argv[i] === '--all') out.all = true;
    else if (argv[i] === '--only') {
      out.only = argv[++i];
      if (!out.only) throw new Error('--only requires a scenario id');
    } else throw new Error(`Unknown option: ${argv[i]}`);
  }
  return out;
}

function readEnvFile(file) {
  if (!file) throw new Error('BENCH_ENV_FILE must point to the secure benchmark env file');
  const resolved = fs.realpathSync(path.resolve(file));
  if (path.basename(resolved) === '.env' && resolved.startsWith(`${ROOT}${path.sep}`)) {
    throw new Error('Refusing to read a repository .env file');
  }
  const values = {};
  for (const line of fs.readFileSync(resolved, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

function selectScenarios(options) {
  if (typeof options === 'string') {
    const found = scenarios.filter((s) => s.id === options);
    if (!found.length) throw new Error(`Unknown scenario id: ${options}`);
    return found;
  }
  if (options?.only) {
    const requested = options.only.split(',').map((s) => s.trim()).filter(Boolean);
    const found = [];
    for (const id of requested) {
      const match = scenarios.find((s) => s.id === id);
      if (!match) throw new Error(`Unknown scenario id: ${id}`);
      found.push(match);
    }
    return found;
  }
  if (options?.all) return scenarios;
  if (options?.groupB) return scenarios.filter((s) => !GROUP_A_IDS.has(s.id));
  if (options?.groupA || !options?.only) return scenarios.filter((s) => GROUP_A_IDS.has(s.id));
  return scenarios;
}

function scenarioResult(scenario) {
  return {
    ...scenario,
    classification: 'NOT_RUN',
    actual: null,
    evidence: [],
    targetRequestIds: [],
    apiEvidence: [],
    mongoEvidence: null,
  };
}

async function executeScenario(scenario, ctx, { schedulerConfigApplied = false } = {}) {
  if (['past-due-burst-after-downtime', 'stuck-processing-reset'].includes(scenario.id) && !schedulerConfigApplied) {
    // Keep the production batch limit under test while shortening the poll
    // interval for recovery scenarios. Stuck-reset needs a recovery poll while
    // the first five-second target request is still in flight.
    return withRuntimeSchedulerConfig(ctx, { intervalMs: 1000, batchSize: 10, concurrency: 4 }, () =>
      executeScenario(scenario, ctx, { schedulerConfigApplied: true }));
  }
  if (SMOKE_UPGRADE_HANDLERS[scenario.id]) {
    return SMOKE_UPGRADE_HANDLERS[scenario.id](scenario, ctx);
  }
  if (GROUP_B_HANDLERS[scenario.id]) {
    return GROUP_B_HANDLERS[scenario.id](scenario, ctx);
  }

  const started = Date.now();
  const result = scenarioResult(scenario);
  result.orgId = ctx.orgId;
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_${scenario.id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
  const actionsCount = ['slow-send-over-reset-window', 'multi-action-reset-window-backdated'].includes(scenario.id)
    ? 2
    : ['multi-action-61-real', 'scheduler-cycle-blocked-by-long-send'].includes(scenario.id)
      ? 61
      : 1;
  const actions = actionsCount > 1
    ? Array.from({ length: actionsCount }, (_, i) => ({
        name: `action-${i + 1}`,
        targetUrl: `${ctx.target.targetUrl}${pathname}`,
        httpMethod: 'POST',
        outgoingAuthType: 'NONE',
      }))
    : undefined;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });
  const integrationBody = {
    name: `scheduled torture ${scenario.id} ${marker}`,
    eventType,
    type: eventType,
    targetUrl: `${ctx.target.targetUrl}${pathname}`,
    httpMethod: 'POST',
    scope: 'ENTITY_ONLY',
    outgoingAuthType: 'NONE',
    timeoutMs: 15_000,
    retryCount: 0,
    deliveryMode: 'DELAYED',
    schedulingConfig: {
      script: scenario.id === 'due-in-future-not-early' ? 'return Date.now() + 20000;' : 'return Date.now() + 3600000;',
    },
    ...(scenario.id === 'cancel-event-before-reminder-created'
      ? {
          resourceType: 'APPOINTMENT',
          subjectExtraction: { mode: 'PATHS', paths: { appointmentId: 'appointmentId' } },
          lifecycleRules: [{ eventTypes: [`${eventType}_CANCEL`], action: 'CANCEL_PENDING', matchKeys: ['appointmentId'] }],
        }
      : {}),
    ...(actions ? { actions } : {}),
  };
  const created = await api(ctx.apiBase, ctx.orgToken, 'POST', `/outbound-integrations?orgId=${ctx.orgId}`, integrationBody);
  const integrationId = String(created.id || created._id || '');
  if (!integrationId) throw new Error('Integration create response omitted id');
  ctx.integrations.push(integrationId);
  const payload = scenario.id === 'duplicate-create-same-appointment'
    ? { marker, scenario: scenario.id, appointmentId: marker, metadata: { messageType: 'REMINDER', appointmentDate: '2026-12-01', bookingNumber: marker } }
    : { marker, scenario: scenario.id, appointmentId: marker };

  if (scenario.id === 'cancel-event-before-reminder-created') {
    const canceled = await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
      eventType: `${eventType}_CANCEL`,
      payload,
      entityId: marker,
    });
    result.cancelEventId = canceled.eventId || null;
    result.apiEvidence.push({ method: 'POST', path: '/events/push', eventType: `${eventType}_CANCEL`, eventId: canceled.eventId || null });
    await waitForEvent(ctx, canceled.eventId);
  }

  const pushed = await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
    eventType,
    payload,
    entityId: marker,
  });
  result.apiEvidence.push({ method: 'POST', path: '/events/push', eventId: pushed.eventId || null });
  if (scenario.id === 'cancel-event-before-reminder-created') await waitForEvent(ctx, pushed.eventId);

  if (scenario.id === 'past-due-burst-after-downtime') {
    const burst = await Promise.all(
      Array.from({ length: 199 }, (_, index) => {
        const suffix = index + 1;
        const item = { marker: `${marker}-${suffix}`, scenario: scenario.id, appointmentId: `${marker}-${suffix}`, sequence: suffix };
        ctx.markers.push(item.marker);
        return api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
          eventType,
          payload: item,
          entityId: item.appointmentId,
        });
      })
    );
    result.apiEvidence.push({ method: 'POST', path: '/events/push', additionalEvents: burst.length });
  }

  let rows = await waitUntil(async () => {
    const listing = await api(
      ctx.apiBase,
      ctx.orgToken,
      'GET',
      `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`
    );
    result.apiEvidence.push({ method: 'GET', path: '/scheduled-integrations', count: (listing.scheduledIntegrations || []).length });
    const matches = (listing.scheduledIntegrations || []).filter(
      (row) =>
        String(row.integrationConfigId) === integrationId &&
        row.payload?.scenario === scenario.id &&
        (row.payload?.marker === marker || String(row.payload?.marker || '').startsWith(`${marker}-`))
    );
    if (scenario.id === 'past-due-burst-after-downtime') return matches.length === 200 ? matches : null;
    return matches.length ? matches : null;
  }, scenario.id === 'past-due-burst-after-downtime' ? 180_000 : 20_000, 'scheduled row creation');

  if (scenario.id === 'duplicate-create-same-appointment') {
    const repeated = await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
      eventType,
      payload,
      entityId: marker,
    });
    result.duplicateEventId = repeated.eventId || null;
    await waitForEvent(ctx, repeated.eventId);
    const refreshed = await api(
      ctx.apiBase,
      ctx.orgToken,
      'GET',
      `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`
    );
    rows = (refreshed.scheduledIntegrations || []).filter(
      (item) => String(item.integrationConfigId) === integrationId && item.payload?.marker === marker
    );
    result.duplicateScheduledRowCount = rows.length;
    result.apiEvidence.push(
      { method: 'POST', path: '/events/push', duplicateEventId: repeated.eventId || null },
      { method: 'GET', path: '/scheduled-integrations', duplicateScheduledRowCount: rows.length }
    );
  }

  const row = rows[0];
  const rowId = String(row._id || row.id || '');
  if (!rowId) throw new Error('Scheduled list row omitted id');
  const scheduledRowIds = rows.map((item) => String(item._id || item.id));
  result.scheduledRowId = rowId;
  if (scheduledRowIds.length > 1) result.scheduledRowIds = scheduledRowIds;
  result.integrationId = integrationId;

  let companion = null;
  if (scenario.id === 'scheduler-cycle-blocked-by-long-send') {
    const companionMarker = `${marker}-due-reminder`;
    ctx.markers.push(companionMarker);
    const companionPath = `/${scenario.id}/companion/${companionMarker}`;
    const companionEventType = `${eventType}_COMPANION`;
    await configureTarget(ctx.target, companionPath, { behavior: 'echo' });
    const companionIntegration = await api(ctx.apiBase, ctx.orgToken, 'POST', `/outbound-integrations?orgId=${ctx.orgId}`, {
      name: `scheduled torture companion ${companionMarker}`,
      eventType: companionEventType,
      type: companionEventType,
      targetUrl: `${ctx.target.targetUrl}${companionPath}`,
      httpMethod: 'POST',
      scope: 'ENTITY_ONLY',
      outgoingAuthType: 'NONE',
      timeoutMs: 15000,
      retryCount: 0,
      deliveryMode: 'DELAYED',
      schedulingConfig: { script: 'return Date.now() + 3600000;' },
    });
    const companionIntegrationId = String(companionIntegration.id || companionIntegration._id || '');
    if (!companionIntegrationId) throw new Error('Companion integration create response omitted id');
    ctx.integrations.push(companionIntegrationId);
    await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
      eventType: companionEventType,
      payload: { marker: companionMarker },
      entityId: companionMarker,
    });
    const companionRows = await waitUntil(async () => {
      const listing = await api(
        ctx.apiBase,
        ctx.orgToken,
        'GET',
        `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(companionIntegrationId)}&limit=500`
      );
      const matches = (listing.scheduledIntegrations || []).filter((item) => item.payload?.marker === companionMarker);
      return matches.length ? matches : null;
    }, 20_000, 'companion scheduled row creation');
    const companionRowId = String(companionRows[0]._id || companionRows[0].id || '');
    if (!companionRowId) throw new Error('Companion scheduled row omitted id');
    companion = { rowId: companionRowId, integrationId: companionIntegrationId, marker: companionMarker, path: companionPath };
    result.companionScheduledRowId = companionRowId;
    result.companionIntegrationId = companionIntegrationId;
  }

  const dueInFuture = scenario.id === 'due-in-future-not-early';
  if (scenario.id === 'kill-9-mid-send') await configureTarget(ctx.target, pathname, { behavior: 'delay', ms: 5_000 });
  if (scenario.id === 'stuck-processing-reset') await configureTarget(ctx.target, pathname, { behavior: 'delay', ms: 5_000 });
  if (['slow-send-over-reset-window', 'multi-action-reset-window-backdated'].includes(scenario.id)) {
    await configureTarget(ctx.target, pathname, { behavior: 'delay', ms: 12_000 });
  }
  const cancelBeforeDue = scenario.id === 'cancel-before-due';
  const cancelBeforeCreate = scenario.id === 'cancel-event-before-reminder-created';

  if (cancelBeforeDue) {
    await api(ctx.apiBase, ctx.orgToken, 'DELETE', `/scheduled-integrations/${encodeURIComponent(rowId)}?orgId=${ctx.orgId}`);
    result.apiEvidence.push({ method: 'DELETE', path: '/scheduled-integrations/:id', rowId, outcome: 'requested cancellation' });
  }
  if (scenario.id === 'cancel-nonexistent') {
    let status = 200;
    try {
      await api(ctx.apiBase, ctx.orgToken, 'DELETE', `/scheduled-integrations/000000000000000000000000?orgId=${ctx.orgId}`);
    } catch (error) {
      status = error.status || null;
    }
    result.nonexistentCancelStatus = status;
    result.apiEvidence.push({ method: 'DELETE', path: '/scheduled-integrations/000000000000000000000000', status });
  }
  if (scenario.id === 'reschedule-in-the-past') {
    const past = new Date(Date.now() - 1000).toISOString();
    const patched = await api(ctx.apiBase, ctx.orgToken, 'PATCH', `/scheduled-integrations/${encodeURIComponent(rowId)}?orgId=${ctx.orgId}`, {
      scheduledFor: past,
    });
    const stored = mongoRow(rowId, ctx.orgId);
    result.rescheduleApiMongoMatches =
      new Date(patched.scheduledFor).getTime() === new Date(stored.scheduledFor).getTime() &&
      new Date(stored.scheduledFor).getTime() <= Date.now();
    result.apiEvidence.push({
      method: 'PATCH',
      path: '/scheduled-integrations/:id',
      scheduledFor: patched.scheduledFor,
      mongoScheduledFor: stored.scheduledFor,
    });
  }
  if (scenario.id === 'reschedule-same-appointment') {
    const revised = new Date(Date.now() + 90_000).toISOString();
    const patched = await api(ctx.apiBase, ctx.orgToken, 'PATCH', `/scheduled-integrations/${encodeURIComponent(rowId)}?orgId=${ctx.orgId}`, {
      scheduledFor: revised,
    });
    const readBack = await api(
      ctx.apiBase,
      ctx.orgToken,
      'GET',
      `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`
    );
    const readRow = (readBack.scheduledIntegrations || []).find((x) => String(x._id || x.id) === rowId);
    const stored = mongoRow(rowId, ctx.orgId);
    result.rescheduleApiMongoMatches =
      new Date(patched.scheduledFor).getTime() === new Date(revised).getTime() &&
      new Date(readRow?.scheduledFor).getTime() === new Date(revised).getTime() &&
      new Date(stored.scheduledFor).getTime() === new Date(revised).getTime();
    result.rescheduledFor = revised;
    result.apiEvidence.push(
      { method: 'PATCH', path: '/scheduled-integrations/:id', scheduledFor: patched.scheduledFor, mongoScheduledFor: stored.scheduledFor },
      { method: 'GET', path: '/scheduled-integrations', scheduledFor: readRow?.scheduledFor }
    );
    await sleep(5000);
    result.noSendBeforeRescheduledDue = !(await targetLogs(ctx.target, pathname)).length;
  }

  if (!dueInFuture && !cancelBeforeDue && !['reschedule-in-the-past', 'reschedule-same-appointment'].includes(scenario.id)) {
    const dueNow = Date.now() - 1000;
    if (scenario.id === 'past-due-burst-after-downtime') mongoSetDueMany(scheduledRowIds, ctx.orgId, dueNow, 10);
    else if (scenario.id === 'duplicate-create-same-appointment' && scheduledRowIds.length > 1) {
      mongoSetDueMany(scheduledRowIds, ctx.orgId, dueNow);
    } else mongoSetDue(rowId, ctx.orgId, dueNow);
    if (companion) mongoSetDue(companion.rowId, ctx.orgId, dueNow);
  }
  if (scenario.id === 'reschedule-same-appointment') mongoSetDue(rowId, ctx.orgId, Date.now() - 1000);

  if (cancelBeforeDue || cancelBeforeCreate) {
    await sleep(65_000);
  } else {
    const dbRow = mongoRow(rowId, ctx.orgId);
    const due = new Date(dbRow.scheduledFor).getTime();
    await sleep(Math.max(0, Math.min(10_000, due - Date.now() + 1000)));
    const early = await targetLogs(ctx.target, pathname);
    result.earlyTargetRequests = early.length;
    if (early.length) result.classification = 'FAIL';
    else if (due > Date.now()) await sleep(due - Date.now() + 1000);
  }

  if (scenario.id === 'stuck-processing-reset') {
    await waitUntil(async () => ((await targetLogs(ctx.target, pathname)).length ? true : null), WAIT_MS, 'initial target receipt');
    // Model a worker that has disappeared after the target received the request
    // but before delivery was durably recorded, then leave the row stale so the
    // restarted worker's normal PROCESSING reset recovers it.
    await killAndRestoreBackend(ctx, integrationId);
    result.backendRestarted = true;
    mongoBackdateProcessing(rowId, ctx.orgId);
  }
  if (['slow-send-over-reset-window', 'multi-action-reset-window-backdated'].includes(scenario.id)) {
    await waitUntil(async () => {
      const requests = await targetLogs(ctx.target, pathname);
      return requests.length ? requests : null;
    }, WAIT_MS, 'first in-flight action receipt');
    mongoBackdateProcessing(rowId, ctx.orgId);
    result.processingStartedAtBackdated = true;
  }
  if (scenario.id === 'kill-9-mid-send') {
    await waitUntil(async () => {
      const requests = await targetLogs(ctx.target, pathname);
      return requests.length ? requests : null;
    }, WAIT_MS, 'target receipt before backend crash');
    await killAndRestoreBackend(ctx, integrationId);
    result.backendRestarted = true;
    mongoBackdateProcessing(rowId, ctx.orgId);
    result.processingStartedAtBackdated = true;
  }

  let targetRows = await waitUntil(
    async () => {
      const logs = await targetLogs(ctx.target, pathname);
      if (cancelBeforeDue || cancelBeforeCreate) return logs;
      if (dueInFuture) return logs.length >= 1 ? logs : null;
      const expectedCalls = scenario.id === 'past-due-burst-after-downtime'
        ? 200
        : scenario.id === 'duplicate-create-same-appointment'
          ? scheduledRowIds.length
          : ['stuck-processing-reset', 'kill-9-mid-send'].includes(scenario.id)
            ? 2
            : cancelBeforeDue || cancelBeforeCreate
              ? 0
              : actionsCount;
      if (logs.length < expectedCalls) return null;
      if (companion) {
        const companionLogs = await targetLogs(ctx.target, companion.path);
        if (!companionLogs.length) return null;
        result.companionTargetRequestIds = companionLogs.map((x) => x.requestId);
        result.companionDelayFromDueMs = new Date(companionLogs[0].at).getTime() - new Date(mongoRow(companion.rowId, ctx.orgId).scheduledFor).getTime();
      }
      return logs;
    },
    cancelBeforeDue || cancelBeforeCreate
      ? 1000
      : scenario.id === 'past-due-burst-after-downtime'
        ? 25 * 60_000
        : ['scheduler-cycle-blocked-by-long-send', 'multi-action-61-real'].includes(scenario.id)
          ? 15 * 60_000
          : ['slow-send-over-reset-window', 'multi-action-reset-window-backdated'].includes(scenario.id)
            ? 240_000
            : ['stuck-processing-reset', 'kill-9-mid-send'].includes(scenario.id)
              ? 120_000
              : WAIT_MS,
    'target delivery'
  );

  let terminalStatus = null;
  try {
    terminalStatus = await waitUntil(
      async () => {
        if (['past-due-burst-after-downtime', 'duplicate-create-same-appointment'].includes(scenario.id) && scheduledRowIds.length > 1) {
          const all = mongoRows(scheduledRowIds, ctx.orgId);
          result.mongoRowsEvidence = all.map((x) => ({ scheduledRowId: x._id, status: x.status, scheduledFor: x.scheduledFor, payload: x.payload }));
          const expectedRows = scheduledRowIds.length;
          if (all.length === expectedRows && all.every((x) => String(x.status).toUpperCase() === 'SENT')) return 'SENT';
          if (all.some((x) => ['FAILED', 'CANCELLED'].includes(String(x.status).toUpperCase()))) return 'FAILED';
          return null;
        }
        const current = mongoRow(rowId, ctx.orgId);
        result.mongoEvidence = { status: current.status, scheduledFor: current.scheduledFor, processingStartedAt: current.processingStartedAt || null };
        return ['SENT', 'FAILED', 'CANCELLED', 'SKIPPED'].includes(String(current.status).toUpperCase())
          ? String(current.status).toUpperCase()
          : null;
      },
      scenario.id === 'past-due-burst-after-downtime'
        ? 25 * 60_000
        : ['slow-send-over-reset-window', 'multi-action-reset-window-backdated'].includes(scenario.id)
          ? 240_000
          : scenario.id === 'scheduler-cycle-blocked-by-long-send'
            ? 120_000
            : 45_000,
      'scheduled row terminal status'
    );
  } catch (error) {
    result.terminalStatusWaitError = error.message;
  }

  result.terminalStatus = terminalStatus;
  targetRows = await targetLogs(ctx.target, pathname);
  result.targetRequestIds = targetRows.map((rowItem) => rowItem.requestId);
  result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
  result.targetIdempotencyKeys = targetRows.map((rowItem) => rowItem.headers?.['idempotency-key'] || null);
  const replayKeyStable = !['stuck-processing-reset', 'kill-9-mid-send'].includes(scenario.id) ||
    (targetRows.length === 2 && result.targetIdempotencyKeys[0] && result.targetIdempotencyKeys[0] === result.targetIdempotencyKeys[1]);
  result.replayIdempotencyKeyStable = replayKeyStable;

  if (scenario.id === 'past-due-burst-after-downtime') {
    const byMarker = new Map();
    const actualMarkerOrder = [];
    for (const request of targetRows) {
      let body;
      try { body = JSON.parse(request.body); } catch { body = {}; }
      const requestMarker = body.marker || body.payload?.marker || body.data?.marker;
      if (requestMarker) actualMarkerOrder.push(requestMarker);
      if (!requestMarker) continue;
      if (!byMarker.has(requestMarker)) byMarker.set(requestMarker, []);
      byMarker.get(requestMarker).push(request.requestId);
    }
    result.scheduledRowsEvidence = rows.map((scheduled) => {
      const scheduledId = String(scheduled._id || scheduled.id);
      const requestMarker = scheduled.payload?.marker;
      const requestIds = byMarker.get(requestMarker) || [];
      return { scheduledRowId: scheduledId, targetRequestIds: requestIds, distinctTargetRequestCount: new Set(requestIds).size };
    });
    const expectedMarkerOrder = [...(result.mongoRowsEvidence || [])]
      .sort((a, b) => new Date(a.scheduledFor) - new Date(b.scheduledFor))
      .map((item) => item.payload?.marker);
    // The scheduler claims rows oldest-first, but it dispatches up to its
    // configured concurrency. Network receipt order is therefore not a
    // guarantee of claim order; verify complete, once-only delivery below.
    result.concurrentDispatchOrderNotGuaranteed = true;
    result.receiptOrderMatchesScheduledFor = JSON.stringify(actualMarkerOrder) === JSON.stringify(expectedMarkerOrder);
  } else if (scenario.id === 'duplicate-create-same-appointment') {
    result.scheduledRowsEvidence = rows.map((scheduled, index) => ({
      scheduledRowId: String(scheduled._id || scheduled.id),
      targetRequestIds: result.targetRequestIds[index] ? [result.targetRequestIds[index]] : [],
      distinctTargetRequestCount: result.targetRequestIds[index] ? 1 : 0,
    }));
  } else {
    result.scheduledRowsEvidence = [{
      scheduledRowId: rowId,
      targetRequestIds: result.targetRequestIds,
      distinctTargetRequestCount: result.targetDistinctRequestIds,
    }];
  }
  if (companion) {
    result.scheduledRowsEvidence.push({
      scheduledRowId: companion.rowId,
      targetRequestIds: result.companionTargetRequestIds || [],
      distinctTargetRequestCount: new Set(result.companionTargetRequestIds || []).size,
    });
  }

  const finalListing = await api(
    ctx.apiBase,
    ctx.orgToken,
    'GET',
    `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`
  );
  const stats = await api(
    ctx.apiBase,
    ctx.orgToken,
    'GET',
    `/scheduled-integrations/stats?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}`
  );
  result.apiEvidence.push(
    { method: 'GET', path: '/scheduled-integrations', count: (finalListing.scheduledIntegrations || []).length },
    { method: 'GET', path: '/scheduled-integrations/stats', stats: stats.stats || stats }
  );
  const uiRows = ['past-due-burst-after-downtime', 'duplicate-create-same-appointment'].includes(scenario.id)
    ? scheduledRowIds.map((id) => (finalListing.scheduledIntegrations || []).find((x) => String(x._id || x.id) === id))
    : [(finalListing.scheduledIntegrations || []).find((x) => String(x._id || x.id) === rowId)];
  const dbFinal = mongoRow(rowId, ctx.orgId);
  result.mongoEvidence = { status: dbFinal.status, scheduledFor: dbFinal.scheduledFor, processingStartedAt: dbFinal.processingStartedAt || null };
  const uiRow = uiRows[0];
  const uiTime = uiRow && new Date(uiRow.scheduledFor).getTime();
  const dbTime = new Date(dbFinal.scheduledFor).getTime();
  result.uiMongoConsistent = Boolean(uiRow && String(uiRow.status).toUpperCase() === String(dbFinal.status).toUpperCase() && uiTime === dbTime);

  if (['past-due-burst-after-downtime', 'duplicate-create-same-appointment'].includes(scenario.id) && scheduledRowIds.length > 1) {
    const dbRows = mongoRows(scheduledRowIds, ctx.orgId);
    result.mongoRowsEvidence = dbRows.map((x) => ({ scheduledRowId: x._id, status: x.status, scheduledFor: x.scheduledFor, payload: x.payload }));
    result.uiMongoConsistent =
      uiRows.length === 200 &&
      uiRows.every(
        (item) =>
          item &&
          String(item.status).toUpperCase() === String(dbRows.find((x) => x._id === String(item._id || item.id))?.status).toUpperCase() &&
          new Date(item.scheduledFor).getTime() === new Date(dbRows.find((x) => x._id === String(item._id || item.id))?.scheduledFor).getTime()
      );
  }
  if (companion) {
    const companionListing = await api(
      ctx.apiBase,
      ctx.orgToken,
      'GET',
      `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(companion.integrationId)}&limit=500`
    );
    const companionStats = await api(
      ctx.apiBase,
      ctx.orgToken,
      'GET',
      `/scheduled-integrations/stats?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(companion.integrationId)}`
    );
    const companionUiRow = (companionListing.scheduledIntegrations || []).find((x) => String(x._id || x.id) === companion.rowId);
    const companionDbRow = mongoRow(companion.rowId, ctx.orgId);
    result.companionMongoEvidence = { status: companionDbRow.status, scheduledFor: companionDbRow.scheduledFor };
    result.companionUiMongoConsistent = Boolean(
      companionUiRow &&
        String(companionUiRow.status).toUpperCase() === String(companionDbRow.status).toUpperCase() &&
        new Date(companionUiRow.scheduledFor).getTime() === new Date(companionDbRow.scheduledFor).getTime()
    );
    result.uiMongoConsistent = result.uiMongoConsistent && result.companionUiMongoConsistent;
    result.apiEvidence.push(
      { method: 'GET', path: '/scheduled-integrations', companionCount: (companionListing.scheduledIntegrations || []).length },
      { method: 'GET', path: '/scheduled-integrations/stats', companionStats: companionStats.stats || companionStats }
    );
  }

  const ev = await fetchExecutionEvidence(ctx, integrationId, {
    limit: scenario.id === 'past-due-burst-after-downtime' ? 500 : 100,
    maxTraces: 10,
  });
  result.apiEvidence.push(
    { method: 'GET', path: '/execution-logs', note: 'Fetched after delivery', count: ev.executionLogs.length },
    { method: 'GET', path: '/logs/:id/trace', rows: ev.traceReads }
  );

  const isRecoveryReplay = ['stuck-processing-reset', 'kill-9-mid-send'].includes(scenario.id);
  const expectedCallCount = scenario.id === 'past-due-burst-after-downtime' ? 200
    : cancelBeforeDue || cancelBeforeCreate ? 0 : isRecoveryReplay ? 2 : actionsCount;
  const deliveryCountOk =
    result.targetDistinctRequestIds === result.targetRequestIds.length &&
    result.targetRequestIds.length === expectedCallCount &&
    (!companion || ((result.companionTargetRequestIds || []).length === 1 && new Set(result.companionTargetRequestIds).size === 1));
  const exactlyOnce = !isRecoveryReplay && deliveryCountOk;
  result.atLeastOnceWithStableIdempotencyKey = isRecoveryReplay && result.targetRequestIds.length >= 2 && replayKeyStable;
  const isLongActions = ['scheduler-cycle-blocked-by-long-send', 'multi-action-61-real'].includes(scenario.id);
  const targetOk = isLongActions
    ? result.targetRequestIds.length === 61
    : scenario.id === 'past-due-burst-after-downtime'
      ? result.targetRequestIds.length === 200 &&
        result.scheduledRowsEvidence.every((x) => x.distinctTargetRequestCount === 1)
      : scenario.id === 'duplicate-create-same-appointment'
        ? result.targetRequestIds.length === 1 && scheduledRowIds.length === 1
        : cancelBeforeDue || cancelBeforeCreate
          ? result.targetRequestIds.length === 0
          : result.targetRequestIds.length >= 1;
  const uiOk = result.uiMongoConsistent;
  result.actual = `targetCalls=${result.targetRequestIds.length}; distinctRequestIds=${result.targetDistinctRequestIds}; mongoStatus=${dbFinal.status}; scheduledFor=${dbFinal.scheduledFor}; UI/Mongo consistent=${uiOk}`;
  if (['stuck-processing-reset', 'kill-9-mid-send'].includes(scenario.id)) {
    result.actual += `; recovery=at-least-once with stable idempotency key (${replayKeyStable})`;
  }
  result.evidence = [
    `row=${rowId}`, `marker=${marker}`, `targetRequestIds=${result.targetRequestIds.join(',')}`,
    isRecoveryReplay ? `atLeastOnceWithStableIdempotencyKey=${result.atLeastOnceWithStableIdempotencyKey}` : `exactlyOnce=${exactlyOnce}`,
    `uiMongoConsistent=${uiOk}`,
  ];
  if (companion) {
    result.evidence.push(
      `companionRow=${companion.rowId}`,
      `companionRequestIds=${(result.companionTargetRequestIds || []).join(',')}`,
      `companionDelayFromDueMs=${result.companionDelayFromDueMs}`,
      `companionUiMongoConsistent=${result.companionUiMongoConsistent}`
    );
  }
  result.durationMs = Date.now() - started;
  result.assertionScope = 'scenario-specific assertions executed';
  const expectedTerminal = cancelBeforeDue || cancelBeforeCreate ? 'CANCELLED' : 'SENT';
  const specialAssertionOk =
    (scenario.id !== 'cancel-nonexistent' || result.nonexistentCancelStatus === 404) &&
    (!['reschedule-same-appointment', 'reschedule-in-the-past'].includes(scenario.id) || result.rescheduleApiMongoMatches) &&
    (scenario.id !== 'reschedule-same-appointment' || result.noSendBeforeRescheduledDue);
  result.classification = uiOk && targetOk && deliveryCountOk && replayKeyStable && specialAssertionOk && terminalStatus === expectedTerminal ? 'PASS' : 'BUG-SUSPECT';
  return result;
}

function helpText() {
  return [
    'Usage: node tools/scheduled-torture/run.js [--dry-run] [--group-a | --group-b | --all] [--only <scenario-id[,id2]>]',
    'Default live run executes group A (23 scenarios).',
  ].join('\n');
}

function formatIdsForReport(ids = []) {
  if (!ids.length) return 'none';
  if (ids.length <= 100) return ids.join(', ');
  return `${ids.slice(0, 10).join(', ')}, ... (${ids.length} total) ..., ${ids.slice(-5).join(', ')}`;
}

async function cleanupOrg(apiBase, superToken, entry) {
  let deletedRows = 0;
  if (entry.markers?.length) {
    try {
      deletedRows = mongoDeleteSuiteRows(entry.orgId, entry.markers);
    } catch (error) {
      process.stderr.write(`Scheduled-row cleanup failed for suite org ${entry.orgId}: ${error.message}\n`);
    }
  }
  if (entry.orgToken) {
    for (const jid of entry.scheduledJobs || []) {
      await api(apiBase, entry.orgToken, 'DELETE', `/scheduled-jobs/${encodeURIComponent(jid)}?orgId=${entry.orgId}`).catch(() => {});
    }
    for (const id of entry.integrations || []) {
      await api(apiBase, entry.orgToken, 'DELETE', `/outbound-integrations/${encodeURIComponent(id)}?orgId=${entry.orgId}`).catch(() => {});
    }
  }
  if (!entry.deleted) {
    await api(apiBase, superToken, 'DELETE', `/admin/orgs/${entry.orgId}?force=true`).catch(() => {});
  }
  return deletedRows;
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(`${helpText()}\n`);
    return;
  }
  const selected = selectScenarios(options);
  if (options.dryRun) {
    for (const s of selected) process.stdout.write(`${s.id}\t${s.family}\n`);
    process.stdout.write(`Total: ${selected.length} scenarios\n`);
    return;
  }
  const env = readEnvFile(process.env.BENCH_ENV_FILE);
  const apiBase = env.BENCH_API_URL || env.ICP_API_BASE_URL || API_DEFAULT;
  assertLocalUrl(apiBase, 'API URL');
  assertProject(env.DOCKER_PROJECT || PROJECT);
  const superToken = env.BENCH_SUPER_ADMIN_TOKEN || env.ICP_AUTH_TOKEN || env.SUPER_ADMIN_TOKEN;
  if (!superToken) throw new Error('Secure benchmark env file must provide a SUPER_ADMIN JWT');

  let target;
  let orgId;
  let orgToken;
  const results = [];
  let activeContext;
  const runId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const cleanupSummary = { orgsCleaned: [], totalSuiteRowsDeleted: 0, targetStopped: false, stackHealthy: false };

  try {
    target = startTarget();
    await waitReady(target.localUrl);
    const createdOrg = await api(apiBase, superToken, 'POST', '/admin/orgs', {
      name: `scheduled torture ${runId}`,
      code: `ST${Date.now()}`,
    });
    orgId = createdOrg.org.orgId;
    await api(apiBase, superToken, 'PUT', `/admin/orgs/${orgId}`, { internalNetworkAllowlist: [TARGET] });
    const impersonated = await api(apiBase, superToken, 'POST', '/auth/impersonate', { orgId, role: 'ORG_ADMIN' });
    orgToken = impersonated.accessToken;
    await api(apiBase, orgToken, 'PUT', `/event-sources/${orgId}`, { type: 'http_push', config: {} });

    const ctx = {
      runId,
      apiBase,
      superToken,
      orgId,
      orgToken,
      target,
      integrations: [],
      scheduledJobs: [],
      markers: [],
      extraOrgs: [],
      backendNeedsRestore: false,
    };
    activeContext = ctx;

    for (const scenario of selected) {
      try {
        const result = await executeScenario(scenario, ctx);
        results.push(result);
        process.stdout.write(`[${results.length}/${selected.length}] ${scenario.id} ${result.classification}\n`);
      } catch (error) {
        results.push({
          ...scenarioResult(scenario),
          classification: 'FAIL',
          actual: `Harness error: ${error.message}`,
          evidence: [`harnessError=${error.message}`],
        });
        process.stdout.write(`[${results.length}/${selected.length}] ${scenario.id} FAIL (harness error: ${error.message})\n`);
      }
    }
  } finally {
    stopSecondBackend();
    if (!containerRunning('icptest-mongodb-1')) docker('start', ['icptest-mongodb-1']);
    await waitMongoHealthy(90_000).catch(() => {});
    if (!containerRunning('icptest-clickhouse-1')) docker('start', ['icptest-clickhouse-1']);
    await waitClickhouseHealthy(90_000).catch(() => {});
    if (!containerRunning('icptest-backend-1')) docker('start', ['icptest-backend-1']);
    if (activeContext?.backendNeedsRestore || !containerRunning('icptest-backend-1')) {
      await waitBackendHealthy(apiBase, 90_000).catch(() => {});
    }
    if (superToken) {
      for (const extra of activeContext?.extraOrgs || []) {
        const d = await cleanupOrg(apiBase, superToken, extra);
        cleanupSummary.orgsCleaned.push({ orgId: extra.orgId, deletedRows: d });
        cleanupSummary.totalSuiteRowsDeleted += d;
      }
      if (orgId) {
        const d = await cleanupOrg(apiBase, superToken, {
          orgId,
          orgToken,
          markers: activeContext?.markers || [],
          integrations: activeContext?.integrations || [],
          scheduledJobs: activeContext?.scheduledJobs || [],
          deleted: false,
        });
        cleanupSummary.orgsCleaned.push({ orgId, deletedRows: d });
        cleanupSummary.totalSuiteRowsDeleted += d;
        process.stdout.write(`Cleaned ${cleanupSummary.totalSuiteRowsDeleted} suite scheduled rows across ${cleanupSummary.orgsCleaned.length} temp org(s)\n`);
      }
    }
    if (target) {
      stopTarget();
      cleanupSummary.targetStopped = true;
    }
    const stackStatuses = await verifyAllIcptestHealthy(apiBase);
    cleanupSummary.stackHealthy = true;
    cleanupSummary.stackStatuses = stackStatuses;
  }

  const outDir = path.join(ROOT, 'docs/benchmarks/scheduled-results/2026-11-29');
  fs.mkdirSync(outDir, { recursive: true });
  const previousPath = path.join(outDir, 'results.json');
  let priorResults = [];
  try {
    priorResults = JSON.parse(fs.readFileSync(previousPath, 'utf8')).results || [];
  } catch {
    /* first live run */
  }
  const byId = new Map(priorResults.map((row) => [row.id, row]));
  for (const row of results) byId.set(row.id, row);

  // Preserve canonical catalog order for any scenario in catalog, plus any extras
  const allResults = [];
  for (const cat of scenarios) {
    if (byId.has(cat.id)) allResults.push(byId.get(cat.id));
  }
  for (const [id, row] of byId.entries()) {
    if (!scenarios.some((c) => c.id === id)) allResults.push(row);
  }

  for (const row of allResults) {
    if (row.assertionScope === 'scheduled delivery smoke only; catalog-specific behavior remains unasserted' && row.classification === 'PASS') {
      row.classification = 'SMOKE_PASS';
    }
  }

  const counts = summarize(allResults);
  const allCatalogComplete = scenarios.every((s) => byId.has(s.id) && byId.get(s.id).classification !== 'NOT_RUN');
  const anySmoke = allResults.some((r) => r.classification === 'SMOKE_PASS');
  const mode = allCatalogComplete && !anySmoke
    ? 'full suite (group-a + group-b live execution)'
    : options.all
      ? 'all live execution'
      : options.groupB
        ? 'group-b live execution'
        : options.only
          ? 'incremental live execution'
          : 'group-a live execution (with focused rerun)';

  fs.writeFileSync(
    previousPath,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), orgId: null, mode, counts, cleanupSummary, results: allResults }, null, 2)}\n`
  );

  const lines = [
    '# Scheduled / delayed integration torture suite',
    '',
    '- Date: 2026-11-29',
    `- Mode: ${mode}`,
    '- Stack: icptest',
    `- Counts: ${JSON.stringify(counts)}`,
    '- Cleanup evidence: [cleanup.md](cleanup.md)',
    '',
    '## Interpretation',
    '',
    '- `PASS` means scenario-specific catalog expectations, delivery/outcome assertions, and API/Mongo consistency checks all passed.',
    '- `BUG-SUSPECT` means a scenario-specific expectation or consistency invariant failed against the product under test (see [defects.md](defects.md)).',
    '- `FAIL` means a harness or runtime failure prevented clean assertion.',
    '',
    '## Results',
    '',
  ];

  for (const r of allResults) {
    lines.push(
      `### ${r.id}: ${r.classification}`,
      '',
      `- Family: ${r.family}`,
      `- Assertion scope: ${r.assertionScope || 'scenario-specific result unavailable'}`,
      `- Expected: ${r.expected}`,
      `- Actual: ${r.actual}`,
      `- Target request IDs: ${formatIdsForReport(r.targetRequestIds || [])}`,
      `- UI/Mongo consistent: ${r.uiMongoConsistent ?? 'not established'}`,
      ...(r.companionDelayFromDueMs == null ? [] : [`- Companion reminder delay from due: ${r.companionDelayFromDueMs} ms`]),
      ''
    );
  }
  fs.writeFileSync(path.join(outDir, 'report.md'), `${lines.join('\n').trimEnd()}\n`);
  process.stdout.write(`Wrote ${path.relative(ROOT, outDir)} (${allResults.length} recorded scenarios)\n`);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  PROJECT,
  API_DEFAULT,
  parseArgs,
  readEnvFile,
  selectScenarios,
  summarize,
  api,
  main,
  mongoRow,
  mongoSetDue,
  mongoBackdateProcessing,
};
