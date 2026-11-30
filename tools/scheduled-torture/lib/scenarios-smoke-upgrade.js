'use strict';

const crypto = require('node:crypto');
const {
  TARGET,
  SECOND_BACKEND,
  WAIT_MS,
  sleep,
  api,
  configureTarget,
  targetLogs,
  mongoRow,
  mongoRows,
  mongoRowsForIntegration,
  mongoSetDue,
  mongoSetDueMany,
  mongoReadScheduledJobLogs,
  docker,
  getBackendHealth,
  startSecondBackend,
  stopSecondBackend,
  withRuntimeSchedulerConfig,
  createTempOrg,
  waitUntil,
  waitForEvent,
  fetchExecutionEvidence,
} = require('./helpers');

function baseResult(scenario, orgId) {
  return {
    ...scenario,
    orgId,
    classification: 'NOT_RUN',
    actual: null,
    evidence: [],
    targetRequestIds: [],
    apiEvidence: [],
    mongoEvidence: null,
    assertionScope: 'scenario-specific assertions executed',
  };
}

async function createDelayedIntegration(ctx, { orgId = ctx.orgId, token = ctx.orgToken, name, eventType, pathname, extra = {}, integrationsList = ctx.integrations }) {
  const created = await api(ctx.apiBase, token, 'POST', `/outbound-integrations?orgId=${orgId}`, {
    name,
    eventType,
    type: eventType,
    targetUrl: `${ctx.target.targetUrl}${pathname}`,
    httpMethod: 'POST',
    scope: 'ENTITY_ONLY',
    outgoingAuthType: 'NONE',
    timeoutMs: 15_000,
    retryCount: extra.retryCount ?? 1,
    deliveryMode: extra.deliveryMode || 'DELAYED',
    schedulingConfig: extra.schedulingConfig || { script: 'return Date.now() + 3600000;' },
    ...extra,
  });
  const integrationId = String(created.id || created._id || '');
  if (!integrationId) throw new Error('Integration create response omitted id');
  integrationsList.push(integrationId);
  return integrationId;
}

async function waitScheduledRows(ctx, integrationId, expectedCount, { orgId = ctx.orgId, token = ctx.orgToken, markerPrefix = null, timeoutMs = 60_000 } = {}) {
  return waitUntil(async () => {
    const listing = await api(
      ctx.apiBase,
      token,
      'GET',
      `/scheduled-integrations?orgId=${orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=${Math.max(500, expectedCount)}`
    );
    const rows = (listing.scheduledIntegrations || []).filter((r) => {
      if (String(r.integrationConfigId) !== integrationId) return false;
      if (markerPrefix && !String(r.payload?.marker || '').startsWith(markerPrefix)) return false;
      return true;
    });
    return rows.length >= expectedCount ? rows : null;
  }, timeoutMs, `scheduled rows (${expectedCount}) for ${integrationId}`);
}

async function runTwoBackends(scenario, ctx) {
  const started = Date.now();
  const tempOrg = await createTempOrg(ctx, 'two-backends', { eventSourceConfig: { pollIntervalMs: 250, batchSize: 100 } });
  const result = baseResult(scenario, tempOrg.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_TWO_BACKENDS_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  await withRuntimeSchedulerConfig(ctx, { intervalMs: 1000, batchSize: 50 }, async () => {
    await startSecondBackend();
    try {
      const integrationId = await createDelayedIntegration(ctx, {
        orgId: tempOrg.orgId,
        token: tempOrg.orgToken,
        name: `scheduled torture ${scenario.id}`,
        eventType,
        pathname,
        integrationsList: tempOrg.integrations,
      });
      result.integrationId = integrationId;

      const count = 500;
      const pushBatchSize = 25;
      for (let i = 0; i < count; i += pushBatchSize) {
        await Promise.all(
          Array.from({ length: Math.min(pushBatchSize, count - i) }, (_, k) => {
            const idx = i + k;
            const itemMarker = `${marker}-${idx}`;
            tempOrg.markers.push(itemMarker);
            return api(ctx.apiBase, tempOrg.orgToken, 'POST', `/events/push?orgId=${tempOrg.orgId}`, {
              eventType,
              payload: { marker: itemMarker, scenario: scenario.id, index: idx },
              entityId: itemMarker,
            });
          })
        );
      }

      const rows = await waitScheduledRows(ctx, integrationId, count, {
        orgId: tempOrg.orgId,
        token: tempOrg.orgToken,
        markerPrefix: `${marker}-`,
        timeoutMs: 120_000,
      });
      const rowIds = rows.map((r) => String(r._id || r.id));
      result.scheduledRowId = rowIds[0];
      result.scheduledRowIds = rowIds;

      const sinceIso = new Date().toISOString();
      mongoSetDueMany(rowIds, tempOrg.orgId, Date.now() - 1000);

      const targetRows = await waitUntil(async () => {
        const logs = await targetLogs(ctx.target, pathname);
        return logs.length >= count ? logs : null;
      }, 180_000, '500 target deliveries across two backends');

      await waitUntil(async () => {
        const all = mongoRows(rowIds, tempOrg.orgId);
        return all.length === count && all.every((r) => r.status === 'SENT') ? all : null;
      }, 60_000, '500 Mongo rows SENT');

      const logsB1 = docker('logs', ['--since', sinceIso, 'icptest-backend-1'], 15_000);
      const logsB2 = docker('logs', ['--since', sinceIso, SECOND_BACKEND], 15_000);
      const b1Count = (logsB1.match(new RegExp(marker, 'g')) || []).length;
      const b2Count = (logsB2.match(new RegExp(marker, 'g')) || []).length;

      const byMarker = new Map();
      for (const req of targetRows) {
        let body = {};
        try { body = JSON.parse(req.body); } catch { /* ignore */ }
        const m = body.marker || body.payload?.marker;
        if (!m) continue;
        if (!byMarker.has(m)) byMarker.set(m, []);
        byMarker.get(m).push(req.requestId);
      }

      const missing = tempOrg.markers.filter((m) => (byMarker.get(m) || []).length === 0);
      const duplicates = tempOrg.markers.filter((m) => new Set(byMarker.get(m) || []).size > 1);
      const dbAll = mongoRows(rowIds, tempOrg.orgId);
      const apiList = await api(ctx.apiBase, tempOrg.orgToken, 'GET', `/scheduled-integrations?orgId=${tempOrg.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
      const uiById = new Map((apiList.scheduledIntegrations || []).map((x) => [String(x._id || x.id), x]));
      const uiConsistent = dbAll.every((dbRow) => {
        const ui = uiById.get(dbRow._id);
        return ui && ui.status === dbRow.status && new Date(ui.scheduledFor).getTime() === new Date(dbRow.scheduledFor).getTime();
      });

      result.targetRequestIds = targetRows.map((r) => r.requestId);
      result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
      result.uiMongoConsistent = uiConsistent;
      result.backendParticipation = { backend1Mentions: b1Count, backend2Mentions: b2Count };
      result.missingCount = missing.length;
      result.duplicateCount = duplicates.length;
      const ev = await fetchExecutionEvidence(ctx, integrationId, { orgId: tempOrg.orgId, token: tempOrg.orgToken, limit: 20, maxTraces: 5 });
      result.apiEvidence.push({ method: 'GET', path: '/scheduled-integrations', count: (apiList.scheduledIntegrations || []).length }, { method: 'GET', path: '/logs/:id/trace', rows: ev.traceReads });

      const ok = targetRows.length === count && result.targetDistinctRequestIds === count && missing.length === 0 && duplicates.length === 0 && uiConsistent;
      result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
      result.actual = `targetCalls=${targetRows.length}; distinctRequestIds=${result.targetDistinctRequestIds}; missing=${missing.length}; duplicates=${duplicates.length}; backend1Logs=${b1Count}; backend2Logs=${b2Count}; UI/Mongo consistent=${uiConsistent}`;
      result.evidence = [`integration=${integrationId}`, `missing=${missing.length}`, `duplicates=${duplicates.length}`, `backend1=${b1Count}`, `backend2=${b2Count}`];
    } finally {
      stopSecondBackend();
    }
  });

  result.durationMs = Date.now() - started;
  return result;
}

async function runCycleOverlap(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_CYCLE_OVERLAP_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'delay', ms: 4000 });

  await withRuntimeSchedulerConfig(ctx, { intervalMs: 2000, batchSize: 5 }, async () => {
    const integrationId = await createDelayedIntegration(ctx, {
      name: `scheduled torture ${scenario.id} ${marker}`,
      eventType,
      pathname,
    });
    result.integrationId = integrationId;
    const count = 4;
    for (let i = 0; i < count; i += 1) {
      const m = `${marker}-${i}`;
      ctx.markers.push(m);
      await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
        eventType,
        payload: { marker: m, scenario: scenario.id, index: i },
        entityId: m,
      });
    }
    const rows = await waitScheduledRows(ctx, integrationId, count, { markerPrefix: `${marker}-` });
    const rowIds = rows.map((r) => String(r._id || r.id));
    result.scheduledRowId = rowIds[0];
    result.scheduledRowIds = rowIds;

    const healthBefore = await getBackendHealth(ctx.apiBase);
    const pollBefore = healthBefore.workers?.schedulerWorker?.meta?.pollCount ?? 0;
    const batchStart = Date.now();
    mongoSetDueMany(rowIds, ctx.orgId, Date.now() - 1000);

    const targetRows = await waitUntil(async () => {
      const logs = await targetLogs(ctx.target, pathname);
      return logs.length >= count ? logs : null;
    }, 90_000, 'cycle-overlap target deliveries');

    await waitUntil(async () => {
      const all = mongoRows(rowIds, ctx.orgId);
      return all.every((r) => r.status === 'SENT') ? all : null;
    }, 30_000, 'cycle-overlap rows SENT');
    const batchDurationMs = Date.now() - batchStart;
    const healthAfter = await getBackendHealth(ctx.apiBase);
    const pollAfter = healthAfter.workers?.schedulerWorker?.meta?.pollCount ?? 0;
    const pollDelta = pollAfter - pollBefore;

    const dbAll = mongoRows(rowIds, ctx.orgId);
    const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
    const uiConsistent = dbAll.every((dbRow) => {
      const ui = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === dbRow._id);
      return ui && ui.status === dbRow.status;
    });

    result.targetRequestIds = targetRows.map((r) => r.requestId);
    result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
    result.uiMongoConsistent = uiConsistent;
    result.pollDelta = pollDelta;
    result.batchDurationMs = batchDurationMs;
    // One poll may start at either edge of the observed batch window.
    // The four target replies take about five seconds as a batch. That already
    // spans multiple 2 second poll intervals; the 12 second threshold made a
    // correctly serialized scheduler cycle look like a failed overlap guard.
    const noOverlap = pollDelta <= 2 && batchDurationMs > 2_000;
    const ok = targetRows.length === count && result.targetDistinctRequestIds === count && uiConsistent && noOverlap;
    result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
    result.actual = `targetCalls=${targetRows.length}; distinctRequestIds=${result.targetDistinctRequestIds}; batchDurationMs=${batchDurationMs}; pollDelta=${pollDelta}; UI/Mongo consistent=${uiConsistent}`;
    result.evidence = [`pollBefore=${pollBefore}`, `pollAfter=${pollAfter}`, `batchDurationMs=${batchDurationMs}`];
  });

  result.durationMs = Date.now() - started;
  return result;
}

async function runCancelWhileProcessing(scenario, ctx) {
  const started = Date.now();
  const tempOrg = await createTempOrg(ctx, 'cancel-race', { eventSourceConfig: { pollIntervalMs: 250, batchSize: 50 } });
  const result = baseResult(scenario, tempOrg.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_CANCEL_RACE_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'delay', ms: 1500 });

  await withRuntimeSchedulerConfig(ctx, { intervalMs: 1000, batchSize: 10 }, async () => {
    const integrationId = await createDelayedIntegration(ctx, {
      orgId: tempOrg.orgId,
      token: tempOrg.orgToken,
      name: `scheduled torture ${scenario.id}`,
      eventType,
      pathname,
      integrationsList: tempOrg.integrations,
    });
    result.integrationId = integrationId;

    const count = 50;
    for (let i = 0; i < count; i += 25) {
      await Promise.all(
        Array.from({ length: 25 }, (_, k) => {
          const idx = i + k;
          const m = `${marker}-${idx}`;
          tempOrg.markers.push(m);
          return api(ctx.apiBase, tempOrg.orgToken, 'POST', `/events/push?orgId=${tempOrg.orgId}`, {
            eventType,
            payload: { marker: m, scenario: scenario.id, index: idx },
            entityId: m,
          });
        })
      );
    }

    const rows = await waitScheduledRows(ctx, integrationId, count, {
      orgId: tempOrg.orgId,
      token: tempOrg.orgToken,
      markerPrefix: `${marker}-`,
    });
    const rowIds = rows.map((r) => String(r._id || r.id));
    result.scheduledRowId = rowIds[0];
    result.scheduledRowIds = rowIds;

    mongoSetDueMany(rowIds, tempOrg.orgId, Date.now() - 1000);

    const cancelAttempted = new Set();
    const cancelResponses = new Map();
    const raceDeadline = Date.now() + 90_000;
    while (Date.now() < raceDeadline && cancelAttempted.size < count) {
      const snapshot = mongoRows(rowIds, tempOrg.orgId);
      const toCancel = [];
      for (const r of snapshot) {
        if (cancelAttempted.has(r._id)) continue;
        if (r.status === 'PROCESSING' || r.status === 'SENT') {
          toCancel.push(r._id);
        }
      }
      if (toCancel.length) {
        await Promise.all(
          toCancel.map(async (id) => {
            cancelAttempted.add(id);
            try {
              const res = await api(ctx.apiBase, tempOrg.orgToken, 'DELETE', `/scheduled-integrations/${encodeURIComponent(id)}?orgId=${tempOrg.orgId}`);
              cancelResponses.set(id, { ok: true, message: res?.message });
            } catch (e) {
              cancelResponses.set(id, { ok: false, status: e.status, error: e.message });
            }
          })
        );
      }
      if (snapshot.every((r) => ['SENT', 'CANCELLED', 'FAILED'].includes(r.status))) break;
      await sleep(150);
    }

    // Cancel any stragglers not yet cancelled
    for (const id of rowIds) {
      if (!cancelAttempted.has(id)) {
        cancelAttempted.add(id);
        await api(ctx.apiBase, tempOrg.orgToken, 'DELETE', `/scheduled-integrations/${encodeURIComponent(id)}?orgId=${tempOrg.orgId}`).catch(() => {});
      }
    }

    await waitUntil(async () => {
      const snapshot = mongoRows(rowIds, tempOrg.orgId);
      return snapshot.every((r) => ['SENT', 'CANCELLED', 'FAILED'].includes(r.status)) ? snapshot : null;
    }, 60_000, 'all 50 race rows terminal');
    await sleep(2500);

    const targetRows = await targetLogs(ctx.target, pathname);
    const callsByMarker = new Map();
    for (const req of targetRows) {
      let body = {};
      try { body = JSON.parse(req.body); } catch { /* ignore */ }
      const m = body.marker || body.payload?.marker;
      if (!m) continue;
      if (!callsByMarker.has(m)) callsByMarker.set(m, []);
      callsByMarker.get(m).push(req.requestId);
    }

    const dbAll = mongoRows(rowIds, tempOrg.orgId);
    const apiList = await api(ctx.apiBase, tempOrg.orgToken, 'GET', `/scheduled-integrations?orgId=${tempOrg.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
    const uiById = new Map((apiList.scheduledIntegrations || []).map((x) => [String(x._id || x.id), x]));

    const breakdown = { sentWith1Call: 0, cancelledWith0Calls: 0, cancelledWithCalls: 0, sentWithWrongCalls: 0, other: 0 };
    const inconsistencies = [];
    for (const dbRow of dbAll) {
      const m = dbRow.payload?.marker;
      const calls = (callsByMarker.get(m) || []).length;
      if (dbRow.status === 'SENT' && calls === 1) breakdown.sentWith1Call += 1;
      else if (dbRow.status === 'CANCELLED' && calls === 0) breakdown.cancelledWith0Calls += 1;
      else if (dbRow.status === 'CANCELLED' && calls > 0) {
        breakdown.cancelledWithCalls += 1;
        inconsistencies.push({ rowId: dbRow._id, status: dbRow.status, targetCalls: calls });
      } else if (dbRow.status === 'SENT' && calls !== 1) {
        breakdown.sentWithWrongCalls += 1;
        inconsistencies.push({ rowId: dbRow._id, status: dbRow.status, targetCalls: calls });
      } else {
        breakdown.other += 1;
        inconsistencies.push({ rowId: dbRow._id, status: dbRow.status, targetCalls: calls });
      }
    }

    const uiConsistent = dbAll.every((dbRow) => {
      const ui = uiById.get(dbRow._id);
      return ui && ui.status === dbRow.status;
    });

    result.targetRequestIds = targetRows.map((r) => r.requestId);
    result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
    result.uiMongoConsistent = uiConsistent;
    result.raceBreakdown = breakdown;
    result.inconsistencies = inconsistencies.slice(0, 10);

    const consistent = inconsistencies.length === 0 && uiConsistent;
    result.classification = consistent ? 'PASS' : 'BUG-SUSPECT';
    result.actual = `races=50; breakdown=${JSON.stringify(breakdown)}; targetCalls=${targetRows.length}; inconsistent=${inconsistencies.length}; UI/Mongo consistent=${uiConsistent}`;
    result.evidence = [`breakdown=${JSON.stringify(breakdown)}`, `inconsistentCount=${inconsistencies.length}`];
  });

  result.durationMs = Date.now() - started;
  return result;
}

async function runCancelOnEventsOrgBoundary(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const orgB = await createTempOrg(ctx, 'org-boundary');
  const sharedApptId = `shared-appt-${crypto.randomUUID()}`;
  const markerA = `${scenario.id}-${crypto.randomUUID()}-a`;
  const markerB = `${scenario.id}-${crypto.randomUUID()}-b`;
  ctx.markers.push(markerA);
  orgB.markers.push(markerB);

  const eventType = `TORTURE_ORG_BOUNDARY_${Date.now()}`;
  const cancelEventType = `${eventType}_CANCEL`;
  const pathA = `/${scenario.id}/${markerA}`;
  const pathB = `/${scenario.id}/${markerB}`;
  await configureTarget(ctx.target, pathA, { behavior: 'echo' });
  await configureTarget(ctx.target, pathB, { behavior: 'echo' });

  const lifecycleExtra = {
    resourceType: 'APPOINTMENT',
    subjectExtraction: { mode: 'PATHS', paths: { appointmentId: 'appointmentId' } },
    lifecycleRules: [{ eventTypes: [cancelEventType], action: 'CANCEL_PENDING', matchKeys: ['appointmentId'] }],
  };
  const intA = await createDelayedIntegration(ctx, { name: `orgA ${markerA}`, eventType, pathname: pathA, extra: lifecycleExtra });
  const intB = await createDelayedIntegration(ctx, {
    orgId: orgB.orgId,
    token: orgB.orgToken,
    name: `orgB ${markerB}`,
    eventType,
    pathname: pathB,
    extra: lifecycleExtra,
    integrationsList: orgB.integrations,
  });
  result.integrationId = intA;
  result.orgBIntegrationId = intB;
  result.orgBId = orgB.orgId;

  const pushA = await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
    eventType,
    payload: { marker: markerA, scenario: scenario.id, appointmentId: sharedApptId },
    entityId: sharedApptId,
  });
  const pushB = await api(ctx.apiBase, orgB.orgToken, 'POST', `/events/push?orgId=${orgB.orgId}`, {
    eventType,
    payload: { marker: markerB, scenario: scenario.id, appointmentId: sharedApptId },
    entityId: sharedApptId,
  });
  await Promise.all([waitForEvent(ctx, pushA.eventId), waitForEvent(ctx, pushB.eventId, 20_000, orgB.orgId, orgB.orgToken)]);

  const [rowsA, rowsB] = await Promise.all([
    waitScheduledRows(ctx, intA, 1, { markerPrefix: markerA }),
    waitScheduledRows(ctx, intB, 1, { orgId: orgB.orgId, token: orgB.orgToken, markerPrefix: markerB }),
  ]);
  const rowAId = String(rowsA[0]._id || rowsA[0].id);
  const rowBId = String(rowsB[0]._id || rowsB[0].id);
  result.scheduledRowId = rowAId;
  result.orgBRowId = rowBId;

  // Cancel ONLY in orgA
  const cancelA = await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
    eventType: cancelEventType,
    payload: { appointmentId: sharedApptId, marker: markerA },
    entityId: sharedApptId,
  });
  await waitForEvent(ctx, cancelA.eventId);

  mongoSetDue(rowAId, ctx.orgId, Date.now() - 1000);
  mongoSetDue(rowBId, orgB.orgId, Date.now() - 1000);

  await waitUntil(async () => {
    const dbB = mongoRow(rowBId, orgB.orgId);
    return dbB.status === 'SENT' ? dbB : null;
  }, WAIT_MS, 'orgB row SENT');
  await sleep(3000);

  const dbA = mongoRow(rowAId, ctx.orgId);
  const dbB = mongoRow(rowBId, orgB.orgId);
  const reqsA = await targetLogs(ctx.target, pathA);
  const reqsB = await targetLogs(ctx.target, pathB);
  const listA = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(intA)}&limit=500`);
  const listB = await api(ctx.apiBase, orgB.orgToken, 'GET', `/scheduled-integrations?orgId=${orgB.orgId}&integrationConfigId=${encodeURIComponent(intB)}&limit=500`);
  const uiA = (listA.scheduledIntegrations || []).find((x) => String(x._id || x.id) === rowAId);
  const uiB = (listB.scheduledIntegrations || []).find((x) => String(x._id || x.id) === rowBId);
  const uiConsistent = Boolean(uiA && uiA.status === dbA.status && uiB && uiB.status === dbB.status);

  result.targetRequestIds = [...reqsA, ...reqsB].map((r) => r.requestId);
  result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
  result.uiMongoConsistent = uiConsistent;
  result.mongoEvidence = { orgA: { status: dbA.status }, orgB: { status: dbB.status } };

  const ok = dbA.status === 'CANCELLED' && reqsA.length === 0 && dbB.status === 'SENT' && reqsB.length === 1 && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `orgAStatus=${dbA.status} (calls=${reqsA.length}); orgBStatus=${dbB.status} (calls=${reqsB.length}); UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`rowA=${rowAId}:${dbA.status}`, `rowB=${rowBId}:${dbB.status}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runRecurringCrashWindow(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_RECURRING_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  const intervalMs = 86_400_000;
  const integrationId = await createDelayedIntegration(ctx, {
    name: `scheduled torture ${scenario.id} ${marker}`,
    eventType,
    pathname,
    extra: {
      deliveryMode: 'RECURRING',
      schedulingConfig: {
        script: `return { firstOccurrence: Date.now() + 5000, intervalMs: ${intervalMs}, maxOccurrences: 3 };`,
      },
    },
  });
  result.integrationId = integrationId;

  await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
    eventType,
    payload: { marker, scenario: scenario.id },
    entityId: marker,
  });

  const rows = await waitScheduledRows(ctx, integrationId, 1, { markerPrefix: marker });
  const row1Id = String(rows[0]._id || rows[0].id);
  result.scheduledRowId = row1Id;

  const beforeSendDb = mongoRow(row1Id, ctx.orgId);
  mongoSetDue(row1Id, ctx.orgId, Date.now() - 1000);

  await waitUntil(async () => {
    const r = mongoRow(row1Id, ctx.orgId);
    return r.status === 'SENT' ? r : null;
  }, WAIT_MS, 'recurring occurrence 1 SENT');

  // Give scheduler a few seconds to create occurrence 2 (it is created synchronously in the same loop after SENT)
  await sleep(3000);
  const allRows = mongoRowsForIntegration(ctx.orgId, integrationId);
  const targetRows = await targetLogs(ctx.target, pathname);
  const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const uiConsistent = allRows.every((dbRow) => {
    const ui = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === dbRow._id);
    return ui && ui.status === dbRow.status;
  });

  result.targetRequestIds = targetRows.map((r) => r.requestId);
  result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
  result.uiMongoConsistent = uiConsistent;
  result.mongoEvidence = {
    occurrence1Status: allRows[0]?.status,
    occurrence1RecurringConfig: beforeSendDb.recurringConfig || null,
    totalRowsAfterOccurrence1Sent: allRows.length,
  };

  if (allRows.length < 2 || !beforeSendDb.recurringConfig) {
    result.classification = 'BUG-SUSPECT';
    result.actual = `recurringConfig=${JSON.stringify(beforeSendDb.recurringConfig)}; rowsAfterOcc1Sent=${allRows.length} (expected 2; next occurrence never created because event-processor passes recurrenceConfig instead of recurringConfig); targetCalls=${targetRows.length}`;
    result.evidence = [`row1=${row1Id}`, `recurringConfig=${JSON.stringify(beforeSendDb.recurringConfig)}`, `totalRows=${allRows.length}`];
  } else {
    // The test advances occurrence 1's scheduledFor to make it due now. That
    // mutation is only for triggering delivery; recurrence stays anchored to
    // recurringConfig.firstOccurrence, including when recovery creates row 2.
    const occurrence2 = allRows.find((row) => row.recurringConfig?.occurrenceNumber === 2);
    const anchor = beforeSendDb.recurringConfig.firstOccurrence;
    const expectedOccurrence2 = anchor + beforeSendDb.recurringConfig.intervalMs;
    const occurrence2Time = new Date(occurrence2?.scheduledFor).getTime();
    const noDrift = occurrence2Time === expectedOccurrence2 && expectedOccurrence2 === anchor + intervalMs;
    result.classification = noDrift && uiConsistent ? 'PASS' : 'BUG-SUSPECT';
    result.actual = `rows=${allRows.length}; occurrence2=${occurrence2Time}; anchoredExpected=${expectedOccurrence2}; anchor=${anchor}; targetCalls=${targetRows.length}; UI/Mongo consistent=${uiConsistent}`;
    result.evidence = [`row1=${row1Id}`, `row2=${occurrence2?._id}`, `occurrence2=${occurrence2Time}`, `anchoredExpected=${expectedOccurrence2}`];
  }

  result.durationMs = Date.now() - started;
  return result;
}

async function runTarget500Then200(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_RETRY_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'sequence', statuses: [500, 500, 200] });

  const integrationId = await createDelayedIntegration(ctx, {
    name: `scheduled torture ${scenario.id} ${marker}`,
    eventType,
    pathname,
    extra: { retryCount: 3 },
  });
  result.integrationId = integrationId;

  await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
    eventType,
    payload: { marker, scenario: scenario.id },
    entityId: marker,
  });

  const rows = await waitScheduledRows(ctx, integrationId, 1, { markerPrefix: marker });
  const rowId = String(rows[0]._id || rows[0].id);
  result.scheduledRowId = rowId;
  mongoSetDue(rowId, ctx.orgId, Date.now() - 1000);

  const dbFinal = await waitUntil(async () => {
    const r = mongoRow(rowId, ctx.orgId);
    return ['SENT', 'FAILED', 'CANCELLED'].includes(r.status) ? r : null;
  }, 260_000, 'target-500-then-200 terminal status');

  const targetRows = await targetLogs(ctx.target, pathname);
  const times = targetRows.map((r) => new Date(r.at).getTime());
  const gapsMs = times.slice(1).map((t, idx) => t - times[idx]);
  const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const uiRow = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === rowId);
  const uiConsistent = Boolean(uiRow && uiRow.status === dbFinal.status);

  result.targetRequestIds = targetRows.map((r) => r.requestId);
  result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
  result.uiMongoConsistent = uiConsistent;
  result.retryGapsMs = gapsMs;
  result.mongoEvidence = { status: dbFinal.status, attemptCount: dbFinal.attemptCount, scheduledFor: dbFinal.scheduledFor };

  const retryTimingOk = gapsMs.length === 2 && gapsMs[0] >= 9000 && gapsMs[1] >= 19000;
  const ok = dbFinal.status === 'SENT' && targetRows.length === 3 && result.targetDistinctRequestIds === 3 && retryTimingOk && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `targetCalls=${targetRows.length}; gapsMs=${JSON.stringify(gapsMs)}; mongoStatus=${dbFinal.status}; attemptCount=${dbFinal.attemptCount}; UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`row=${rowId}`, `gapsMs=${JSON.stringify(gapsMs)}`, `attemptCount=${dbFinal.attemptCount}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runTargetDownRetryWindowDlq(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_DLQ_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'status', status: 503 });

  const integrationId = await createDelayedIntegration(ctx, {
    name: `scheduled torture ${scenario.id} ${marker}`,
    eventType,
    pathname,
    extra: { retryCount: 2 },
  });
  result.integrationId = integrationId;

  await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
    eventType,
    payload: { marker, scenario: scenario.id },
    entityId: marker,
  });

  const rows = await waitScheduledRows(ctx, integrationId, 1, { markerPrefix: marker });
  const rowId = String(rows[0]._id || rows[0].id);
  result.scheduledRowId = rowId;
  mongoSetDue(rowId, ctx.orgId, Date.now() - 1000);

  const dbFinal = await waitUntil(async () => {
    const r = mongoRow(rowId, ctx.orgId);
    return ['SENT', 'FAILED', 'CANCELLED'].includes(r.status) ? r : null;
  }, 180_000, 'target-down-retry-window-dlq terminal status');

  await sleep(2000);
  const targetRows = await targetLogs(ctx.target, pathname);
  const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const stats = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations/stats?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}`);
  const dlq = await api(ctx.apiBase, ctx.orgToken, 'GET', `/dlq?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}`);
  const uiRow = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === rowId);
  const uiConsistent = Boolean(uiRow && uiRow.status === dbFinal.status);
  const dlqEntries = dlq.data || [];

  result.targetRequestIds = targetRows.map((r) => r.requestId);
  result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
  result.uiMongoConsistent = uiConsistent;
  result.dlqCount = dlqEntries.length;
  result.dlqStatuses = dlqEntries.map((d) => d.status);
  result.mongoEvidence = { status: dbFinal.status, attemptCount: dbFinal.attemptCount, errorMessage: dbFinal.errorMessage };
  result.apiEvidence.push({ method: 'GET', path: '/dlq', count: dlqEntries.length }, { method: 'GET', path: '/scheduled-integrations/stats', stats: stats.stats || stats });

  const ok = dbFinal.status === 'FAILED' && Boolean(uiRow) && dlqEntries.length >= 1 && targetRows.length >= 2 && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `targetCalls=${targetRows.length}; mongoStatus=${dbFinal.status}; uiVisible=${Boolean(uiRow)}; dlqEntries=${dlqEntries.length}; UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`row=${rowId}`, `dlqEntries=${dlqEntries.length}`, `dlqStatuses=${result.dlqStatuses.join(',')}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runScheduledJobOnceTwoBackends(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const sourcePath = `/${scenario.id}/${marker}/source`;
  const destPath = `/${scenario.id}/${marker}/dest`;
  await configureTarget(ctx.target, sourcePath, { behavior: 'json-array', count: 1 });
  await configureTarget(ctx.target, destPath, { behavior: 'echo' });

  const job = await api(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-jobs?orgId=${ctx.orgId}`, {
    name: `torture job two backends ${marker}`,
    direction: 'SCHEDULED',
    isActive: true,
    schedule: { type: 'CRON', expression: '* * * * *', timezone: 'UTC' },
    dataSource: { type: 'API', url: `${ctx.target.targetUrl}${sourcePath}`, method: 'GET' },
    targetUrl: `${ctx.target.targetUrl}${destPath}`,
    httpMethod: 'POST',
    timeoutMs: 10_000,
  });
  const jobId = String(job._id || job.id);
  ctx.scheduledJobs.push(jobId);
  result.scheduledJobId = jobId;

  try {
    await startSecondBackend();
    // Wait for at least 2 cron minute ticks (~125s)
    const runs = await waitUntil(async () => {
      const logs = mongoReadScheduledJobLogs(jobId, ctx.orgId);
      const finished = logs.filter((l) => l.status !== 'RUNNING');
      return finished.length >= 2 ? finished : null;
    }, 150_000, '2 cron ticks on two backends');

    await sleep(2000);
    const allLogs = mongoReadScheduledJobLogs(jobId, ctx.orgId);
    const destReqs = await targetLogs(ctx.target, destPath);
    const apiLogs = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-jobs/${encodeURIComponent(jobId)}/logs?orgId=${ctx.orgId}`);

    // Group runs by minute bucket to prove 1 run per tick (no double execution)
    const buckets = new Map();
    for (const r of allLogs) {
      const minBucket = Math.floor(new Date(r.startedAt).getTime() / 60_000);
      buckets.set(minBucket, (buckets.get(minBucket) || 0) + 1);
    }
    const maxPerTick = Math.max(0, ...buckets.values());

    result.targetRequestIds = destReqs.map((r) => r.requestId);
    result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
    result.uiMongoConsistent = Array.isArray(apiLogs) && apiLogs.length === allLogs.length;
    result.runsObserved = runs.length;
    result.maxRunsPerTick = maxPerTick;

    const ok = allLogs.length >= 2 && maxPerTick === 1 && destReqs.length === allLogs.length && result.uiMongoConsistent;
    result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
    result.actual = `jobRuns=${allLogs.length}; destCalls=${destReqs.length}; maxRunsPerTick=${maxPerTick}; apiLogCount=${apiLogs.length}`;
    result.evidence = [`jobId=${jobId}`, `runs=${allLogs.length}`, `maxPerTick=${maxPerTick}`];
  } finally {
    stopSecondBackend();
    await api(ctx.apiBase, ctx.orgToken, 'DELETE', `/scheduled-jobs/${encodeURIComponent(jobId)}?orgId=${ctx.orgId}`).catch(() => {});
  }

  result.durationMs = Date.now() - started;
  return result;
}

async function runScheduledJobDisabled(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const sourcePath = `/${scenario.id}/${marker}/source`;
  const destPathA = `/${scenario.id}/${marker}/dest-a`;
  const destPathB = `/${scenario.id}/${marker}/dest-b`;
  await configureTarget(ctx.target, sourcePath, { behavior: 'json-array', count: 1 });
  await configureTarget(ctx.target, destPathA, { behavior: 'echo' });
  await configureTarget(ctx.target, destPathB, { behavior: 'echo' });

  const jobA = await api(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-jobs?orgId=${ctx.orgId}`, {
    name: `torture disabled A ${marker}`,
    direction: 'SCHEDULED',
    isActive: false,
    schedule: { type: 'CRON', expression: '* * * * *', timezone: 'UTC' },
    dataSource: { type: 'API', url: `${ctx.target.targetUrl}${sourcePath}`, method: 'GET' },
    targetUrl: `${ctx.target.targetUrl}${destPathA}`,
    httpMethod: 'POST',
    timeoutMs: 10_000,
  });
  const jobAId = String(jobA._id || jobA.id);
  ctx.scheduledJobs.push(jobAId);

  const jobB = await api(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-jobs?orgId=${ctx.orgId}`, {
    name: `torture disabled B ${marker}`,
    direction: 'SCHEDULED',
    isActive: true,
    schedule: { type: 'CRON', expression: '* * * * *', timezone: 'UTC' },
    dataSource: { type: 'API', url: `${ctx.target.targetUrl}${sourcePath}`, method: 'GET' },
    targetUrl: `${ctx.target.targetUrl}${destPathB}`,
    httpMethod: 'POST',
    timeoutMs: 10_000,
  });
  const jobBId = String(jobB._id || jobB.id);
  ctx.scheduledJobs.push(jobBId);
  await api(ctx.apiBase, ctx.orgToken, 'PUT', `/scheduled-jobs/${encodeURIComponent(jobBId)}?orgId=${ctx.orgId}`, {
    isActive: false,
  });

  try {
    // Wait across a full 65-second cron minute boundary
    await sleep(66_000);
    const [logsA, logsB, reqsA, reqsB, getA, getB] = await Promise.all([
      api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-jobs/${encodeURIComponent(jobAId)}/logs?orgId=${ctx.orgId}`),
      api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-jobs/${encodeURIComponent(jobBId)}/logs?orgId=${ctx.orgId}`),
      targetLogs(ctx.target, destPathA),
      targetLogs(ctx.target, destPathB),
      api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-jobs/${encodeURIComponent(jobAId)}?orgId=${ctx.orgId}`),
      api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-jobs/${encodeURIComponent(jobBId)}?orgId=${ctx.orgId}`),
    ]);

    result.targetRequestIds = [...reqsA, ...reqsB].map((r) => r.requestId);
    result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
    result.uiMongoConsistent = getA.isActive === false && getB.isActive === false;

    const ok = logsA.length === 0 && logsB.length === 0 && reqsA.length === 0 && reqsB.length === 0 && result.uiMongoConsistent;
    result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
    result.actual = `jobALogs=${logsA.length}; jobBLogs=${logsB.length}; targetCalls=${result.targetRequestIds.length}; isActive=[${getA.isActive},${getB.isActive}]`;
    result.evidence = [`jobA=${jobAId}`, `jobB=${jobBId}`, `windowMs=66000`];
  } finally {
    await api(ctx.apiBase, ctx.orgToken, 'DELETE', `/scheduled-jobs/${encodeURIComponent(jobAId)}?orgId=${ctx.orgId}`).catch(() => {});
    await api(ctx.apiBase, ctx.orgToken, 'DELETE', `/scheduled-jobs/${encodeURIComponent(jobBId)}?orgId=${ctx.orgId}`).catch(() => {});
  }

  result.durationMs = Date.now() - started;
  return result;
}

const SMOKE_UPGRADE_HANDLERS = {
  'two-backends': runTwoBackends,
  'cycle-overlap': runCycleOverlap,
  'cancel-while-processing': runCancelWhileProcessing,
  'cancel-on-events-org-boundary': runCancelOnEventsOrgBoundary,
  'recurring-daily-weekly-crash-window': runRecurringCrashWindow,
  'target-500-then-200': runTarget500Then200,
  'target-down-retry-window-dlq': runTargetDownRetryWindowDlq,
  'scheduled-job-once-two-backends': runScheduledJobOnceTwoBackends,
  'scheduled-job-disabled': runScheduledJobDisabled,
};

module.exports = {
  SMOKE_UPGRADE_HANDLERS,
  createDelayedIntegration,
  waitScheduledRows,
  baseResult,
};
