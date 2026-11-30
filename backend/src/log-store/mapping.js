'use strict';

const MAX_COLUMN_BYTES = 2 * 1024 * 1024; // one stored body is cut at 2 MB, so a batch cannot grow without limit
const { redactSecrets } = require('../utils/secret-redaction');

function date(value, fallback) {
  const parsed = value ? new Date(value) : null;
  return parsed && Number.isFinite(parsed.getTime()) ? parsed.toISOString() : fallback;
}

/** JSON text for a column. A value that cannot be serialised, or is too large, becomes a marker, never an error. */
function json(value) {
  let text;
  try {
    text = JSON.stringify(value === undefined ? null : value, (_key, item) => (typeof item === 'bigint' ? String(item) : item));
  } catch (_error) {
    return JSON.stringify({ _unserializable: true });
  }
  if (text === undefined) return 'null';
  if (text.length > MAX_COLUMN_BYTES) return JSON.stringify({ _truncated: true, bytes: text.length });
  return text;
}

/** An unsigned integer for a ClickHouse UInt column; anything out of range or not a number is null/0, never a rejected insert. */
function unsigned(value, max, fallback) {
  const number = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(number) || number < 0) return fallback;
  return Math.min(Math.floor(number), max);
}

/**
 * The version of a row: the document's own time of last change, in milliseconds.
 * Deterministic, so a change that reaches ClickHouse through the change stream, a poll,
 * a catch-up or a backfill gets the same version, and a restart or a second shipper
 * cannot make an older state beat a newer one. Equal versions mean the same state
 * (the later insert wins), which is why every writer sets updatedAt.
 */
function eventVersion(_event, doc, ...fields) {
  const candidates = fields.length ? fields : ['updatedAt', 'createdAt', 'startedAt', 'attemptedAt'];
  for (const field of candidates) {
    const parsed = doc && doc[field] ? new Date(doc[field]).getTime() : NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function logDocumentToRow(doc, event) {
  doc = redactSecrets(doc);
  const epoch = new Date(0).toISOString();
  // A document with no usable time at all is stamped now, never 1970 (which ClickHouse would age out at once).
  const fallbackTime = new Date().toISOString();
  const responseStatus = doc.responseStatus !== undefined && doc.responseStatus !== null
    ? Number(doc.responseStatus)
    : (doc.response && doc.response.statusCode !== undefined ? Number(doc.response.statusCode) : null);
  return {
    org_id: unsigned(doc.orgId, Number.MAX_SAFE_INTEGER, 0),
    id: String(doc.id || doc._id || ''),
    trace_id: String(doc.traceId || ''),
    integration_id: String(doc.integrationConfigId || ''),
    integration_name: String(doc.integrationName || doc.webhookName || ''),
    event_type: String(doc.eventType || doc.type || ''),
    message_id: String(doc.messageId || ''),
    client_ip: String(doc.clientIp || ''),
    searchable_text: String(doc.searchableText || ''),
    direction: String(doc.direction || 'OUTBOUND'),
    trigger_type: String(doc.triggerType || ''),
    status: String(doc.status || ''),
    response_status: unsigned(responseStatus, 65535, null),
    duration_ms: unsigned(doc.durationMs !== undefined && doc.durationMs !== null ? doc.durationMs : doc.responseTimeMs, 4294967295, null),
    response_time_ms: unsigned(doc.responseTimeMs !== undefined && doc.responseTimeMs !== null ? doc.responseTimeMs : doc.durationMs, 4294967295, null),
    attempt_count: unsigned(doc.attemptCount, 65535, 1) || 1,
    should_retry: Boolean(doc.shouldRetry),
    error_code: String((doc.error && doc.error.code) || doc.errorCode || ''),
    error_category: String(doc.errorCategory || (doc.error && doc.error.category) || ''),
    error_message: String(doc.errorMessage || (doc.error && doc.error.message) || ''),
    target_url: String(doc.targetUrl || ''),
    http_method: String(doc.httpMethod || ''),
    started_at: date(doc.startedAt || doc.createdAt || doc.updatedAt, fallbackTime),
    created_at: date(doc.createdAt || doc.startedAt || doc.updatedAt, fallbackTime),
    updated_at: date(doc.updatedAt || doc.createdAt || doc.startedAt, fallbackTime),
    version: eventVersion(event, doc),
    request: json(doc.request),
    response: json(doc.response),
    original_payload: json(doc.originalPayload),
    request_payload: json(doc.requestPayload),
    steps: json(doc.steps || []),
    stage_projection: json(doc.stageProjection || []),
    stage_summary: json(doc.stageSummary || {}),
    follow_up: json(doc.followUp),
    scheduling: json(doc.scheduling || null),
    scheduled_for: date(doc.scheduledFor, epoch),
    scheduled_at: date(doc.scheduledAt, epoch),
    schedule_cancelled_at: date(doc.scheduleCancelledAt, epoch),
    schedule_moved_at: date(doc.scheduleMovedAt, epoch),
    schedule_reason: String(doc.scheduleReason || ''),
    redaction: json(doc.redaction || null),
    correlation_id: String(doc.correlationId || ''),
    trace_parent: String(doc.traceParent || doc.traceparent || ''),
    org_unit: json(doc.orgUnit !== undefined && doc.orgUnit !== null ? doc.orgUnit : (doc.orgUnitRid !== undefined ? doc.orgUnitRid : null)),
    event_id: String(doc.eventId || ''),
    retry_attempts: json(doc.retryAttempts || []),
    metadata: json(doc.metadata || {}),
  };
}

function attemptDocumentToRow(doc, event) {
  doc = redactSecrets(doc);
  return {
    org_id: unsigned(doc.orgId, Number.MAX_SAFE_INTEGER, 0),
    log_id: String(doc.deliveryLogId || doc.logId || ''),
    attempt_number: unsigned(doc.attemptNumber, 65535, 0),
    id: String(doc._id || doc.id || `${doc.deliveryLogId || doc.logId || ''}:${doc.attemptNumber || 0}`),
    attempted_at: date(doc.attemptedAt || doc.createdAt, new Date(0).toISOString()),
    version: eventVersion(event, doc, 'attemptedAt', 'updatedAt', 'createdAt'),
    document: json(doc),
  };
}

module.exports = { logDocumentToRow, attemptDocumentToRow };
