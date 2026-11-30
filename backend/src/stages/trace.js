'use strict';

/**
 * The delivery trace: one stable shape for the UI.
 *
 * The engine already records everything a delivery did — every step run
 * (`stageProjection`, written by src/stages/attempt.js and src/data/logs.js),
 * every HTTP call inside a step (src/stages/recorder.js), every log line, and
 * the delivery-level retries (`delivery_attempts`). Nothing surfaced it in one
 * place, so the log screen showed a request and a response and hid the rest.
 *
 * This module turns a delivery log into the shape the timeline renders:
 *
 *   { delivery, scheduling?, attempts: [ { attempt, status, steps: [step] } ] }
 *
 * A step carries the call(s) it made, its script logs, its result and whether it
 * was retried, so "show me the curl, the response and each retry" is a render,
 * not a new query.
 *
 * Pure: takes the mapped log document and returns the trace. No database, no
 * clock, no mutation of the input.
 */

const MAX_STEPS_PER_ATTEMPT = 200;
const MAX_CALLS_PER_STEP = 20;
const MAX_LOGS_PER_STEP = 100;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asArray = (value) => (Array.isArray(value) ? value : []);
const numberOrNull = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const dateOrNull = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** The word the timeline shows for one step: a real status, or the outcome mapped to one. */
function stepStatus(record) {
  const status = String(record.status || '').toUpperCase();
  if (status) return status;
  const outcome = String(record.outcome || '').toLowerCase();
  if (outcome === 'skipped') return 'SKIPPED';
  if (outcome === 'error' || outcome === 'timeout') return 'FAILED';
  if (outcome === 'ok') return 'OK';
  return 'UNKNOWN';
}

/** One HTTP call, camel-cased for the UI, with its cut markers kept. */
function mapCall(call, index) {
  if (!isObject(call)) return null;
  return {
    id: call.id === undefined ? index + 1 : call.id,
    at: dateOrNull(call.at),
    method: call.method || null,
    url: call.url || null,
    finalUrl: call.finalUrl || null,
    requestHeaders: isObject(call.requestHeaders) ? call.requestHeaders : null,
    requestBody: call.requestBody === undefined ? null : call.requestBody,
    requestBodyCut: call.requestBodyCut || null,
    statusCode: numberOrNull(call.statusCode),
    responseHeaders: isObject(call.responseHeaders) ? call.responseHeaders : null,
    responseBody: call.responseBody === undefined ? null : call.responseBody,
    responseBodyCut: call.responseBodyCut || null,
    durationMs: numberOrNull(call.durationMs),
    error: isObject(call.error) ? call.error : call.error ? { message: String(call.error) } : null,
    redirects: asArray(call.redirects).length ? asArray(call.redirects) : null,
    bodiesOmitted: call.bodiesOmitted || null,
  };
}

/** One log line from a script or the runtime. */
function mapLogLine(line) {
  if (!isObject(line)) return null;
  return {
    level: line.level || 'info',
    at: dateOrNull(line.at),
    message: String(line.message === undefined ? '' : line.message).slice(0, 2000),
  };
}

/** The step a project record describes, reduced to what the timeline needs. */
function mapStep(record, fallbackAttempt) {
  const stage = isObject(record.stage) ? record.stage : {};
  const calls = asArray(record.calls).slice(0, MAX_CALLS_PER_STEP).map(mapCall).filter(Boolean);
  const logs = asArray(record.logs).slice(0, MAX_LOGS_PER_STEP).map(mapLogLine).filter(Boolean);
  const executionAttempt = numberOrNull(record.executionAttempt) || 1;
  const kept = isObject(record.kept) && Object.keys(record.kept).length ? record.kept : null;
  const result = isObject(record.result)
    ? {
        status: record.result.status === undefined ? null : record.result.status,
        done: record.result.done === true,
        data: isObject(record.result.data) ? record.result.data : null,
      }
    : null;

  return {
    runId: record.runId || null,
    stepId: stage.id || record.stageId || record.runId || 'step',
    name: stage.name || record.name || 'Step',
    hook: stage.hook || record.hook || null,
    runner: stage.runner || record.runner || null,
    effect: record.effect || null,
    seq: numberOrNull(record.seq),
    attempt: numberOrNull(record.deliveryAttempt) || fallbackAttempt || 1,
    executionAttempt,
    isRetry: executionAttempt > 1,
    status: stepStatus(record),
    outcome: record.outcome || null,
    startedAt: dateOrNull(record.at),
    durationMs: numberOrNull(record.durationMs),
    reason: record.reason || null,
    errorCode: record.errorCode || null,
    error: record.error ? String(record.error).slice(0, 2000) : null,
    result,
    kept,
    logs,
    logsOmitted: numberOrNull(record.logsOmitted) || 0,
    calls,
    callsOmitted: numberOrNull(record.callsOmitted) || 0,
  };
}

/**
 * The send itself is a step in the timeline even when the integration has no
 * scripted stages: the request and response the log already holds are the one
 * call that happened.
 */
function sendStepFromLog(log, attempt) {
  const request = isObject(log.request) ? log.request : {};
  const response = isObject(log.response) ? log.response : {};
  const url = request.url || log.targetUrl || null;
  const method = request.method || log.httpMethod || null;
  const hasCall = Boolean(url);
  const status = String(log.status || '').toUpperCase() || 'UNKNOWN';

  return {
    runId: null,
    stepId: 'send',
    name: 'Send request',
    hook: 'send',
    runner: 'http',
    effect: null,
    seq: 0,
    attempt,
    executionAttempt: 1,
    isRetry: false,
    status,
    outcome: status === 'SUCCESS' ? 'ok' : status === 'SKIPPED' ? 'skipped' : 'error',
    startedAt: dateOrNull(log.createdAt),
    durationMs: numberOrNull(log.responseTimeMs),
    reason: null,
    errorCode: log.error?.code || null,
    error: log.errorMessage ? String(log.errorMessage).slice(0, 2000) : null,
    result: null,
    kept: null,
    logs: [],
    logsOmitted: 0,
    calls: hasCall
      ? [
          {
            id: 1,
            at: dateOrNull(log.createdAt),
            method,
            url,
            finalUrl: null,
            requestHeaders: isObject(request.headers) ? request.headers : null,
            requestBody: request.body === undefined ? null : request.body,
            requestBodyCut: null,
            statusCode: numberOrNull(response.statusCode) ?? numberOrNull(log.responseStatus),
            responseHeaders: isObject(response.headers) ? response.headers : null,
            responseBody: response.body === undefined ? null : response.body,
            responseBodyCut: null,
            durationMs: numberOrNull(log.responseTimeMs),
            error: null,
            redirects: null,
            bodiesOmitted: null,
          },
        ]
      : [],
    callsOmitted: 0,
  };
}

/** The delivery-level retry record, used for the attempt's status and response. */
function retryAttemptByNumber(retryAttempts) {
  const byNumber = new Map();
  for (const attempt of asArray(retryAttempts)) {
    const number = numberOrNull(attempt && attempt.attemptNumber);
    if (number === null) continue;
    byNumber.set(number, attempt);
  }
  return byNumber;
}

function buildAttempt(number, steps, retryAttempt, log, isLast) {
  const ordered = steps.slice().sort((a, b) => {
    const seqA = a.seq === null ? Number.MAX_SAFE_INTEGER : a.seq;
    const seqB = b.seq === null ? Number.MAX_SAFE_INTEGER : b.seq;
    if (seqA !== seqB) return seqA - seqB;
    return (a.startedAt || '').localeCompare(b.startedAt || '');
  });
  const starts = ordered.map((step) => step.startedAt).filter(Boolean).sort();
  const first = starts[0] || null;
  const lastStep = ordered[ordered.length - 1];
  const end = lastStep && lastStep.startedAt && lastStep.durationMs !== null
    ? new Date(new Date(lastStep.startedAt).getTime() + lastStep.durationMs).toISOString()
    : null;
  const durationMs =
    first && end ? Math.max(0, new Date(end).getTime() - new Date(first).getTime()) : null;

  // The recorded attempt knows its own outcome; otherwise the last step does.
  // The log's status only speaks for the final attempt.
  const recordedStatus = retryAttempt && retryAttempt.status
    ? String(retryAttempt.status).toUpperCase()
    : null;
  const stepStatus = lastStep ? lastStep.status : null;
  const status =
    recordedStatus || stepStatus || (isLast ? String(log.status || 'UNKNOWN').toUpperCase() : 'UNKNOWN');

  return {
    attempt: number,
    status,
    startedAt: first,
    durationMs: retryAttempt && Number.isFinite(Number(retryAttempt.responseTimeMs))
      ? Number(retryAttempt.responseTimeMs)
      : durationMs,
    responseStatus: numberOrNull(retryAttempt && retryAttempt.responseStatus) ?? null,
    errorMessage: (retryAttempt && retryAttempt.errorMessage) || null,
    steps: ordered,
  };
}

function buildScheduling(log) {
  const scheduling = isObject(log.scheduling) ? log.scheduling : null;
  const scheduledFor = dateOrNull(scheduling?.scheduledFor ?? log.scheduledFor ?? log.scheduledAt);
  const cancelledAt = dateOrNull(scheduling?.cancelledAt ?? log.scheduleCancelledAt);
  const movedAt = dateOrNull(scheduling?.movedAt ?? log.scheduleMovedAt);
  const triggerType = String(log.triggerType || '').toUpperCase();
  if (!scheduledFor && !cancelledAt && !movedAt && triggerType !== 'SCHEDULED' && triggerType !== 'DELAYED') {
    return null;
  }
  return {
    scheduledFor,
    scheduledAt: dateOrNull(scheduling?.scheduledAt ?? log.createdAt),
    cancelledAt,
    movedAt,
    reason: (scheduling && scheduling.reason) || log.scheduleReason || null,
    triggerType: triggerType || null,
  };
}

/**
 * @param {object} log The mapped delivery log (src/data/logs.js getLogById).
 * @returns {object} The delivery trace.
 */
function buildDeliveryTrace(log) {
  const source = isObject(log) ? log : {};
  const seenProjectionIds = new Set();
  const projection = [...asArray(source.stageProjection), ...asArray(source.steps)]
    .filter((record) => {
      const identity = record?.runId ? `run:${record.runId}` : record?._id ? `id:${record._id}` : null;
      if (!identity) return true;
      if (seenProjectionIds.has(identity)) return false;
      seenProjectionIds.add(identity);
      return true;
    })
    .slice(0, MAX_STEPS_PER_ATTEMPT * 10);
  const retries = retryAttemptByNumber(source.retryAttempts);

  const byAttempt = new Map();
  for (const record of projection) {
    const step = mapStep(record, 1);
    const attempt = step.attempt || 1;
    if (!byAttempt.has(attempt)) byAttempt.set(attempt, []);
    byAttempt.get(attempt).push(step);
  }

  const attemptNumbers = [...byAttempt.keys()].sort((a, b) => a - b);
  const finalAttempt = attemptNumbers.length ? attemptNumbers[attemptNumbers.length - 1] : 1;

  // A delivery with no scripted stages still sent a request: show it as the one
  // step of the attempt, so the timeline is never empty for a real send.
  if (!projection.length) {
    const attempt = finalAttempt;
    byAttempt.set(attempt, [sendStepFromLog(source, attempt)]);
  }

  const numbers = [...byAttempt.keys()].sort((a, b) => a - b);
  const lastNumber = numbers[numbers.length - 1];
  const attempts = numbers.map((number) =>
    buildAttempt(number, byAttempt.get(number), retries.get(number), source, number === lastNumber)
  );

  return {
    delivery: {
      id: source.id || null,
      traceId: source.traceId || null,
      status: String(source.status || 'UNKNOWN').toUpperCase(),
      integrationId:
        source.integrationConfigId === undefined || source.integrationConfigId === null
          ? null
          : String(source.integrationConfigId),
      integrationName: source.integrationName || null,
      eventName: source.eventType || null,
      direction: source.direction || 'OUTBOUND',
      triggerType: source.triggerType || null,
      startedAt: dateOrNull(source.createdAt),
      durationMs: numberOrNull(source.responseTimeMs),
      attemptCount: attempts.length,
      responseStatus: numberOrNull(source.responseStatus),
      errorMessage: source.errorMessage || null,
      errorCategory: source.errorCategory || source.error?.category || null,
    },
    // The projection carries the most recent outcome for each configured stage.
    // Include this compact, body-free summary in the trace so inline stages that
    // do not emit a separate attempt step remain observable to callers.
    stageSummary: isObject(source.stageSummary) ? source.stageSummary : {},
    scheduling: buildScheduling(source),
    attempts,
  };
}

module.exports = { buildDeliveryTrace };
