'use strict';

const { buildDeliveryTrace } = require('../stages/trace');
const { trendWindow, fillTrend } = require('../data/trend');
const { classifyHealth, WINDOW_DAYS } = require('../data/integration-health');
const { redactSecrets } = require('../utils/secret-redaction');
const mapping = require('./mapping');

const HOUR = 36e5;
const DAY = 24 * HOUR;
const JSON_FIELDS = {
  request: 'request', response: 'response', original_payload: 'originalPayload', request_payload: 'requestPayload',
  steps: 'steps', stage_projection: 'stageProjection', stage_summary: 'stageSummary', follow_up: 'followUp',
  scheduling: 'scheduling', redaction: 'redaction', org_unit: 'orgUnit', retry_attempts: 'retryAttempts', metadata: 'metadata',
};

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];
}

function rowToLogDocument(row, attempts) {
  const parse = (value, fallback) => { try { return value ? JSON.parse(value) : fallback; } catch (_e) { return fallback; } };
  const iso = (value) => { const d = value ? new Date(String(value).replace(' ', 'T') + (String(value).indexOf('Z') < 0 ? 'Z' : '')) : null; return d && Number.isFinite(d.getTime()) ? d.toISOString() : null; };
  const optionalIso = (value) => { const parsed = iso(value); return parsed && parsed !== new Date(0).toISOString() ? parsed : null; };
  const log = {
    id: row.id, traceId: row.trace_id, orgId: Number(row.org_id), integrationConfigId: row.integration_id,
    integrationName: row.integration_name, eventType: row.event_type, direction: row.direction,
    triggerType: row.trigger_type || null, status: row.status,
    responseStatus: row.response_status == null ? null : Number(row.response_status),
    durationMs: row.duration_ms == null ? null : Number(row.duration_ms), responseTimeMs: row.response_time_ms == null ? (row.duration_ms == null ? null : Number(row.duration_ms)) : Number(row.response_time_ms),
    attemptCount: Number(row.attempt_count) || 1, shouldRetry: Boolean(row.should_retry), errorCode: row.error_code || '',
    error: { code: row.error_code || null, category: row.error_category || null, message: row.error_message || null },
    errorCategory: row.error_category || null, errorMessage: row.error_message || null, targetUrl: row.target_url || '',
    httpMethod: row.http_method || '', correlationId: row.correlation_id || null, traceParent: row.trace_parent || null,
    eventId: row.event_id || null, messageId: row.message_id || null, clientIp: row.client_ip || null, searchableText: row.searchable_text || '', scheduleReason: row.schedule_reason || null,
    scheduledFor: optionalIso(row.scheduled_for), scheduledAt: optionalIso(row.scheduled_at),
    scheduleCancelledAt: optionalIso(row.schedule_cancelled_at), scheduleMovedAt: optionalIso(row.schedule_moved_at),
    startedAt: iso(row.started_at), createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
  };
  Object.keys(JSON_FIELDS).forEach((column) => { log[JSON_FIELDS[column]] = parse(row[column], column === 'steps' || column === 'stage_projection' || column === 'retry_attempts' ? [] : null); });
  // Attempt rows replace the ones on the log row only when there are real ones (an expired or not-yet-shipped attempt is not a delivery with no retries).
  const realAttempts = Array.isArray(attempts) ? attempts.filter((attempt) => attempt && Object.keys(attempt).length > 0) : [];
  if (realAttempts.length > 0) log.retryAttempts = realAttempts;
  return log;
}

function createMongoStore({ logs, health, db: mongoDb } = {}) {
  return {
    kind: 'mongo',
    async trace(id, orgId) { const found = await (logs || require('../data/logs')).getLogById(orgId, id); return found ? buildDeliveryTrace(redactSecrets(found)) : null; },
    async health(orgId) { return (health || require('../data/integration-health')).integrationHealth(orgId); },
    async summary(orgId, filters) { return (logs || require('../data/logs')).getLogStatsSummary(orgId, filters); },
    async stats(orgId, options = {}) {
      const db = mongoDb || await require('../mongodb').getDbSafe();
      const until = options.until ? new Date(options.until) : new Date();
      const since = options.since ? new Date(options.since) : new Date(until.getTime() - 7 * DAY);
      const docs = await db.collection('execution_logs').find({ orgId: Number(orgId), createdAt: { $gte: since, $lt: until } }, { projection: { status: 1, durationMs: 1, responseTimeMs: 1, integrationConfigId: 1, createdAt: 1 } }).toArray();
      const bucket = options.bucket === 'hour' ? 'hour' : 'day'; const countsByStatus = {}; const perIntegration = {}; const buckets = {}; const byIntegrationBucket = {}; const durations = [];
      docs.forEach((doc) => {
        const status = String(doc.status || ''); countsByStatus[status] = (countsByStatus[status] || 0) + 1;
        const integration = String(doc.integrationConfigId || ''); perIntegration[integration] = (perIntegration[integration] || 0) + 1;
        const at = new Date(doc.createdAt); if (bucket === 'hour') at.setUTCMinutes(0, 0, 0); else at.setUTCHours(0, 0, 0, 0);
        const key = at.toISOString(); buckets[key] = (buckets[key] || 0) + 1; const integrationBucket = `${integration}|${key}`; byIntegrationBucket[integrationBucket] = (byIntegrationBucket[integrationBucket] || 0) + 1;
        const duration = doc.durationMs === undefined ? doc.responseTimeMs : doc.durationMs; if (duration !== undefined && duration !== null && Number.isFinite(Number(duration))) durations.push(Number(duration));
      });
      return { countsByStatus, duration_ms: { p50: percentile(durations, 0.5), p95: percentile(durations, 0.95) }, perIntegration, buckets, byIntegrationBucket };
    },
    async append() { return true; }, async ready() { return true; }, async close() {},
  };
}

function createClickHouseStore({ client, table = 'delivery_logs', attemptsTable = 'delivery_attempts', now = () => new Date() }) {
  if (table.indexOf('.') >= 0 && attemptsTable === 'delivery_attempts') attemptsTable = `${table.slice(0, table.lastIndexOf('.'))}.delivery_attempts`;
  const latest = `SELECT raw.org_id AS org_id, raw.id AS id, argMax(raw.trace_id, raw.version) AS trace_id, argMax(raw.integration_id, raw.version) AS integration_id, argMax(raw.integration_name, raw.version) AS integration_name, argMax(raw.event_type, raw.version) AS event_type, argMax(raw.message_id, raw.version) AS message_id, argMax(raw.client_ip, raw.version) AS client_ip, argMax(raw.searchable_text, raw.version) AS searchable_text, argMax(raw.direction, raw.version) AS direction, argMax(raw.trigger_type, raw.version) AS trigger_type, argMax(raw.status, raw.version) AS status, argMax(raw.response_status, raw.version) AS response_status, argMax(raw.duration_ms, raw.version) AS duration_ms, argMax(raw.response_time_ms, raw.version) AS response_time_ms, argMax(raw.attempt_count, raw.version) AS attempt_count, argMax(raw.should_retry, raw.version) AS should_retry, argMax(raw.error_code, raw.version) AS error_code, argMax(raw.error_message, raw.version) AS error_message, argMax(raw.error_category, raw.version) AS error_category, argMax(raw.target_url, raw.version) AS target_url, argMax(raw.http_method, raw.version) AS http_method, argMax(raw.started_at, raw.version) AS started_at, min(raw.created_at) AS created_at, argMax(raw.updated_at, raw.version) AS updated_at, argMax(raw.request, raw.version) AS request, argMax(raw.response, raw.version) AS response, argMax(raw.original_payload, raw.version) AS original_payload, argMax(raw.request_payload, raw.version) AS request_payload, argMax(raw.steps, raw.version) AS steps, argMax(raw.stage_projection, raw.version) AS stage_projection, argMax(raw.stage_summary, raw.version) AS stage_summary, argMax(raw.follow_up, raw.version) AS follow_up, argMax(raw.scheduling, raw.version) AS scheduling, argMax(raw.scheduled_for, raw.version) AS scheduled_for, argMax(raw.scheduled_at, raw.version) AS scheduled_at, argMax(raw.schedule_cancelled_at, raw.version) AS schedule_cancelled_at, argMax(raw.schedule_moved_at, raw.version) AS schedule_moved_at, argMax(raw.schedule_reason, raw.version) AS schedule_reason, argMax(raw.redaction, raw.version) AS redaction, argMax(raw.correlation_id, raw.version) AS correlation_id, argMax(raw.trace_parent, raw.version) AS trace_parent, argMax(raw.org_unit, raw.version) AS org_unit, argMax(raw.event_id, raw.version) AS event_id, argMax(raw.retry_attempts, raw.version) AS retry_attempts, argMax(raw.metadata, raw.version) AS metadata FROM ${table} AS raw`;
  const dedup = (where) => `(${latest} WHERE ${where.replace(/\b(org_id|id|created_at|started_at|integration_id|integration_name|event_type|message_id|client_ip|searchable_text|direction|trigger_type|status|error_category|error_message|target_url|response)\b(?!:)/g, 'raw.$1')} GROUP BY raw.org_id, raw.id)`;
  const COLUMN_PREFIX = /\b(org_id|id|created_at|started_at|integration_id|integration_name|event_type|message_id|client_ip|searchable_text|direction|trigger_type|status|error_category|error_message|target_url|response)\b(?!:)/g;
  /** The latest version of each delivery, reading only the columns a query needs (never the large bodies unless asked). */
  const dedupOf = (columns, where) => {
    const select = columns.map((column) => (column === 'created_at' ? 'min(raw.created_at) AS created_at' : `argMax(raw.${column}, raw.version) AS ${column}`));
    return `(SELECT raw.org_id AS org_id, raw.id AS id, ${select.join(', ')} FROM ${table} AS raw WHERE ${where.replace(COLUMN_PREFIX, 'raw.$1')} GROUP BY raw.org_id, raw.id)`;
  };
  const orgOf = (orgId) => {
    const org = Number(orgId);
    if (orgId === undefined || orgId === null || orgId === '' || !Number.isFinite(org) || org < 0) throw new Error('A valid organization is required');
    return org;
  };
  /** A ClickHouse DateTime string (UTC, no zone) as an ISO time; the empty "no value" time is null. */
  const chTime = (value) => {
    if (!value) return null;
    const text = String(value);
    const parsed = new Date(text.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? '' : 'Z'));
    if (!Number.isFinite(parsed.getTime()) || parsed.getTime() <= 0) return null;
    return parsed.toISOString();
  };
  return {
    kind: 'clickhouse',
    async trace(id, orgId) {
      const org = orgOf(orgId);
      const since = new Date(now().getTime()); since.setUTCMonth(since.getUTCMonth() - 13);
      const rows = await client.query(`SELECT * FROM ${dedup("org_id = {org:UInt64} AND id = {id:String} AND created_at >= parseDateTime64BestEffort({since:String}, 3, 'UTC')")} LIMIT 1 FORMAT JSONEachRow`, { org, id: String(id), since: since.toISOString() });
      if (!rows.length) return null;
      // One organisation's attempts, the latest version of each, served by the table's key (org_id, log_id).
      const attemptRows = await client.query(`SELECT argMax(document, version) AS document FROM ${attemptsTable} WHERE org_id = {org:UInt64} AND log_id = {id:String} GROUP BY attempt_number, id ORDER BY attempt_number FORMAT JSONEachRow`, { org, id: String(id) });
      const attempts = attemptRows.map((entry) => { try { return JSON.parse(entry.document); } catch (_e) { return {}; } });
      return buildDeliveryTrace(redactSecrets(rowToLogDocument(rows[0], attempts)));
    },
    async health(orgId) {
      const org = orgOf(orgId);
      const since = new Date(now().getTime() - WINDOW_DAYS * DAY).toISOString();
      const recent = new Date(now().getTime() - 24 * HOUR).toISOString();
      const rows = await client.query(`SELECT integration_id AS integrationId, count() AS attempts7d, countIf(status IN ('FAILED','ABANDONED')) AS failures7d, countIf(started_at >= parseDateTime64BestEffort({recent:String}, 3, 'UTC')) AS attempts24h, countIf(started_at >= parseDateTime64BestEffort({recent:String}, 3, 'UTC') AND status IN ('FAILED','ABANDONED')) AS failures24h, max(started_at) AS lastAttemptAt, maxIf(started_at, status = 'SUCCESS') AS lastSuccessAt, argMax(response_status, started_at) AS lastResponseStatus FROM ${dedupOf(['integration_id', 'status', 'started_at', 'response_status'], "org_id = {org:UInt64} AND created_at >= parseDateTime64BestEffort({since:String}, 3, 'UTC')")} WHERE integration_id != '' GROUP BY integration_id FORMAT JSONEachRow`, { org, since, recent });
      return rows.map((row) => ({ integrationId: String(row.integrationId), ...classifyHealth({ attempts7d: Number(row.attempts7d), failures7d: Number(row.failures7d), attempts24h: Number(row.attempts24h), failures24h: Number(row.failures24h), lastAttemptAt: chTime(row.lastAttemptAt), lastSuccessAt: chTime(row.lastSuccessAt), lastResponseStatus: Number(row.lastResponseStatus) || null }, { now: now() }) }));
    },
    async append(doc) { return client.insert(table, [typeof doc.org_id === 'number' ? doc : mapping.logDocumentToRow(doc)]); },
    async stats(orgId, options = {}) {
      const org = orgOf(orgId);
      const retentionStart = new Date(now().getTime()); retentionStart.setUTCMonth(retentionStart.getUTCMonth() - 13);
      const requestedFrom = options.since ? new Date(options.since) : new Date(now().getTime() - 7 * DAY);
      const requestedTo = options.until ? new Date(options.until) : now();
      const from = (requestedFrom > retentionStart ? requestedFrom : retentionStart).toISOString();
      const to = requestedTo.toISOString();
      const bucket = options.bucket === 'hour' ? 'hour' : 'day';
      const window = "org_id = {org:UInt64} AND created_at >= parseDateTime64BestEffort({since:String}, 3, 'UTC') AND created_at < parseDateTime64BestEffort({until:String}, 3, 'UTC')";
      const deduped = dedupOf(['status', 'integration_id', 'duration_ms', 'created_at'], window);
      const rows = await client.query(`SELECT status, toStartOfInterval(created_at, INTERVAL 1 ${bucket}) AS bucket_at, integration_id, count() AS total, quantileExactIf(0.5)(duration_ms, duration_ms IS NOT NULL) AS p50, quantileExactIf(0.95)(duration_ms, duration_ms IS NOT NULL) AS p95 FROM ${deduped} GROUP BY status, bucket_at, integration_id FORMAT JSONEachRow`, { org, since: from, until: to });
      const durations = await client.query(`SELECT quantileExact(0.5)(duration_ms) AS p50, quantileExact(0.95)(duration_ms) AS p95 FROM ${deduped} FORMAT JSONEachRow`, { org, since: from, until: to });
      const countsByStatus = {}; const perIntegration = {}; const buckets = {}; const byIntegrationBucket = {};
      rows.forEach((r) => { const n = Number(r.total) || 0; const integration = String(r.integration_id || ''); const bucketAt = new Date(String(r.bucket_at).replace(' ', 'T') + (String(r.bucket_at).indexOf('Z') < 0 ? 'Z' : '')).toISOString(); countsByStatus[r.status] = (countsByStatus[r.status] || 0) + n; perIntegration[integration] = (perIntegration[integration] || 0) + n; buckets[bucketAt] = (buckets[bucketAt] || 0) + n; const key = `${integration}|${bucketAt}`; byIntegrationBucket[key] = (byIntegrationBucket[key] || 0) + n; });
      return { countsByStatus, duration_ms: { p50: Number(durations[0] && durations[0].p50) || 0, p95: Number(durations[0] && durations[0].p95) || 0 }, perIntegration, buckets, byIntegrationBucket };
    },
    async summary(orgId, filters = {}) {
      const org = orgOf(orgId);
      const clauses = ['org_id = {org:UInt64}']; const params = { org };
      const fields = { integrationConfigId: 'integration_id', eventType: 'event_type', direction: 'direction', triggerType: 'trigger_type', errorCategory: 'error_category' };
      Object.keys(fields).forEach((key) => { if (filters[key]) { const p = `f_${key}`; clauses.push(`${fields[key]} = {${p}:String}`); params[p] = String(filters[key]); } });
      if (typeof filters.clientIp === 'string' && filters.clientIp.trim()) { clauses.push('client_ip = {clientIp:String}'); params.clientIp = filters.clientIp.trim(); }
      // Counts describe real traffic: console test sends only count when asked for by trigger type.
      if (!filters.triggerType) clauses.push("trigger_type != 'TEST'");
      const ids = (values) => {
        const list = Array.from(new Set((values || []).map((value) => String(value)).filter(Boolean)));
        if (!list.length) return '0';
        const names = list.map((value, index) => { const name = `id_${Object.keys(params).length}_${index}`; params[name] = value; return `{${name}:String}`; });
        return `integration_id IN (${names.join(',')})`;
      };
      if (Array.isArray(filters.portalAllowedIntegrationIds) && filters.portalAllowedIntegrationIds.length) clauses.push(ids(filters.portalAllowedIntegrationIds));
      if (Array.isArray(filters.providerIntegrationIds)) {
        if (!filters.providerIntegrationIds.length) clauses.push('0');
        else clauses.push(ids(filters.providerIntegrationIds));
      } else if (filters.provider) {
        const db = await require('../mongodb').getDbSafe();
        const provider = String(filters.provider).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const configs = await db.collection('integration_configs').find({ orgId: org, provider: { $regex: `^${provider}$`, $options: 'i' } }, { projection: { _id: 1 } }).toArray();
        const providerIds = configs.reduce((all, entry) => { if (entry._id) all.push(String(entry._id)); return all; }, []);
        if (!providerIds.length) clauses.push('0');
        else clauses.push(ids(providerIds));
      }
      if (filters.search && String(filters.search).trim()) {
        clauses.push("positionCaseInsensitive(concat(integration_name, ' ', event_type, ' ', searchable_text, ' ', error_message, ' ', target_url, ' ', client_ip, ' ', JSONExtractRaw(response, 'body')), {search:String}) > 0");
        params.search = String(filters.search).trim();
      }
      ['startDate', 'endDate'].forEach((key) => { if (filters[key]) { const value = new Date(filters[key]); if (Number.isFinite(value.getTime())) { const param = key === 'startDate' ? 'start' : 'end'; clauses.push(`created_at ${param === 'start' ? '>=' : '<='} parseDateTime64BestEffort({${param}:String}, 3, 'UTC')`); params[param] = value.toISOString(); } } });
      // The browser's offset (minutes behind UTC) becomes minutes added to the UTC time; ClickHouse is never asked for a zone name.
      const offset = Number.parseInt(String(filters.timezoneOffset || 0), 10) || 0; const localMinutes = Math.max(-720, Math.min(840, -offset));
      const timeStart = filters.startDate ? new Date(filters.startDate) : null; const timeEnd = filters.endDate ? new Date(filters.endDate) : null;
      const boundedTimeWindow = timeStart && timeEnd && Number.isFinite(timeStart.getTime()) && Number.isFinite(timeEnd.getTime()) && Math.ceil((timeEnd.getTime() - timeStart.getTime()) / DAY) <= 120;
      const timeExpression = boundedTimeWindow ? 'created_at' : "if(started_at = toDateTime64(0, 3, 'UTC'), created_at, started_at)";
      const hour = Number.parseInt(String(filters.hour), 10);
      if (filters.hour !== undefined && filters.hour !== '' && Number.isFinite(hour) && hour >= 0 && hour <= 23) { clauses.push(`toHour(addMinutes(${timeExpression}, {localMinutes:Int32})) = {hour:UInt8}`); params.hour = hour; params.localMinutes = localMinutes; }
      const day = Number.parseInt(String(filters.dayOfWeek), 10);
      if (filters.dayOfWeek !== undefined && filters.dayOfWeek !== '' && Number.isFinite(day) && day >= 1 && day <= 7) {
        clauses.push(`modulo(toDayOfWeek(addMinutes(${timeExpression}, {localMinutes:Int32})), 7) + 1 = {day:UInt8}`); params.localMinutes = localMinutes; params.day = day;
      }
      const retentionStart = new Date(now().getTime()); retentionStart.setUTCMonth(retentionStart.getUTCMonth() - 13);
      const requestedStart = params.start ? new Date(params.start) : retentionStart;
      const windowStart = requestedStart > retentionStart ? requestedStart : retentionStart;
      const bounds = ["org_id = {org:UInt64}", "created_at >= parseDateTime64BestEffort({windowStart:String}, 3, 'UTC')", "created_at <= parseDateTime64BestEffort({windowEnd:String}, 3, 'UTC')"];
      params.windowStart = windowStart.toISOString(); params.windowEnd = now().toISOString();
      const outer = clauses.slice();
      if (params.start) { bounds.push("created_at >= parseDateTime64BestEffort({start:String}, 3, 'UTC')"); outer.splice(outer.indexOf("created_at >= parseDateTime64BestEffort({start:String}, 3, 'UTC')"), 1); }
      if (params.end) { bounds.push("created_at <= parseDateTime64BestEffort({end:String}, 3, 'UTC')"); outer.splice(outer.indexOf("created_at <= parseDateTime64BestEffort({end:String}, 3, 'UTC')"), 1); }
      // Only fields that never change (organisation and creation time) are applied before the latest version is chosen;
      // every filter on a field that can change is applied to the chosen version, so an old version can never match.
      const columns = ['status', 'message_id', 'integration_id', 'event_type', 'direction', 'trigger_type', 'error_category', 'client_ip', 'created_at', 'started_at'];
      if (filters.search && String(filters.search).trim()) columns.push('integration_name', 'searchable_text', 'error_message', 'target_url', 'response');
      const chosen = dedupOf(columns, bounds.join(' AND '));
      const changing = outer.filter((clause) => clause !== 'org_id = {org:UInt64}');
      let source = changing.length ? `(SELECT * FROM ${chosen} WHERE ${changing.join(' AND ')})` : chosen;
      if (filters.groupBy === 'message') source = `(SELECT org_id, if(message_id = '', id, message_id) AS message_key, argMax(status, tuple(created_at, id)) AS status, argMax(created_at, tuple(created_at, id)) AS seen_at FROM ${source} GROUP BY org_id, message_key)`;
      const counts = "count() AS total, countIf(status = 'SUCCESS') AS success, countIf(status IN ('FAILED','ABANDONED')) AS failed, countIf(status = 'SKIPPED') AS skipped, countIf(status IN ('PENDING','RETRYING')) AS pending";
      const fieldsCounted = ['total', 'success', 'failed', 'skipped', 'pending'];
      const rows = await client.query(`SELECT ${counts} FROM ${source} FORMAT JSONEachRow`, params);
      const row = rows[0] || {};
      const summary = Object.fromEntries(fieldsCounted.map((field) => [field, Number(row[field]) || 0]));
      // Same rows, cut into equal steps for the trend lines. Only a chosen time range has one.
      if (!params.start && !params.end) return summary;
      const window = trendWindow({ $gte: params.start, $lte: params.end }, 24, now().getTime());
      const at = filters.groupBy === 'message' ? 'seen_at' : 'created_at';
      const steps = await client.query(`SELECT intDiv(toUnixTimestamp64Milli(${at}) - {trendFrom:Int64}, {trendStep:Int64}) AS step_no, ${counts} FROM ${source} GROUP BY step_no FORMAT JSONEachRow`, { ...params, trendFrom: window.from.getTime(), trendStep: window.stepMs });
      const numbered = steps.map((step) => ({ _id: Number(step.step_no), ...Object.fromEntries(fieldsCounted.map((field) => [field, Number(step[field]) || 0])) }));
      return { ...summary, trend: fillTrend(numbered, window, fieldsCounted) };
    },
    async ready() { return client.ping(); }, async close() {},
  };
}

module.exports = { createMongoStore, createClickHouseStore, logDocumentToRow: mapping.logDocumentToRow, rowToLogDocument, percentile, RECENT_HOURS: 24, WINDOW_DAYS };
