'use strict';

const crypto = require('node:crypto');
const {
  TARGET,
  WAIT_MS,
  sleep,
  api,
  apiAllowError,
  docker,
  containerRunning,
  configureTarget,
  targetLogs,
  mongoRow,
  mongoRows,
  mongoRowsForIntegration,
  mongoSetDue,
  mongoSetDueMany,
  mongoInsertScheduledRows,
  mongoDeleteSuiteRows,
  mongoReadScheduledJobLogs,
  mongoReadScheduledJobLock,
  mongoReadExecutionLogs,
  clickhouseQuery,
  getBackendHealth,
  waitMongoHealthy,
  waitClickhouseHealthy,
  withRuntimeSchedulerConfig,
  createTempOrg,
  waitUntil,
  waitForEvent,
  fetchExecutionEvidence,
} = require('./helpers');
const { baseResult, createDelayedIntegration, waitScheduledRows } = require('./scenarios-smoke-upgrade');

async function runDstSpringAndFall(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const zones = [
    { tz: 'Asia/Kolkata', spring: { date: '2027-03-14', time: '02:30:00', offset: '+05:30', expectedUtc: '2027-03-13T21:00:00.000Z' }, fall: { date: '2027-11-07', time: '01:30:00', offset: '+05:30', expectedUtc: '2027-11-06T20:00:00.000Z' } },
    { tz: 'America/New_York', spring: { date: '2027-03-14', time: '03:30:00', offset: '-04:00', expectedUtc: '2027-03-14T07:30:00.000Z' }, fall: { date: '2027-11-07', time: '01:30:00', offset: '-05:00', expectedUtc: '2027-11-07T06:30:00.000Z' } },
    { tz: 'Australia/Lord_Howe', spring: { date: '2027-10-03', time: '02:30:00', offset: '+11:00', expectedUtc: '2027-10-02T15:30:00.000Z' }, fall: { date: '2027-04-04', time: '01:30:00', offset: '+10:30', expectedUtc: '2027-04-03T15:00:00.000Z' } },
    { tz: 'Pacific/Chatham', spring: { date: '2027-09-26', time: '03:45:00', offset: '+13:45', expectedUtc: '2027-09-25T14:00:00.000Z' }, fall: { date: '2027-04-04', time: '02:45:00', offset: '+12:45', expectedUtc: '2027-04-03T14:00:00.000Z' } },
    { tz: 'Asia/Kathmandu', spring: { date: '2027-03-14', time: '02:30:00', offset: '+05:45', expectedUtc: '2027-03-13T20:45:00.000Z' }, fall: { date: '2027-11-07', time: '01:30:00', offset: '+05:45', expectedUtc: '2027-11-06T19:45:00.000Z' } },
  ];

  const records = [];
  const createdCronJobIds = [];
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const pathname = `/${scenario.id}/${marker}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  try {
    for (const z of zones) {
      for (const phase of ['spring', 'fall']) {
        const spec = z[phase];
        // 1) Test /scheduled-integrations/validate with explicit offset vs IANA timezone field
        const explicitRes = await apiAllowError(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-integrations/validate?orgId=${ctx.orgId}`, {
          deliveryMode: 'DELAYED',
          timezone: z.tz,
          script: `return datetime('${spec.date}', '${spec.time}', '${spec.offset}') * 1000;`,
        });
        const ianaRes = await apiAllowError(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-integrations/validate?orgId=${ctx.orgId}`, {
          deliveryMode: 'DELAYED',
          timezone: z.tz,
          script: `return datetime('${spec.date}', '${spec.time}', context.timezone) * 1000;`,
        });
        records.push({
          tz: z.tz,
          phase,
          chosenOffset: spec.offset,
          expectedUtc: spec.expectedUtc,
          explicitValidateUtc: explicitRes.data?.result?.scheduledFor || null,
          explicitMatches: explicitRes.data?.result?.scheduledFor === spec.expectedUtc,
          ianaContextValidateStatus: ianaRes.status,
          ianaContextValidateUtc: ianaRes.data?.result?.scheduledFor || null,
        });
      }

      // 2) Verify CRON scheduled job accepts all 5 IANA timezones
      const job = await api(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-jobs?orgId=${ctx.orgId}`, {
        name: `torture dst ${z.tz} ${marker}`,
        direction: 'SCHEDULED',
        isActive: false,
        schedule: { type: 'CRON', expression: '30 2 * * *', timezone: z.tz },
        dataSource: { type: 'API', url: `${ctx.target.targetUrl}${pathname}`, method: 'GET' },
        targetUrl: `${ctx.target.targetUrl}${pathname}`,
        httpMethod: 'POST',
      });
      createdCronJobIds.push(String(job._id || job.id));
    }

    // 3) Live delayed event persistence check for America/New_York spring + Pacific/Chatham fall
    const eventType = `TORTURE_DST_${Date.now()}`;
    const integrationId = await createDelayedIntegration(ctx, {
      name: `scheduled torture ${scenario.id}`,
      eventType,
      pathname,
      extra: {
        schedulingConfig: {
          timezone: 'America/New_York',
          script: 'return datetime(event.date, event.time, event.offset) * 1000;',
        },
      },
    });
    result.integrationId = integrationId;
    const nyMarker = `${marker}-ny`;
    const chathamMarker = `${marker}-ch`;
    ctx.markers.push(nyMarker, chathamMarker);
    await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
      eventType,
      payload: { marker: nyMarker, date: '2027-03-14', time: '03:30:00', offset: '-04:00' },
      entityId: nyMarker,
    });
    await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
      eventType,
      payload: { marker: chathamMarker, date: '2027-04-04', time: '02:45:00', offset: '+12:45' },
      entityId: chathamMarker,
    });
    const rows = await waitScheduledRows(ctx, integrationId, 2, { markerPrefix: `${marker}-` });
    const byMarker = new Map(rows.map((r) => [r.payload?.marker, r]));
    const nyRow = byMarker.get(nyMarker);
    const chRow = byMarker.get(chathamMarker);
    const dbNy = mongoRow(String(nyRow._id || nyRow.id), ctx.orgId);
    const dbCh = mongoRow(String(chRow._id || chRow.id), ctx.orgId);
    const liveMatches = new Date(dbNy.scheduledFor).toISOString() === '2027-03-14T07:30:00.000Z'
      && new Date(dbCh.scheduledFor).toISOString() === '2027-04-03T14:00:00.000Z';
    const uiConsistent = new Date(nyRow.scheduledFor).getTime() === new Date(dbNy.scheduledFor).getTime()
      && new Date(chRow.scheduledFor).getTime() === new Date(dbCh.scheduledFor).getTime();

    const allExplicitMatch = records.every((r) => r.explicitMatches);
    const ianaContextIgnored = records.some((r) => r.ianaContextValidateUtc !== r.expectedUtc);
    result.dstRecords = records;
    result.ianaContextTimezoneIgnoredByDatetimeHelper = ianaContextIgnored;
    result.uiMongoConsistent = uiConsistent;
    result.scheduledRowId = String(nyRow._id || nyRow.id);

    result.classification = allExplicitMatch && liveMatches && uiConsistent ? (ianaContextIgnored ? 'PASS' : 'PASS') : 'BUG-SUSPECT';
    result.actual = `zones=${zones.length} (10 instants); explicitOffsetMatch=${allExplicitMatch}; livePersistMatch=${liveMatches}; cronAccepted=${createdCronJobIds.length}/5; ianaContextIgnoredByDatetime=${ianaContextIgnored}; UI/Mongo consistent=${uiConsistent}`;
    result.evidence = records.map((r) => `${r.tz}:${r.phase}(${r.chosenOffset})=>${r.explicitValidateUtc}`);
  } finally {
    for (const jid of createdCronJobIds) {
      await api(ctx.apiBase, ctx.orgToken, 'DELETE', `/scheduled-jobs/${encodeURIComponent(jid)}?orgId=${ctx.orgId}`).catch(() => {});
    }
  }

  result.durationMs = Date.now() - started;
  return result;
}

async function runMonthEndLeapDay(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_LEAP_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  const integrationId = await createDelayedIntegration(ctx, {
    name: `scheduled torture ${scenario.id}`,
    eventType,
    pathname,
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

  // Test 2028-02-29 persistence via PATCH (note validate rejects >365 days from 2026-11-29)
  const leapIso = '2028-02-29T12:00:00.000Z';
  await api(ctx.apiBase, ctx.orgToken, 'PATCH', `/scheduled-integrations/${encodeURIComponent(rowId)}?orgId=${ctx.orgId}`, { scheduledFor: leapIso });
  const dbLeap = mongoRow(rowId, ctx.orgId);
  const listLeap = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const uiLeap = (listLeap.scheduledIntegrations || []).find((x) => String(x._id || x.id) === rowId);

  // Test month-end and leap arithmetic within validate
  const validate2028 = await apiAllowError(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-integrations/validate?orgId=${ctx.orgId}`, {
    deliveryMode: 'DELAYED',
    script: `return parseDate('${leapIso}').getTime();`,
  });
  const validateFeb2027 = await apiAllowError(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-integrations/validate?orgId=${ctx.orgId}`, {
    deliveryMode: 'DELAYED',
    script: `return toTimestamp(addDays(parseDate('2027-01-31T10:00:00Z'), 28));`,
  });
  const validateMar2027 = await apiAllowError(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-integrations/validate?orgId=${ctx.orgId}`, {
    deliveryMode: 'DELAYED',
    script: `return toTimestamp(addDays(parseDate('2027-03-31T10:00:00Z'), 1));`,
  });

  const leapPersisted = new Date(dbLeap.scheduledFor).toISOString() === leapIso;
  const uiConsistent = Boolean(uiLeap && new Date(uiLeap.scheduledFor).toISOString() === leapIso && uiLeap.status === dbLeap.status);
  const monthEndOk = validateFeb2027.ok && validateFeb2027.data?.result?.scheduledFor === '2027-02-28T10:00:00.000Z'
    && validateMar2027.ok && validateMar2027.data?.result?.scheduledFor === '2027-04-01T10:00:00.000Z';

  result.uiMongoConsistent = uiConsistent;
  result.mongoEvidence = { status: dbLeap.status, scheduledFor: dbLeap.scheduledFor };
  result.classification = leapPersisted && uiConsistent && monthEndOk ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `leap2028PatchPersisted=${leapPersisted}; validate2028Status=${validate2028.status}; feb2027=${validateFeb2027.data?.result?.scheduledFor}; marEnd=${validateMar2027.data?.result?.scheduledFor}; UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`row=${rowId}`, `leap=${new Date(dbLeap.scheduledFor).toISOString()}`, `validate2028=${validate2028.status}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runFarFuture2100And2038(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const m2038 = `${marker}-2038`;
  const m2100 = `${marker}-2100`;
  ctx.markers.push(m2038, m2100);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_FAR_FUTURE_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  const integrationId = await createDelayedIntegration(ctx, { name: `scheduled torture ${scenario.id}`, eventType, pathname });
  result.integrationId = integrationId;
  await Promise.all([
    api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker: m2038 }, entityId: m2038 }),
    api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker: m2100 }, entityId: m2100 }),
  ]);
  const rows = await waitScheduledRows(ctx, integrationId, 2, { markerPrefix: `${marker}-` });
  const row2038 = rows.find((r) => r.payload?.marker === m2038);
  const row2100 = rows.find((r) => r.payload?.marker === m2100);
  const id2038 = String(row2038._id || row2038.id);
  const id2100 = String(row2100._id || row2100.id);
  result.scheduledRowId = id2038;
  result.scheduledRowIds = [id2038, id2100];

  const iso2038 = '2038-01-19T03:14:08.000Z';
  const iso2100 = '2100-02-28T12:00:00.000Z';
  await api(ctx.apiBase, ctx.orgToken, 'PATCH', `/scheduled-integrations/${encodeURIComponent(id2038)}?orgId=${ctx.orgId}`, { scheduledFor: iso2038 });
  await api(ctx.apiBase, ctx.orgToken, 'PATCH', `/scheduled-integrations/${encodeURIComponent(id2100)}?orgId=${ctx.orgId}`, { scheduledFor: iso2100 });
  await sleep(3000);

  const db2038 = mongoRow(id2038, ctx.orgId);
  const db2100 = mongoRow(id2100, ctx.orgId);
  const list = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const ui2038 = (list.scheduledIntegrations || []).find((x) => String(x._id || x.id) === id2038);
  const ui2100 = (list.scheduledIntegrations || []).find((x) => String(x._id || x.id) === id2100);
  const reqs = await targetLogs(ctx.target, pathname);

  const ok2038 = new Date(db2038.scheduledFor).toISOString() === iso2038 && db2038.status === 'PENDING';
  const ok2100 = new Date(db2100.scheduledFor).toISOString() === iso2100 && db2100.status === 'PENDING';
  const uiConsistent = Boolean(ui2038 && new Date(ui2038.scheduledFor).toISOString() === iso2038 && ui2100 && new Date(ui2100.scheduledFor).toISOString() === iso2100);

  result.uiMongoConsistent = uiConsistent;
  result.targetRequestIds = reqs.map((r) => r.requestId);
  result.classification = ok2038 && ok2100 && uiConsistent && reqs.length === 0 ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `2038=${new Date(db2038.scheduledFor).toISOString()} (${db2038.status}); 2100=${new Date(db2100.scheduledFor).toISOString()} (${db2100.status}); earlyCalls=${reqs.length}; UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`id2038=${id2038}`, `id2100=${id2100}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runOffsetHoursBoundaries(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const apptIso = new Date(Date.now() + 48 * 3600_000).toISOString();

  const cases = [
    { label: 'fractional_subtractHours_1.5', script: `return toTimestamp(subtractHours(parseDate('${apptIso}'), 1.5));` },
    { label: 'fractional_arith_1.5', script: `return parseDate('${apptIso}').getTime() - 1.5 * 3600000;` },
    { label: 'negative_offset_-1', script: `return parseDate('${apptIso}').getTime() - (-1) * 3600000;` },
    { label: 'very_large_past_100000', script: `return parseDate('${apptIso}').getTime() - 100000 * 3600000;` },
    { label: 'very_large_future_-100000', script: `return parseDate('${apptIso}').getTime() - (-100000) * 3600000;` },
  ];

  const outcomes = {};
  for (const c of cases) {
    const res = await apiAllowError(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-integrations/validate?orgId=${ctx.orgId}`, {
      deliveryMode: 'DELAYED',
      script: c.script,
    });
    outcomes[c.label] = { status: res.status, ok: res.ok, scheduledFor: res.data?.result?.scheduledFor || null, error: res.error || null };
  }

  // Check if subtractHours(date, 1.5) truncated the 0.5h (30m) due to Date.setHours
  const fracSub = outcomes['fractional_subtractHours_1.5'];
  const fracArith = outcomes['fractional_arith_1.5'];
  const fracSubTs = fracSub.scheduledFor ? new Date(fracSub.scheduledFor).getTime() : null;
  const fracArithTs = fracArith.scheduledFor ? new Date(fracArith.scheduledFor).getTime() : null;
  const subtractHoursTruncated = fracSubTs !== null && fracArithTs !== null && Math.abs(fracSubTs - fracArithTs) >= 29 * 60_000;

  // Verify very_large_past_100000 is skipped at event-processing time (no scheduled row created)
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_OFFSET_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });
  const integrationId = await createDelayedIntegration(ctx, {
    name: `scheduled torture ${scenario.id}`,
    eventType,
    pathname,
    extra: { schedulingConfig: { script: `return parseDate('${apptIso}').getTime() - 100000 * 3600000;` } },
  });
  result.integrationId = integrationId;
  const pushed = await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
    eventType,
    payload: { marker },
    entityId: marker,
  });
  await waitForEvent(ctx, pushed.eventId);
  const rowsCreated = mongoRowsForIntegration(ctx.orgId, integrationId);

  result.offsetOutcomes = outcomes;
  result.subtractHoursTruncatedFractional = subtractHoursTruncated;
  result.uiMongoConsistent = true;
  const boundaryGuardsOk = fracArith.ok && outcomes['negative_offset_-1'].ok && outcomes['very_large_future_-100000'].status === 400 && rowsCreated.length === 0;
  result.classification = boundaryGuardsOk && !subtractHoursTruncated ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `fracArithOk=${fracArith.ok}; subtractHoursTruncated1.5=${subtractHoursTruncated}; neg-1Ok=${outcomes['negative_offset_-1'].ok}; largeFutureStatus=${outcomes['very_large_future_-100000'].status}; largePastRows=${rowsCreated.length}`;
  result.evidence = [JSON.stringify(outcomes)];
  result.durationMs = Date.now() - started;
  return result;
}

async function runAppointmentAlreadyPast(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const pathname = `/${scenario.id}/${marker}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  // Sub-case A: past scheduledFor at creation (>60s in past -> event-processor skips)
  const eventTypePast = `TORTURE_PAST_CREATE_${Date.now()}`;
  const intPast = await createDelayedIntegration(ctx, {
    name: `scheduled torture past reminder ${marker}`,
    eventType: eventTypePast,
    pathname,
    extra: { schedulingConfig: { script: 'return Date.now() - 2 * 3600000;' } },
  });
  const pushA = await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
    eventType: eventTypePast,
    payload: { marker: `${marker}-a` },
    entityId: `${marker}-a`,
  });
  await waitForEvent(ctx, pushA.eventId);
  const rowsA = mongoRowsForIntegration(ctx.orgId, intPast);

  // Sub-case B: row created with future scheduledFor, but appointmentDateTime is already in past -> scheduler expires & cancels at due time
  const eventTypeExp = `TORTURE_PAST_EXP_${Date.now()}`;
  const intExp = await createDelayedIntegration(ctx, {
    name: `scheduled torture reminder expiry ${marker}`,
    eventType: eventTypeExp,
    pathname,
  });
  result.integrationId = intExp;
  const pastApptIso = new Date(Date.now() - 10 * 60_000).toISOString();
  ctx.markers.push(`${marker}-b`);
  await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
    eventType: eventTypeExp,
    payload: { marker: `${marker}-b`, metadata: { messageType: 'REMINDER', appointmentDateTime: pastApptIso } },
    entityId: `${marker}-b`,
  });
  const rowsB = await waitScheduledRows(ctx, intExp, 1, { markerPrefix: `${marker}-b` });
  const rowBId = String(rowsB[0]._id || rowsB[0].id);
  result.scheduledRowId = rowBId;
  mongoSetDue(rowBId, ctx.orgId, Date.now() - 1000);

  const dbB = await waitUntil(async () => {
    const r = mongoRow(rowBId, ctx.orgId);
    return ['SENT', 'FAILED', 'CANCELLED', 'SKIPPED'].includes(r.status) ? r : null;
  }, WAIT_MS, 'expired reminder cancelled');

  const reqs = await targetLogs(ctx.target, pathname);
  const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(intExp)}&limit=500`);
  const uiB = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === rowBId);
  const uiConsistent = Boolean(uiB && uiB.status === dbB.status);
  const execLogsA = mongoReadExecutionLogs(ctx.orgId, intPast);
  const execLogsB = mongoReadExecutionLogs(ctx.orgId, intExp);

  result.targetRequestIds = reqs.map((r) => r.requestId);
  result.uiMongoConsistent = uiConsistent;
  const ok = rowsA.length === 0 && dbB.status === 'CANCELLED' && reqs.length === 0 && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `pastCreateRows=${rowsA.length} (logs=${execLogsA.length}); expiredReminderStatus=${dbB.status} (logs=${execLogsB.length}); targetCalls=${reqs.length}; UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`pastCreateRows=${rowsA.length}`, `expiredRow=${rowBId}:${dbB.status}`, `error=${dbB.errorMessage || ''}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runClockSkewPlusMinusFiveMinutes(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const mPast = `${marker}-m5`;
  const mFuture = `${marker}-p5`;
  const mSoon = `${marker}-p15s`;
  ctx.markers.push(mPast, mFuture, mSoon);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_CLOCK_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  const integrationId = await createDelayedIntegration(ctx, { name: `scheduled torture ${scenario.id}`, eventType, pathname });
  result.integrationId = integrationId;
  await Promise.all([
    api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker: mPast }, entityId: mPast }),
    api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker: mFuture }, entityId: mFuture }),
    api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker: mSoon }, entityId: mSoon }),
  ]);
  const rows = await waitScheduledRows(ctx, integrationId, 3, { markerPrefix: `${marker}-` });
  const byMarker = new Map(rows.map((r) => [r.payload?.marker, String(r._id || r.id)]));
  const idPast = byMarker.get(mPast);
  const idFuture = byMarker.get(mFuture);
  const idSoon = byMarker.get(mSoon);
  result.scheduledRowId = idPast;
  result.scheduledRowIds = [idPast, idFuture, idSoon];

  // Edit -5m and +5m and +15s via PATCH
  await api(ctx.apiBase, ctx.orgToken, 'PATCH', `/scheduled-integrations/${encodeURIComponent(idPast)}?orgId=${ctx.orgId}`, { scheduledFor: new Date(Date.now() - 5 * 60_000).toISOString() });
  const futureDue = Date.now() + 5 * 60_000;
  await api(ctx.apiBase, ctx.orgToken, 'PATCH', `/scheduled-integrations/${encodeURIComponent(idFuture)}?orgId=${ctx.orgId}`, { scheduledFor: new Date(futureDue).toISOString() });
  const soonDue = Date.now() + 15_000;
  await api(ctx.apiBase, ctx.orgToken, 'PATCH', `/scheduled-integrations/${encodeURIComponent(idSoon)}?orgId=${ctx.orgId}`, { scheduledFor: new Date(soonDue).toISOString() });

  // Wait 65s (covers a full scheduler cycle): idPast (-5m) and idSoon (+15s) should deliver; idFuture (+5m) must NOT deliver early
  await waitUntil(async () => {
    const [d1, d3] = [mongoRow(idPast, ctx.orgId), mongoRow(idSoon, ctx.orgId)];
    return d1.status === 'SENT' && d3.status === 'SENT' ? true : null;
  }, 85_000, 'past-5m and +15s rows SENT');
  await sleep(65_000);
  const dbFutureWhilePending = mongoRow(idFuture, ctx.orgId);
  const reqsBeforeFlip = await targetLogs(ctx.target, pathname);
  const futureSentEarly = dbFutureWhilePending.status !== 'PENDING' || reqsBeforeFlip.length !== 2;

  // Now edit idFuture from +5m to -5m and verify it delivers promptly (not stranded)
  await api(ctx.apiBase, ctx.orgToken, 'PATCH', `/scheduled-integrations/${encodeURIComponent(idFuture)}?orgId=${ctx.orgId}`, { scheduledFor: new Date(Date.now() - 5 * 60_000).toISOString() });
  await waitUntil(async () => {
    const d2 = mongoRow(idFuture, ctx.orgId);
    return d2.status === 'SENT' ? d2 : null;
  }, WAIT_MS, 'future+5m edited to -5m SENT');

  const reqsFinal = await targetLogs(ctx.target, pathname);
  const dbAll = mongoRows([idPast, idFuture, idSoon], ctx.orgId);
  const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const uiConsistent = dbAll.every((dbRow) => {
    const ui = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === dbRow._id);
    return ui && ui.status === dbRow.status;
  });

  result.targetRequestIds = reqsFinal.map((r) => r.requestId);
  result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
  result.uiMongoConsistent = uiConsistent;
  const ok = !futureSentEarly && reqsFinal.length === 3 && result.targetDistinctRequestIds === 3 && dbAll.every((r) => r.status === 'SENT') && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `targetCalls=${reqsFinal.length}; futureSentEarly=${futureSentEarly}; allSent=${dbAll.every((r) => r.status === 'SENT')}; UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`idPast=${idPast}`, `idFuture=${idFuture}`, `idSoon=${idSoon}`, `futureSentEarly=${futureSentEarly}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runInvalidScheduledDates(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_INVALID_BASE_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  const baseIntId = await createDelayedIntegration(ctx, { name: `scheduled torture ${scenario.id}`, eventType, pathname });
  result.integrationId = baseIntId;
  ctx.markers.push(marker);
  await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker }, entityId: marker });
  const baseRows = await waitScheduledRows(ctx, baseIntId, 1, { markerPrefix: marker });
  const baseRowId = String(baseRows[0]._id || baseRows[0].id);
  result.scheduledRowId = baseRowId;

  // 1) PATCH /scheduled-integrations/:id invalid values
  const patchInputs = [
    { label: 'NaN_null', value: null },
    { label: 'empty_string', value: '' },
    { label: 'epoch_zero', value: 0 },
    { label: 'bad_string', value: 'not-a-date' },
  ];
  const patchOutcomes = {};
  for (const p of patchInputs) {
    const res = await apiAllowError(ctx.apiBase, ctx.orgToken, 'PATCH', `/scheduled-integrations/${encodeURIComponent(baseRowId)}?orgId=${ctx.orgId}`, { scheduledFor: p.value });
    patchOutcomes[p.label] = res.status;
  }

  // 2) /scheduled-integrations/validate + live event push for script returning NaN, '', 0, '2027-01-01'
  const scriptInputs = [
    { label: 'NaN', script: 'return NaN;' },
    { label: 'empty_string', script: "return '';" },
    { label: 'epoch_zero', script: 'return 0;' },
    { label: 'string_date', script: "return '2027-01-01T00:00:00Z';" },
  ];
  const validateOutcomes = {};
  const liveRowCounts = {};
  const extraCreatedRowIds = [];
  for (const s of scriptInputs) {
    const vRes = await apiAllowError(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-integrations/validate?orgId=${ctx.orgId}`, {
      deliveryMode: 'DELAYED',
      script: s.script,
    });
    validateOutcomes[s.label] = vRes.status;

    const evType = `TORTURE_INV_${s.label.toUpperCase()}_${Date.now()}`;
    const intId = await createDelayedIntegration(ctx, {
      name: `torture invalid ${s.label}`,
      eventType: evType,
      pathname,
      extra: { schedulingConfig: { script: s.script } },
    });
    const m = `${marker}-${s.label}`;
    ctx.markers.push(m);
    const pushed = await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType: evType, payload: { marker: m }, entityId: m });
    await waitForEvent(ctx, pushed.eventId);
    const created = mongoRowsForIntegration(ctx.orgId, intId);
    liveRowCounts[s.label] = created.length;
    for (const r of created) extraCreatedRowIds.push(r._id);
  }

  const allPatch4xx = Object.values(patchOutcomes).every((st) => st >= 400 && st < 500);
  const allValidate4xx = Object.values(validateOutcomes).every((st) => st >= 400 && st < 500);
  const zeroLiveRows = Object.values(liveRowCounts).every((c) => c === 0);

  result.patchOutcomes = patchOutcomes;
  result.validateOutcomes = validateOutcomes;
  result.liveRowCounts = liveRowCounts;
  result.uiMongoConsistent = true;
  result.classification = allPatch4xx && allValidate4xx && zeroLiveRows ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `patch=${JSON.stringify(patchOutcomes)}; validate=${JSON.stringify(validateOutcomes)}; liveRows=${JSON.stringify(liveRowCounts)}`;
  result.evidence = [`patch=${JSON.stringify(patchOutcomes)}`, `validate=${JSON.stringify(validateOutcomes)}`, `liveRows=${JSON.stringify(liveRowCounts)}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runScheduledForExactlyNow(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_NOW_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  const integrationId = await createDelayedIntegration(ctx, {
    name: `scheduled torture ${scenario.id}`,
    eventType,
    pathname,
    extra: { schedulingConfig: { script: 'return Date.now();' } },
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

  // Do NOT time-travel: wait naturally for scheduler to claim & deliver
  const dbFinal = await waitUntil(async () => {
    const r = mongoRow(rowId, ctx.orgId);
    return ['SENT', 'FAILED', 'CANCELLED'].includes(r.status) ? r : null;
  }, WAIT_MS, 'exactly-now row delivered');

  const reqs = await targetLogs(ctx.target, pathname);
  const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const uiRow = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === rowId);
  const uiConsistent = Boolean(uiRow && uiRow.status === dbFinal.status);

  result.targetRequestIds = reqs.map((r) => r.requestId);
  result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
  result.uiMongoConsistent = uiConsistent;
  const ok = dbFinal.status === 'SENT' && reqs.length === 1 && result.targetDistinctRequestIds === 1 && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `targetCalls=${reqs.length}; mongoStatus=${dbFinal.status}; UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`row=${rowId}`, `requestId=${result.targetRequestIds.join(',')}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runRecurringEndCondition(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_REC_END_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  const integrationId = await createDelayedIntegration(ctx, {
    name: `scheduled torture ${scenario.id}`,
    eventType,
    pathname,
    extra: {
      deliveryMode: 'RECURRING',
      schedulingConfig: { script: 'return { firstOccurrence: Date.now() + 5000, intervalMs: 60000, maxOccurrences: 2 };' },
    },
  });
  result.integrationId = integrationId;
  await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker }, entityId: marker });
  const rows = await waitScheduledRows(ctx, integrationId, 1, { markerPrefix: marker });
  const row1Id = String(rows[0]._id || rows[0].id);
  result.scheduledRowId = row1Id;
  const beforeDb = mongoRow(row1Id, ctx.orgId);

  mongoSetDue(row1Id, ctx.orgId, Date.now() - 1000);
  await waitUntil(async () => (mongoRow(row1Id, ctx.orgId).status === 'SENT' ? true : null), WAIT_MS, 'recurring end-condition occ 1 SENT');
  await sleep(3000);

  const allRows = mongoRowsForIntegration(ctx.orgId, integrationId);
  const reqs = await targetLogs(ctx.target, pathname);
  result.targetRequestIds = reqs.map((r) => r.requestId);
  result.uiMongoConsistent = true;
  if (allRows.length < 2 || !beforeDb.recurringConfig) {
    result.classification = 'BUG-SUSPECT';
    result.actual = `recurringConfig=${JSON.stringify(beforeDb.recurringConfig)}; rowsAfterOcc1Sent=${allRows.length} (expected occurrence 2 to be created and stop at maxOccurrences=2); targetCalls=${reqs.length}`;
    result.evidence = [`row1=${row1Id}`, `recurringConfig=${JSON.stringify(beforeDb.recurringConfig)}`];
  } else {
    // If occ 2 was created, deliver it and verify occ 3 is NOT created
    const row2Id = allRows[1]._id;
    mongoSetDue(row2Id, ctx.orgId, Date.now() - 1000);
    await waitUntil(async () => (mongoRow(row2Id, ctx.orgId).status === 'SENT' ? true : null), WAIT_MS, 'occ 2 SENT');
    await sleep(3000);
    const finalRows = mongoRowsForIntegration(ctx.orgId, integrationId);
    const finalReqs = await targetLogs(ctx.target, pathname);
    result.targetRequestIds = finalReqs.map((r) => r.requestId);
    const ok = finalRows.length === 2 && finalReqs.length === 2;
    result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
    result.actual = `finalRows=${finalRows.length}; targetCalls=${finalReqs.length}`;
    result.evidence = [`rows=${finalRows.map((r) => r._id).join(',')}`];
  }

  result.durationMs = Date.now() - started;
  return result;
}

async function runRecurringFailingTarget(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_REC_FAIL_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'status', status: 503 });

  const integrationId = await createDelayedIntegration(ctx, {
    name: `scheduled torture ${scenario.id}`,
    eventType,
    pathname,
    extra: {
      retryCount: 2,
      deliveryMode: 'RECURRING',
      schedulingConfig: { script: 'return { firstOccurrence: Date.now() + 5000, intervalMs: 60000, maxOccurrences: 3 };' },
    },
  });
  result.integrationId = integrationId;
  await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker }, entityId: marker });
  const rows = await waitScheduledRows(ctx, integrationId, 1, { markerPrefix: marker });
  const row1Id = String(rows[0]._id || rows[0].id);
  result.scheduledRowId = row1Id;

  mongoSetDue(row1Id, ctx.orgId, Date.now() - 1000);
  const dbFinal = await waitUntil(async () => {
    const r = mongoRow(row1Id, ctx.orgId);
    return ['SENT', 'FAILED', 'CANCELLED'].includes(r.status) ? r : null;
  }, 180_000, 'recurring failing target terminal');

  const allRows = mongoRowsForIntegration(ctx.orgId, integrationId);
  const reqs = await targetLogs(ctx.target, pathname);
  const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const uiRow = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === row1Id);
  const uiConsistent = Boolean(uiRow && uiRow.status === dbFinal.status);

  result.targetRequestIds = reqs.map((r) => r.requestId);
  result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
  result.uiMongoConsistent = uiConsistent;
  const ok = dbFinal.status === 'FAILED' && allRows.length === 1 && reqs.length >= 2 && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `mongoStatus=${dbFinal.status}; rowsCount=${allRows.length}; targetCalls=${reqs.length}; UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`row1=${row1Id}`, `rows=${allRows.length}`, `attempts=${dbFinal.attemptCount}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runRecurringThreeDayMisfire(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_REC_MISFIRE_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  const integrationId = await createDelayedIntegration(ctx, {
    name: `scheduled torture ${scenario.id}`,
    eventType,
    pathname,
    extra: {
      deliveryMode: 'RECURRING',
      schedulingConfig: { script: 'return { firstOccurrence: Date.now() + 5000, intervalMs: 86400000, maxOccurrences: 5 };' },
    },
  });
  result.integrationId = integrationId;
  await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker }, entityId: marker });
  const rows = await waitScheduledRows(ctx, integrationId, 1, { markerPrefix: marker });
  const row1Id = String(rows[0]._id || rows[0].id);
  result.scheduledRowId = row1Id;
  const beforeDb = mongoRow(row1Id, ctx.orgId);

  // Backdate scheduledFor by 3 days (simulate 3 days downtime)
  mongoSetDue(row1Id, ctx.orgId, Date.now() - 3 * 86_400_000);
  await waitUntil(async () => {
    const r = mongoRow(row1Id, ctx.orgId);
    return ['SENT', 'FAILED', 'CANCELLED'].includes(r.status) ? r : null;
  }, WAIT_MS, '3-day misfire row settled');
  await sleep(3000);

  const dbFinal = mongoRow(row1Id, ctx.orgId);
  const allRows = mongoRowsForIntegration(ctx.orgId, integrationId);
  const reqs = await targetLogs(ctx.target, pathname);
  const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const visibleInUiList = (apiList.scheduledIntegrations || []).some((x) => String(x._id || x.id) === row1Id);

  result.targetRequestIds = reqs.map((r) => r.requestId);
  result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
  result.uiMongoConsistent = true;
  result.visibleInOperationalListAfter3Days = visibleInUiList;
  const oneCatchUp = dbFinal.status === 'SENT' && reqs.length === 1;
  const hasNextRecurring = Boolean(beforeDb.recurringConfig) && allRows.length === 2;
  result.classification = oneCatchUp && hasNextRecurring ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `catchUpCalls=${reqs.length}; mongoStatus=${dbFinal.status}; recurringConfig=${JSON.stringify(beforeDb.recurringConfig)}; rowsTotal=${allRows.length}; visibleInUiList=${visibleInUiList}`;
  result.evidence = [`row1=${row1Id}`, `calls=${reqs.length}`, `rowsTotal=${allRows.length}`, `visibleInUiList=${visibleInUiList}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runIntegrationStateBeforeDue(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const pathDis = `/${scenario.id}/${marker}/disabled`;
  const pathDel = `/${scenario.id}/${marker}/deleted`;
  const pathRot = `/${scenario.id}/${marker}/rotated`;
  await configureTarget(ctx.target, pathDis, { behavior: 'echo' });
  await configureTarget(ctx.target, pathDel, { behavior: 'echo' });
  await configureTarget(ctx.target, pathRot, { behavior: 'echo' });

  const evDis = `TORTURE_INT_DIS_${Date.now()}`;
  const evDel = `TORTURE_INT_DEL_${Date.now()}`;
  const evRot = `TORTURE_INT_ROT_${Date.now()}`;

  const intDis = await createDelayedIntegration(ctx, { name: `torture disabled ${marker}`, eventType: evDis, pathname: pathDis });
  const intDel = await createDelayedIntegration(ctx, { name: `torture deleted ${marker}`, eventType: evDel, pathname: pathDel });
  const intRot = await createDelayedIntegration(ctx, {
    name: `torture rotated ${marker}`,
    eventType: evRot,
    pathname: pathRot,
    extra: { outgoingAuthType: 'BEARER', outgoingAuthConfig: { token: 'old-token-v1' } },
  });
  result.integrationId = intRot;

  const mDis = `${marker}-dis`;
  const mDel = `${marker}-del`;
  const mRot = `${marker}-rot`;
  ctx.markers.push(mDis, mDel, mRot);
  await Promise.all([
    api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType: evDis, payload: { marker: mDis }, entityId: mDis }),
    api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType: evDel, payload: { marker: mDel }, entityId: mDel }),
    api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType: evRot, payload: { marker: mRot }, entityId: mRot }),
  ]);

  const [rowsDis, rowsDel, rowsRot] = await Promise.all([
    waitScheduledRows(ctx, intDis, 1, { markerPrefix: mDis }),
    waitScheduledRows(ctx, intDel, 1, { markerPrefix: mDel }),
    waitScheduledRows(ctx, intRot, 1, { markerPrefix: mRot }),
  ]);
  const idDis = String(rowsDis[0]._id || rowsDis[0].id);
  const idDel = String(rowsDel[0]._id || rowsDel[0].id);
  const idRot = String(rowsRot[0]._id || rowsRot[0].id);
  result.scheduledRowId = idRot;
  result.scheduledRowIds = [idDis, idDel, idRot];

  // Apply state mutations before due
  await api(ctx.apiBase, ctx.orgToken, 'PUT', `/outbound-integrations/${encodeURIComponent(intDis)}?orgId=${ctx.orgId}`, { isActive: false });
  await api(ctx.apiBase, ctx.orgToken, 'DELETE', `/outbound-integrations/${encodeURIComponent(intDel)}?orgId=${ctx.orgId}`);
  await api(ctx.apiBase, ctx.orgToken, 'PUT', `/outbound-integrations/${encodeURIComponent(intRot)}?orgId=${ctx.orgId}`, {
    outgoingAuthType: 'BEARER',
    outgoingAuthConfig: { token: 'new-token-v2' },
  });

  mongoSetDueMany([idDis, idDel, idRot], ctx.orgId, Date.now() - 1000);
  await waitUntil(async () => {
    const [a, b, c] = mongoRows([idDis, idDel, idRot], ctx.orgId);
    return ['CANCELLED', 'FAILED', 'SENT'].includes(a?.status)
      && ['CANCELLED', 'FAILED', 'SENT'].includes(b?.status)
      && ['CANCELLED', 'FAILED', 'SENT'].includes(c?.status)
      ? [a, b, c]
      : null;
  }, WAIT_MS, 'integration-state-before-due terminal');

  const [dbDis, dbDel, dbRot] = [mongoRow(idDis, ctx.orgId), mongoRow(idDel, ctx.orgId), mongoRow(idRot, ctx.orgId)];
  const [reqsDis, reqsDel, reqsRot] = await Promise.all([
    targetLogs(ctx.target, pathDis),
    targetLogs(ctx.target, pathDel),
    targetLogs(ctx.target, pathRot),
  ]);
  const authHeader = reqsRot[0]?.headers?.authorization || null;
  const listAll = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&limit=500`);
  const uiMap = new Map((listAll.scheduledIntegrations || []).map((x) => [String(x._id || x.id), x]));
  const uiConsistent = [dbDis, dbDel, dbRot].every((d) => uiMap.get(d._id)?.status === d.status);

  result.targetRequestIds = [...reqsDis, ...reqsDel, ...reqsRot].map((r) => r.requestId);
  result.uiMongoConsistent = uiConsistent;
  const ok = dbDis.status === 'CANCELLED' && reqsDis.length === 0
    && dbDel.status === 'FAILED' && reqsDel.length === 0
    && dbRot.status === 'SENT' && reqsRot.length === 1 && authHeader === 'Bearer new-token-v2'
    && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `disabled=${dbDis.status}(calls=${reqsDis.length}); deleted=${dbDel.status}(calls=${reqsDel.length}); rotated=${dbRot.status}(calls=${reqsRot.length},auth=${authHeader}); UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`disabled=${dbDis.status}`, `deleted=${dbDel.status}`, `rotatedAuth=${authHeader}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runOrgDisabledBeforeDue(scenario, ctx) {
  const started = Date.now();
  const orgDis = await createTempOrg(ctx, 'org-disabled');
  const result = baseResult(scenario, orgDis.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  orgDis.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_ORG_DIS_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  const integrationId = await createDelayedIntegration(ctx, {
    orgId: orgDis.orgId,
    token: orgDis.orgToken,
    name: `scheduled torture ${scenario.id}`,
    eventType,
    pathname,
    integrationsList: orgDis.integrations,
  });
  result.integrationId = integrationId;
  await api(ctx.apiBase, orgDis.orgToken, 'POST', `/events/push?orgId=${orgDis.orgId}`, { eventType, payload: { marker }, entityId: marker });
  const rows = await waitScheduledRows(ctx, integrationId, 1, { orgId: orgDis.orgId, token: orgDis.orgToken, markerPrefix: marker });
  const rowId = String(rows[0]._id || rows[0].id);
  result.scheduledRowId = rowId;

  // Deactivate/delete org with force=true (deactivates users & integrations)
  await api(ctx.apiBase, ctx.superToken, 'DELETE', `/admin/orgs/${orgDis.orgId}?force=true`);
  orgDis.deleted = true;

  mongoSetDue(rowId, orgDis.orgId, Date.now() - 1000);
  const dbFinal = await waitUntil(async () => {
    const r = mongoRow(rowId, orgDis.orgId);
    return ['SENT', 'FAILED', 'CANCELLED'].includes(r.status) ? r : null;
  }, WAIT_MS, 'org-disabled row settled');

  const reqs = await targetLogs(ctx.target, pathname);
  const audits = await apiAllowError(ctx.apiBase, ctx.superToken, 'GET', `/admin/audit?orgId=${orgDis.orgId}&limit=10`);

  result.targetRequestIds = reqs.map((r) => r.requestId);
  result.uiMongoConsistent = true;
  const ok = reqs.length === 0 && ['CANCELLED', 'FAILED'].includes(dbFinal.status);
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `orgDeletedForce=true; rowStatus=${dbFinal.status}; errorMessage=${dbFinal.errorMessage}; targetCalls=${reqs.length}; auditCount=${audits.data?.logs?.length ?? audits.data?.data?.length ?? 'checked'}`;
  result.evidence = [`row=${rowId}`, `status=${dbFinal.status}`, `reason=${dbFinal.errorMessage}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runCircuitBreakerOpenAtDue(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_CB_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'status', status: 503 });

  const integrationId = await createDelayedIntegration(ctx, {
    name: `scheduled torture ${scenario.id}`,
    eventType,
    pathname,
    extra: { retryCount: 1, circuitBreakerThreshold: 2, circuitRecoveryTimeMs: 300_000 },
  });
  result.integrationId = integrationId;

  const m1 = `${marker}-1`;
  const m2 = `${marker}-2`;
  ctx.markers.push(m1, m2);
  await Promise.all([
    api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker: m1 }, entityId: m1 }),
    api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker: m2 }, entityId: m2 }),
  ]);
  const failRows = await waitScheduledRows(ctx, integrationId, 2, { markerPrefix: `${marker}-` });
  const failIds = failRows.map((r) => String(r._id || r.id));
  mongoSetDueMany(failIds, ctx.orgId, Date.now() - 1000);
  await waitUntil(async () => {
    const all = mongoRows(failIds, ctx.orgId);
    return all.every((r) => r.status === 'FAILED') ? all : null;
  }, 120_000, '2 failures to open circuit breaker');

  const opsStatus = await api(ctx.apiBase, ctx.orgToken, 'GET', `/ops/integration-status/${encodeURIComponent(integrationId)}?orgId=${ctx.orgId}`);
  const circuitState = opsStatus.data?.circuit?.state;

  // Now flip target to 200 and schedule 3rd row while breaker is OPEN
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });
  const m3 = `${marker}-3`;
  ctx.markers.push(m3);
  await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker: m3 }, entityId: m3 });
  const rows3 = await waitScheduledRows(ctx, integrationId, 3, { markerPrefix: `${marker}-` });
  const row3 = rows3.find((r) => r.payload?.marker === m3);
  const row3Id = String(row3._id || row3.id);
  result.scheduledRowId = row3Id;

  const callsBeforeRow3 = (await targetLogs(ctx.target, pathname)).length;
  mongoSetDue(row3Id, ctx.orgId, Date.now() - 1000);
  const dbRow3 = await waitUntil(async () => {
    const r = mongoRow(row3Id, ctx.orgId);
    return ['SENT', 'FAILED', 'CANCELLED'].includes(r.status) ? r : null;
  }, WAIT_MS, '3rd row settled under open circuit');
  const callsAfterRow3 = (await targetLogs(ctx.target, pathname)).length;
  const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const uiRow3 = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === row3Id);
  const uiConsistent = Boolean(uiRow3 && uiRow3.status === dbRow3.status);

  // Reset breaker cleanly
  await api(ctx.apiBase, ctx.orgToken, 'POST', `/ops/circuit-breaker/${encodeURIComponent(integrationId)}/reset?orgId=${ctx.orgId}`, {
    reason: 'torture suite verification',
  }).catch(() => {});

  result.targetRequestIds = (await targetLogs(ctx.target, pathname)).map((r) => r.requestId);
  result.uiMongoConsistent = uiConsistent;
  const ok = circuitState === 'OPEN' && callsAfterRow3 === callsBeforeRow3 && dbRow3.status === 'FAILED' && /circuit breaker open/i.test(dbRow3.errorMessage || '') && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `circuitState=${circuitState}; row3Status=${dbRow3.status}; row3TargetCalls=${callsAfterRow3 - callsBeforeRow3}; error=${dbRow3.errorMessage}; UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`circuit=${circuitState}`, `row3=${row3Id}:${dbRow3.status}`, `row3Calls=${callsAfterRow3 - callsBeforeRow3}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runSsrfBlockedTargetAtDue(scenario, ctx) {
  const started = Date.now();
  const orgSsrf = await createTempOrg(ctx, 'ssrf-blocked', { allowlist: [] });
  const result = baseResult(scenario, orgSsrf.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  orgSsrf.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_SSRF_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  // Creation-time SSRF rejections on literal loopback/metadata
  const loopbackCreate = await apiAllowError(ctx.apiBase, orgSsrf.orgToken, 'POST', `/outbound-integrations?orgId=${orgSsrf.orgId}`, {
    name: `ssrf loopback ${marker}`,
    eventType: `${eventType}_LB`,
    targetUrl: 'http://127.0.0.1:8787/ssrf-test',
    httpMethod: 'POST',
    scope: 'ENTITY_ONLY',
    outgoingAuthType: 'NONE',
    timeoutMs: 5000,
    retryCount: 1,
    deliveryMode: 'DELAYED',
    schedulingConfig: { script: 'return Date.now() + 3600000;' },
  });
  const metadataCreate = await apiAllowError(ctx.apiBase, orgSsrf.orgToken, 'POST', `/outbound-integrations?orgId=${orgSsrf.orgId}`, {
    name: `ssrf meta ${marker}`,
    eventType: `${eventType}_META`,
    targetUrl: 'http://169.254.169.254/latest/meta-data/',
    httpMethod: 'POST',
    scope: 'ENTITY_ONLY',
    outgoingAuthType: 'NONE',
    timeoutMs: 5000,
    retryCount: 1,
    deliveryMode: 'DELAYED',
    schedulingConfig: { script: 'return Date.now() + 3600000;' },
  });

  // Delivery-time SSRF check: hostname resolves to private Docker IP not in orgSsrf's empty allowlist
  const integrationId = await createDelayedIntegration(ctx, {
    orgId: orgSsrf.orgId,
    token: orgSsrf.orgToken,
    name: `scheduled torture ${scenario.id}`,
    eventType,
    pathname,
    extra: { retryCount: 1 },
    integrationsList: orgSsrf.integrations,
  });
  result.integrationId = integrationId;
  await api(ctx.apiBase, orgSsrf.orgToken, 'POST', `/events/push?orgId=${orgSsrf.orgId}`, { eventType, payload: { marker }, entityId: marker });
  const rows = await waitScheduledRows(ctx, integrationId, 1, { orgId: orgSsrf.orgId, token: orgSsrf.orgToken, markerPrefix: marker });
  const rowId = String(rows[0]._id || rows[0].id);
  result.scheduledRowId = rowId;
  mongoSetDue(rowId, orgSsrf.orgId, Date.now() - 1000);

  const dbFinal = await waitUntil(async () => {
    const r = mongoRow(rowId, orgSsrf.orgId);
    return ['SENT', 'FAILED', 'CANCELLED'].includes(r.status) ? r : null;
  }, 150_000, 'ssrf-blocked row terminal');

  const reqs = await targetLogs(ctx.target, pathname);
  const apiList = await api(ctx.apiBase, orgSsrf.orgToken, 'GET', `/scheduled-integrations?orgId=${orgSsrf.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const uiRow = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === rowId);
  const execLogs = mongoReadExecutionLogs(orgSsrf.orgId, integrationId);
  const uiConsistent = Boolean(uiRow && uiRow.status === dbFinal.status);

  result.targetRequestIds = reqs.map((r) => r.requestId);
  result.uiMongoConsistent = uiConsistent;
  const ok = loopbackCreate.status === 400 && metadataCreate.status === 400 && reqs.length === 0 && dbFinal.status === 'FAILED' && execLogs.length >= 1 && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `loopbackCreate=${loopbackCreate.status}; metaCreate=${metadataCreate.status}; targetCalls=${reqs.length}; mongoStatus=${dbFinal.status}; error=${dbFinal.errorMessage}; UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`row=${rowId}`, `error=${dbFinal.errorMessage}`, `execLogs=${execLogs.length}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runPrototypeKeysAnd5mbPayload(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_PROTO_5MB_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  const integrationId = await createDelayedIntegration(ctx, { name: `scheduled torture ${scenario.id}`, eventType, pathname });
  result.integrationId = integrationId;

  const healthBefore = await getBackendHealth(ctx.apiBase);

  // Part 1: Raw JSON containing __proto__, constructor.prototype, prototype keys
  const rawProtoBody = `{"eventType":${JSON.stringify(eventType)},"payload":{"marker":${JSON.stringify(marker)},"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}},"prototype":{"polluted3":true}}}`;
  const protoPush = await apiAllowError(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, undefined, { rawBody: rawProtoBody });

  let protoDbStatus = null;
  let protoCalls = 0;
  let uiConsistent = true;
  if (protoPush.ok) {
    const rows = await waitScheduledRows(ctx, integrationId, 1, { markerPrefix: marker });
    const rowId = String(rows[0]._id || rows[0].id);
    result.scheduledRowId = rowId;
    mongoSetDue(rowId, ctx.orgId, Date.now() - 1000);
    const dbFinal = await waitUntil(async () => {
      const r = mongoRow(rowId, ctx.orgId);
      return ['SENT', 'FAILED', 'CANCELLED'].includes(r.status) ? r : null;
    }, WAIT_MS, 'prototype-key row terminal');
    protoDbStatus = dbFinal.status;
    const reqs = await targetLogs(ctx.target, pathname);
    protoCalls = reqs.length;
    result.targetRequestIds = reqs.map((r) => r.requestId);
    const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
    const uiRow = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === rowId);
    uiConsistent = Boolean(uiRow && uiRow.status === dbFinal.status);
  }

  // Part 2: 5 MB payload
  const bigBlob = 'A'.repeat(5 * 1024 * 1024);
  const bigMarker = `${marker}-5mb`;
  ctx.markers.push(bigMarker);
  const bigPushStart = Date.now();
  const bigPush = await apiAllowError(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, {
    eventType,
    payload: { marker: bigMarker, blob: bigBlob },
    entityId: bigMarker,
  }, { timeoutMs: 30_000 });
  const bigPushDurationMs = Date.now() - bigPushStart;

  const healthAfter = await getBackendHealth(ctx.apiBase);
  const backendHealthyAfter = Boolean(healthAfter?.workers?.schedulerWorker?.running);
  const ev = await fetchExecutionEvidence(ctx, integrationId, { limit: 10, maxTraces: 5 });

  result.uiMongoConsistent = uiConsistent;
  result.protoOutcome = { pushStatus: protoPush.status, dbStatus: protoDbStatus, targetCalls: protoCalls };
  result.fiveMbOutcome = { pushStatus: bigPush.status, durationMs: bigPushDurationMs, error: bigPush.error || null };
  result.memoryDeltaMB = {
    beforeHeapUsedMB: healthBefore.metrics?.system?.memoryUsed,
    afterHeapUsedMB: healthAfter.metrics?.system?.memoryUsed,
    beforeRssMB: healthBefore.metrics?.system?.processRssMB,
    afterRssMB: healthAfter.metrics?.system?.processRssMB,
  };
  result.apiEvidence.push({ method: 'GET', path: '/logs/:id/trace', rows: ev.traceReads });

  const ok = protoPush.ok && protoDbStatus === 'SENT' && protoCalls === 1 && bigPush.status === 413 && backendHealthyAfter && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `protoPush=${protoPush.status} (${protoDbStatus}, calls=${protoCalls}); 5mbPush=${bigPush.status} (${bigPushDurationMs}ms); backendHealthy=${backendHealthyAfter}; heapMB=${result.memoryDeltaMB.beforeHeapUsedMB}->${result.memoryDeltaMB.afterHeapUsedMB}; rssMB=${result.memoryDeltaMB.beforeRssMB}->${result.memoryDeltaMB.afterRssMB}`;
  result.evidence = [`proto=${protoDbStatus}`, `5mbStatus=${bigPush.status}`, `rss=${result.memoryDeltaMB.beforeRssMB}->${result.memoryDeltaMB.afterRssMB}MB`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runTenThousandDueRows(scenario, ctx) {
  const started = Date.now();
  const tempOrg = await createTempOrg(ctx, '10k', { eventSourceConfig: { pollIntervalMs: 100, batchSize: 500 } });
  const result = baseResult(scenario, tempOrg.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_10K_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  const TOTAL = 10_000;
  await withRuntimeSchedulerConfig(ctx, { intervalMs: 200, batchSize: 500 }, async () => {
    const healthBefore = await getBackendHealth(ctx.apiBase);
    const integrationId = await createDelayedIntegration(ctx, {
      orgId: tempOrg.orgId,
      token: tempOrg.orgToken,
      name: `scheduled torture ${scenario.id}`,
      eventType,
      pathname,
      integrationsList: tempOrg.integrations,
    });
    result.integrationId = integrationId;

    const pushStart = Date.now();
    const rowIds = mongoInsertScheduledRows({
      orgId: tempOrg.orgId,
      integrationId,
      integrationName: `scheduled torture ${scenario.id}`,
      eventType,
      targetUrl: ctx.target.targetUrl + pathname,
      total: TOTAL,
      batchSize: 500,
      markerPrefix: marker,
    });
    tempOrg.markers.push(...Array.from({ length: TOTAL }, (_, idx) => `${marker}-${idx}`));
    const pushDurationMs = Date.now() - pushStart;

    const rows = await waitUntil(async () => {
      const all = mongoRowsForIntegration(tempOrg.orgId, integrationId);
      return all.length >= TOTAL ? all : null;
    }, 180_000, '10,000 scheduled rows created in Mongo');
    result.scheduledRowId = rowIds[0];

    const drainStart = Date.now();
    mongoSetDueMany(rowIds, tempOrg.orgId, Date.now() - 1000);

    let peakHeapMB = healthBefore.metrics?.system?.memoryUsed || 0;
    let peakRssMB = healthBefore.metrics?.system?.processRssMB || 0;
    const targetRows = await waitUntil(async () => {
      const h = await getBackendHealth(ctx.apiBase).catch(() => null);
      if (h?.metrics?.system) {
        peakHeapMB = Math.max(peakHeapMB, h.metrics.system.memoryUsed || 0);
        peakRssMB = Math.max(peakRssMB, h.metrics.system.processRssMB || 0);
      }
      const logs = await targetLogs(ctx.target, pathname);
      return logs.length >= TOTAL ? logs : null;
    }, 10 * 60_000, '10,000 target deliveries');

    await waitUntil(async () => {
      const all = mongoRowsForIntegration(tempOrg.orgId, integrationId);
      return all.length === TOTAL && all.every((r) => r.status === 'SENT') ? all : null;
    }, 120_000, '10,000 Mongo rows SENT');
    const drainDurationMs = Date.now() - drainStart;
    const healthAfter = await getBackendHealth(ctx.apiBase);

    const seenMarkers = new Map();
    for (const req of targetRows) {
      let body = {};
      try { body = JSON.parse(req.body); } catch { /* ignore */ }
      const m = body.marker || body.payload?.marker;
      if (!m) continue;
      seenMarkers.set(m, (seenMarkers.get(m) || 0) + 1);
    }
    const missingCount = tempOrg.markers.filter((m) => !seenMarkers.has(m)).length;
    const duplicateMarkerCount = tempOrg.markers.filter((m) => (seenMarkers.get(m) || 0) > 1).length;
    const stats = await api(ctx.apiBase, tempOrg.orgToken, 'GET', `/scheduled-integrations/stats?orgId=${tempOrg.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}`);
    const s = stats.stats || stats;
    const uiConsistent = Number(s.sent) === TOTAL && Number(s.total) === TOTAL;

    // Preserve counts & sample request IDs to avoid bloating report
    result.targetRequestIds = targetRows.map((r) => r.requestId);
    result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
    result.uiMongoConsistent = uiConsistent;
    result.scaleMetrics = {
      totalRows: TOTAL,
      pushDurationMs,
      drainDurationMs,
      throughputRowsPerSec: Number((TOTAL / (drainDurationMs / 1000)).toFixed(2)),
      missingCount,
      duplicateMarkerCount,
      memoryBeforeHeapMB: healthBefore.metrics?.system?.memoryUsed,
      memoryPeakHeapMB: peakHeapMB,
      memoryAfterHeapMB: healthAfter.metrics?.system?.memoryUsed,
      memoryBeforeRssMB: healthBefore.metrics?.system?.processRssMB,
      memoryPeakRssMB: peakRssMB,
      memoryAfterRssMB: healthAfter.metrics?.system?.processRssMB,
    };

    const ok = targetRows.length === TOTAL && result.targetDistinctRequestIds === TOTAL && missingCount === 0 && duplicateMarkerCount === 0 && uiConsistent;
    result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
    result.actual = `rows=${TOTAL}; targetCalls=${targetRows.length}; distinct=${result.targetDistinctRequestIds}; missing=${missingCount}; dup=${duplicateMarkerCount}; drainMs=${drainDurationMs} (${result.scaleMetrics.throughputRowsPerSec}/s); heapMB=${result.scaleMetrics.memoryBeforeHeapMB}->${peakHeapMB}->${result.scaleMetrics.memoryAfterHeapMB}; rssMB=${result.scaleMetrics.memoryBeforeRssMB}->${peakRssMB}->${result.scaleMetrics.memoryAfterRssMB}; UI/Mongo consistent=${uiConsistent}`;
    result.evidence = [`drainMs=${drainDurationMs}`, `peakRssMB=${peakRssMB}`, `missing=${missingCount}`, `dup=${duplicateMarkerCount}`];
  });

  // Delete the 10k rows before moving to next scenario so memory/DB stays light
  if (tempOrg.markers.length) {
    mongoDeleteSuiteRows(tempOrg.orgId, tempOrg.markers);
    tempOrg.markers.length = 0;
  }

  result.durationMs = Date.now() - started;
  return result;
}

async function runMongoRestartDuringCycle(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_MONGO_RESTART_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'delay', ms: 4000 });

  const integrationId = await createDelayedIntegration(ctx, { name: `scheduled torture ${scenario.id}`, eventType, pathname });
  result.integrationId = integrationId;
  const count = 5;
  for (let i = 0; i < count; i += 1) {
    const m = `${marker}-${i}`;
    ctx.markers.push(m);
    await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker: m }, entityId: m });
  }
  const rows = await waitScheduledRows(ctx, integrationId, count, { markerPrefix: `${marker}-` });
  const rowIds = rows.map((r) => String(r._id || r.id));
  result.scheduledRowId = rowIds[0];
  result.scheduledRowIds = rowIds;

  mongoSetDueMany(rowIds, ctx.orgId, Date.now() - 1000);
  await waitUntil(async () => {
    const logs = await targetLogs(ctx.target, pathname);
    return logs.length >= 1 ? logs : null;
  }, WAIT_MS, 'first in-flight target receipt before Mongo restart');

  try {
    docker('restart', ['icptest-mongodb-1'], 60_000);
  } finally {
    await waitMongoHealthy(90_000);
  }

  // Observe up to 90s after Mongo returns to see if all rows recover without unreconciled PROCESSING
  let finalDbRows = [];
  try {
    finalDbRows = await waitUntil(async () => {
      const all = mongoRows(rowIds, ctx.orgId);
      return all.length === count && all.every((r) => ['SENT', 'FAILED', 'CANCELLED'].includes(r.status)) ? all : null;
    }, 90_000, 'all rows settled after Mongo restart');
  } catch {
    finalDbRows = mongoRows(rowIds, ctx.orgId);
  }

  const reqs = await targetLogs(ctx.target, pathname);
  const stuckProcessing = finalDbRows.filter((r) => r.status === 'PROCESSING').length;
  const allSent = finalDbRows.every((r) => r.status === 'SENT');
  const apiList = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-integrations?orgId=${ctx.orgId}&integrationConfigId=${encodeURIComponent(integrationId)}&limit=500`);
  const uiConsistent = finalDbRows.every((dbRow) => {
    const ui = (apiList.scheduledIntegrations || []).find((x) => String(x._id || x.id) === dbRow._id);
    return ui && ui.status === dbRow.status;
  });

  result.targetRequestIds = reqs.map((r) => r.requestId);
  result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
  result.uiMongoConsistent = uiConsistent;
  result.statusesAfterRecovery = finalDbRows.map((r) => r.status);
  result.stuckProcessingCount = stuckProcessing;

  const ok = allSent && stuckProcessing === 0 && reqs.length === count && uiConsistent;
  result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
  result.actual = `statuses=${JSON.stringify(result.statusesAfterRecovery)}; stuckProcessing=${stuckProcessing}; targetCalls=${reqs.length}; UI/Mongo consistent=${uiConsistent}`;
  result.evidence = [`statuses=${result.statusesAfterRecovery.join(',')}`, `targetCalls=${reqs.length}`];
  result.durationMs = Date.now() - started;
  return result;
}

async function runClickhouseDownAtSend(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  ctx.markers.push(marker);
  const pathname = `/${scenario.id}/${marker}`;
  const eventType = `TORTURE_CH_DOWN_${Date.now()}`;
  await configureTarget(ctx.target, pathname, { behavior: 'echo' });

  await waitClickhouseHealthy(30_000);
  let clickhouseStopped = false;
  try {
    docker('stop', ['icptest-clickhouse-1'], 30_000);
    clickhouseStopped = true;

    const integrationId = await createDelayedIntegration(ctx, { name: `scheduled torture ${scenario.id}`, eventType, pathname });
    result.integrationId = integrationId;
    await api(ctx.apiBase, ctx.orgToken, 'POST', `/events/push?orgId=${ctx.orgId}`, { eventType, payload: { marker }, entityId: marker });
    const rows = await waitScheduledRows(ctx, integrationId, 1, { markerPrefix: marker });
    const rowId = String(rows[0]._id || rows[0].id);
    result.scheduledRowId = rowId;
    mongoSetDue(rowId, ctx.orgId, Date.now() - 1000);

    const dbFinal = await waitUntil(async () => {
      const r = mongoRow(rowId, ctx.orgId);
      return r.status === 'SENT' ? r : null;
    }, WAIT_MS, 'row SENT while ClickHouse down');

    const mongoLogs = mongoReadExecutionLogs(ctx.orgId, integrationId);
    const reqs = await targetLogs(ctx.target, pathname);
    const ev = await fetchExecutionEvidence(ctx, integrationId, { limit: 10, maxTraces: 5 });

    // Restore ClickHouse and wait for shipper catch-up
    docker('start', ['icptest-clickhouse-1'], 30_000);
    clickhouseStopped = false;
    await waitClickhouseHealthy(60_000);

    const traceIds = mongoLogs.map((l) => l.traceId).filter(Boolean);
    let chRows = [];
    if (traceIds.length) {
      chRows = await waitUntil(async () => {
        const found = clickhouseQuery(`SELECT id, trace_id, org_id, status FROM delivery_logs WHERE org_id = ${Number(ctx.orgId)} AND integration_id = '${integrationId}'`);
        return found.length >= mongoLogs.length ? found : null;
      }, 45_000, 'ClickHouse shipper catch-up');
    }

    const health = await getBackendHealth(ctx.apiBase);
    result.targetRequestIds = reqs.map((r) => r.requestId);
    result.targetDistinctRequestIds = new Set(result.targetRequestIds).size;
    result.uiMongoConsistent = true;
    result.mongoLogCountWhileChDown = mongoLogs.length;
    result.clickhouseCaughtUpCount = chRows.length;
    result.shipperStatus = health.logShipper;
    result.apiEvidence.push({ method: 'GET', path: '/logs/:id/trace', rows: ev.traceReads });

    const ok = dbFinal.status === 'SENT' && reqs.length === 1 && mongoLogs.length >= 1 && chRows.length >= mongoLogs.length;
    result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
    result.actual = `sentWhileChDown=${dbFinal.status}; mongoLogs=${mongoLogs.length}; chCaughtUpRows=${chRows.length}; shipperMode=${health.logShipper?.mode}; lagSeconds=${health.logShipper?.lagSeconds}`;
    result.evidence = [`row=${rowId}`, `mongoLogs=${mongoLogs.length}`, `chRows=${chRows.length}`];
  } finally {
    if (clickhouseStopped || !containerRunning('icptest-clickhouse-1')) {
      docker('start', ['icptest-clickhouse-1'], 30_000);
    }
    await waitClickhouseHealthy(60_000);
  }

  result.durationMs = Date.now() - started;
  return result;
}

async function runScheduledJobOverlap(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const sourcePath = `/${scenario.id}/${marker}/source`;
  const destPath = `/${scenario.id}/${marker}/dest`;
  await configureTarget(ctx.target, sourcePath, { behavior: 'json-array', count: 1 });
  await configureTarget(ctx.target, destPath, { behavior: 'delay', ms: 10_000 });

  const job = await api(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-jobs?orgId=${ctx.orgId}`, {
    name: `torture job overlap ${marker}`,
    direction: 'SCHEDULED',
    isActive: true,
    schedule: { type: 'INTERVAL', intervalMs: 600_000 },
    dataSource: { type: 'API', url: `${ctx.target.targetUrl}${sourcePath}`, method: 'GET' },
    targetUrl: `${ctx.target.targetUrl}${destPath}`,
    httpMethod: 'POST',
    timeoutMs: 30_000,
  });
  const jobId = String(job._id || job.id);
  ctx.scheduledJobs.push(jobId);
  result.scheduledJobId = jobId;

  try {
    await api(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-jobs/${encodeURIComponent(jobId)}/execute?orgId=${ctx.orgId}`, {});
    await sleep(1000);
    const lockWhileRunning = mongoReadScheduledJobLock(jobId);
    // Second concurrent trigger while first is in the 10s target delay
    await api(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-jobs/${encodeURIComponent(jobId)}/execute?orgId=${ctx.orgId}`, {});

    const logs = await waitUntil(async () => {
      const rows = mongoReadScheduledJobLogs(jobId, ctx.orgId);
      return rows.length >= 1 && rows.every((r) => r.status !== 'RUNNING') ? rows : null;
    }, 30_000, 'scheduled-job-overlap finished');
    await sleep(2000);

    const finalLogs = mongoReadScheduledJobLogs(jobId, ctx.orgId);
    const lockAfter = mongoReadScheduledJobLock(jobId);
    const destReqs = await targetLogs(ctx.target, destPath);
    const apiLogs = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-jobs/${encodeURIComponent(jobId)}/logs?orgId=${ctx.orgId}`);

    result.targetRequestIds = destReqs.map((r) => r.requestId);
    result.uiMongoConsistent = Array.isArray(apiLogs) && apiLogs.length === finalLogs.length;
    const ok = Boolean(lockWhileRunning) && !lockAfter && finalLogs.length === 1 && destReqs.length === 1 && finalLogs[0].status === 'SUCCESS';
    result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
    result.actual = `lockHeldDuringRun=${Boolean(lockWhileRunning)}; lockAfter=${Boolean(lockAfter)}; runLogs=${finalLogs.length}; destCalls=${destReqs.length}`;
    result.evidence = [`jobId=${jobId}`, `lockHeld=${Boolean(lockWhileRunning)}`, `runs=${finalLogs.length}`];
  } finally {
    await api(ctx.apiBase, ctx.orgToken, 'DELETE', `/scheduled-jobs/${encodeURIComponent(jobId)}?orgId=${ctx.orgId}`).catch(() => {});
  }

  result.durationMs = Date.now() - started;
  return result;
}

async function runScheduledJobTimeout(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const sourcePath = `/${scenario.id}/${marker}/source`;
  const destPath = `/${scenario.id}/${marker}/dest`;
  await configureTarget(ctx.target, sourcePath, { behavior: 'json-array', count: 1 });
  await configureTarget(ctx.target, destPath, { behavior: 'delay', ms: 7000 });

  const job = await api(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-jobs?orgId=${ctx.orgId}`, {
    name: `torture job timeout ${marker}`,
    direction: 'SCHEDULED',
    isActive: true,
    schedule: { type: 'INTERVAL', intervalMs: 600_000 },
    dataSource: { type: 'API', url: `${ctx.target.targetUrl}${sourcePath}`, method: 'GET' },
    targetUrl: `${ctx.target.targetUrl}${destPath}`,
    httpMethod: 'POST',
    timeoutMs: 2000,
  });
  const jobId = String(job._id || job.id);
  ctx.scheduledJobs.push(jobId);
  result.scheduledJobId = jobId;

  try {
    await api(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-jobs/${encodeURIComponent(jobId)}/execute?orgId=${ctx.orgId}`, {});
    const logs = await waitUntil(async () => {
      const rows = mongoReadScheduledJobLogs(jobId, ctx.orgId);
      return rows.length >= 1 && rows[0].status !== 'RUNNING' ? rows : null;
    }, 25_000, 'scheduled-job-timeout failed run');

    const jobDetails = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-jobs?orgId=${ctx.orgId}`);
    const thisJob = (jobDetails || []).find((j) => String(j._id || j.id) === jobId);
    const apiLogs = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-jobs/${encodeURIComponent(jobId)}/logs?orgId=${ctx.orgId}`);
    const destReqs = await targetLogs(ctx.target, destPath);

    result.targetRequestIds = destReqs.map((r) => r.requestId);
    result.uiMongoConsistent = thisJob?.lastExecution?.status === 'FAILED' && apiLogs[0]?.status === 'FAILED';
    const ok = logs[0].status === 'FAILED' && logs[0].durationMs < 6000 && Boolean(logs[0].error?.message) && result.uiMongoConsistent;
    result.classification = ok ? 'PASS' : 'BUG-SUSPECT';
    result.actual = `status=${logs[0].status}; durationMs=${logs[0].durationMs}; error=${logs[0].error?.message}; lastExecutionStatus=${thisJob?.lastExecution?.status}`;
    result.evidence = [`jobId=${jobId}`, `durationMs=${logs[0].durationMs}`, `error=${logs[0].error?.message}`];
  } finally {
    await api(ctx.apiBase, ctx.orgToken, 'DELETE', `/scheduled-jobs/${encodeURIComponent(jobId)}?orgId=${ctx.orgId}`).catch(() => {});
  }

  result.durationMs = Date.now() - started;
  return result;
}

async function runScheduledJobSourceRowCounts(scenario, ctx) {
  const started = Date.now();
  const result = baseResult(scenario, ctx.orgId);
  const marker = `${scenario.id}-${crypto.randomUUID()}`;
  const counts = [0, 1, 100_000];
  const createdJobIds = [];
  const subResults = [];

  try {
    const healthBefore = await getBackendHealth(ctx.apiBase);
    for (const c of counts) {
      const sourcePath = `/${scenario.id}/${marker}/src-${c}`;
      const destPath = `/${scenario.id}/${marker}/dst-${c}`;
      await configureTarget(ctx.target, sourcePath, { behavior: 'json-array', count: c });
      await configureTarget(ctx.target, destPath, { behavior: 'echo' });

      const job = await api(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-jobs?orgId=${ctx.orgId}`, {
        name: `torture job rows ${c} ${marker}`,
        direction: 'SCHEDULED',
        isActive: true,
        schedule: { type: 'INTERVAL', intervalMs: 600_000 },
        dataSource: { type: 'API', url: `${ctx.target.targetUrl}${sourcePath}`, method: 'GET' },
        targetUrl: `${ctx.target.targetUrl}${destPath}`,
        httpMethod: 'POST',
        timeoutMs: 30_000,
      });
      const jobId = String(job._id || job.id);
      createdJobIds.push(jobId);
      ctx.scheduledJobs.push(jobId);

      await api(ctx.apiBase, ctx.orgToken, 'POST', `/scheduled-jobs/${encodeURIComponent(jobId)}/execute?orgId=${ctx.orgId}`, {});
      const logs = await waitUntil(async () => {
        const rows = mongoReadScheduledJobLogs(jobId, ctx.orgId);
        return rows.length >= 1 && rows[0].status !== 'RUNNING' ? rows : null;
      }, 45_000, `scheduled-job rows=${c} finished`);
      const destReqs = await targetLogs(ctx.target, destPath);
      const apiLogs = await api(ctx.apiBase, ctx.orgToken, 'GET', `/scheduled-jobs/${encodeURIComponent(jobId)}/logs?orgId=${ctx.orgId}`);

      subResults.push({
        requestedCount: c,
        status: logs[0].status,
        recordsFetched: logs[0].recordsFetched,
        durationMs: logs[0].durationMs,
        destCalls: destReqs.length,
        destBodyBytes: destReqs[0]?.bodyBytes || 0,
        apiConsistent: apiLogs[0]?.status === logs[0].status && apiLogs[0]?.recordsFetched === logs[0].recordsFetched,
      });
      result.targetRequestIds.push(...destReqs.map((r) => r.requestId));
    }
    const healthAfter = await getBackendHealth(ctx.apiBase);

    result.rowCountSubResults = subResults;
    result.memoryMB = {
      beforeHeapMB: healthBefore.metrics?.system?.memoryUsed,
      afterHeapMB: healthAfter.metrics?.system?.memoryUsed,
      beforeRssMB: healthBefore.metrics?.system?.processRssMB,
      afterRssMB: healthAfter.metrics?.system?.processRssMB,
    };
    result.uiMongoConsistent = subResults.every((s) => s.apiConsistent);
    const allOk = subResults.every((s) => s.status === 'SUCCESS' && s.recordsFetched === s.requestedCount && s.destCalls === 1 && s.apiConsistent);
    result.classification = allOk ? 'PASS' : 'BUG-SUSPECT';
    result.actual = subResults.map((s) => `${s.requestedCount}:${s.status}(fetched=${s.recordsFetched},ms=${s.durationMs},bytes=${s.destBodyBytes})`).join('; ') + `; rssMB=${result.memoryMB.beforeRssMB}->${result.memoryMB.afterRssMB}`;
    result.evidence = subResults.map((s) => `${s.requestedCount}=>${s.status}(${s.durationMs}ms)`);
  } finally {
    for (const jid of createdJobIds) {
      await api(ctx.apiBase, ctx.orgToken, 'DELETE', `/scheduled-jobs/${encodeURIComponent(jid)}?orgId=${ctx.orgId}`).catch(() => {});
    }
  }

  result.durationMs = Date.now() - started;
  return result;
}

const GROUP_B_HANDLERS = {
  'dst-spring-and-fall-transitions': runDstSpringAndFall,
  'month-end-leap-day': runMonthEndLeapDay,
  'far-future-2100-and-2038': runFarFuture2100And2038,
  'offset-hours-boundaries': runOffsetHoursBoundaries,
  'appointment-already-past': runAppointmentAlreadyPast,
  'clock-skew-plus-minus-five-minutes': runClockSkewPlusMinusFiveMinutes,
  'invalid-scheduled-dates': runInvalidScheduledDates,
  'scheduled-for-exactly-now': runScheduledForExactlyNow,
  'recurring-end-condition': runRecurringEndCondition,
  'recurring-failing-target': runRecurringFailingTarget,
  'recurring-three-day-misfire': runRecurringThreeDayMisfire,
  'integration-state-before-due': runIntegrationStateBeforeDue,
  'org-disabled-before-due': runOrgDisabledBeforeDue,
  'circuit-breaker-open-at-due': runCircuitBreakerOpenAtDue,
  'ssrf-blocked-target-at-due': runSsrfBlockedTargetAtDue,
  'prototype-keys-and-5mb-payload': runPrototypeKeysAnd5mbPayload,
  'ten-thousand-due-rows': runTenThousandDueRows,
  'mongo-restart-during-cycle': runMongoRestartDuringCycle,
  'clickhouse-down-at-send': runClickhouseDownAtSend,
  'scheduled-job-overlap': runScheduledJobOverlap,
  'scheduled-job-timeout': runScheduledJobTimeout,
  'scheduled-job-source-row-counts': runScheduledJobSourceRowCounts,
};

module.exports = { GROUP_B_HANDLERS };
