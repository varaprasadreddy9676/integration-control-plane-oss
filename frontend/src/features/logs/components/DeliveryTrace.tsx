import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { App } from '@/components/common/LegacyAntdControls';
import { Typography } from '@/components/common/LegacyTypography';
import { Icon as GatewayIcon } from '../../../components/common/Icon';
import type { IconName } from '../../../components/common/Icon';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { StatePanel } from '../../../components/common/StatePanel';
import { Button } from '../../../components/common/LegacyButton';
import { Panel } from '../../../design-system/primitives';
import { getDeliveryTrace } from '../../../services/api';
import type { DeliveryTrace as DeliveryTraceData, TraceAttempt, TraceCall, TraceStep } from '../../../services/api';
import type { StageRun } from '../../../services/stages-api';
import type { DeliveryAttempt, DeliveryLog } from '../../../mocks/types';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { buildCurl } from '../../../utils/curl';
import { formatDateTimeWithSeconds } from '../../../utils/format';
import './delivery-trace.css';

const { Text } = Typography;

const HOOK_LABEL: Record<string, string> = {
  send: 'Send',
  before_send: 'Before send',
  after_response: 'After response',
  after_delivery: 'Later',
  on_failure: 'If it fails',
};

const HOOK_ORDER: Record<string, number> = {
  before_send: 0,
  send: 1,
  after_response: 2,
  after_delivery: 3,
  on_failure: 4,
};

type TraceTone = 'success' | 'error' | 'warning' | 'neutral';

const TONE: Record<string, TraceTone> = {
  OK: 'success',
  SUCCESS: 'success',
  COMPLETED: 'success',
  ACCEPTED: 'success',
  DELIVERED: 'success',
  READ: 'success',
  DONE: 'success',
  ALLOWED: 'success',
  FIRST: 'success',
  WAITED: 'success',
  MATCH: 'success',
  NO_MATCH: 'success',
  EVENT_MATCHED: 'success',
  FAILED: 'error',
  ABANDONED: 'error',
  TIMEOUT: 'error',
  ERROR: 'error',
  SKIPPED: 'neutral',
  PENDING: 'warning',
  RETRYING: 'warning',
  WAITING: 'warning',
  WAITING_FOR_EVENT: 'warning',
  THROTTLED: 'warning',
  EVENT_TIMEOUT: 'warning',
};

const STATUS_WORD: Record<string, string> = {
  OK: 'Completed',
  COMPLETED: 'Completed',
  DONE: 'Completed',
  SUCCESS: 'Delivered',
  DELIVERED: 'Delivered',
  ACCEPTED: 'Accepted',
  READ: 'Read',
  ALLOWED: 'Allowed',
  FIRST: 'Passed',
  WAITED: 'Waited',
  MATCH: 'Matched',
  NO_MATCH: 'No match',
  EVENT_MATCHED: 'Event matched',
  EVENT_TIMEOUT: 'Event timed out',
  FAILED: 'Failed',
  ABANDONED: 'Abandoned',
  TIMEOUT: 'Timed out',
  ERROR: 'Failed',
  SKIPPED: 'Skipped',
  PENDING: 'Pending',
  RETRYING: 'Retrying',
  WAITING: 'Waiting',
  WAITING_FOR_EVENT: 'Waiting',
  THROTTLED: 'Throttled',
};

const toneOf = (status?: string | null, outcome?: string | null): TraceTone => {
  const key = String(status || '').toUpperCase();
  if (key === 'SKIPPED' && String(outcome || '').toLowerCase() === 'ok') return 'success';
  if (key && TONE[key]) return TONE[key];
  const out = String(outcome || '').toLowerCase();
  if (out === 'ok') return 'success';
  if (out === 'error' || out === 'timeout') return 'error';
  if (out === 'skipped') return 'neutral';
  return 'neutral';
};

const statusLabelOf = (status?: string | null, outcome?: string | null): string => {
  const key = String(status || '').toUpperCase();
  const out = String(outcome || '').toLowerCase();
  if (key === 'SKIPPED' && out === 'ok') return 'Completed';
  if (key && STATUS_WORD[key]) return STATUS_WORD[key];
  if (key && key !== 'UNKNOWN') {
    const words = key.replace(/_/g, ' ').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  if (out === 'ok') return 'Completed';
  if (out === 'skipped') return 'Skipped';
  if (out === 'timeout') return 'Timed out';
  if (out === 'error') return 'Failed';
  return 'Unknown';
};

const statusIconName = (tone: TraceTone): IconName => {
  switch (tone) {
    case 'success':
      return 'CheckCircleOutlined';
    case 'error':
      return 'CloseCircleOutlined';
    case 'warning':
      return 'ClockCircleOutlined';
    default:
      return 'MinusCircleOutlined';
  }
};

const hookLabel = (hook?: string | null) => (hook ? HOOK_LABEL[hook] || hook : null);

const durationText = (ms?: number | null) => (ms === null || ms === undefined ? null : `${ms} ms`);

const callLabel = (call: TraceCall) => {
  const status = call.statusCode ? `${call.statusCode}` : call.error ? 'failed' : 'no answer';
  return `${call.method || 'GET'} ${call.url || ''} · ${status}`;
};

const PREFS_KEY = 'icp.trace.openPrefs';

const readPref = (key: string): boolean | undefined => {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return typeof parsed[key] === 'boolean' ? parsed[key] : undefined;
  } catch {
    return undefined;
  }
};

const writePref = (key: string, value: boolean) => {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ ...parsed, [key]: value }));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
};

/** Why a call kept no body: the recorder says, so nobody assumes it was empty. */
const cutNote = (cut?: string | null) =>
  cut === 'limit' ? 'Body truncated at the recording limit.' : cut === 'network' ? 'Body truncated by the response size limit.' : null;

const truncationNote = (body: unknown) => {
  if (!body || typeof body !== 'object') return null;
  const marker = body as { truncated?: unknown; originalBytes?: unknown };
  if (marker.truncated !== true || typeof marker.originalBytes !== 'number') return null;
  const originalMb = (marker.originalBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
  return `Truncated, original ${originalMb} MB.`;
};

const responseNote = (call: TraceCall) => {
  const body = call.responseBody;
  const bodyText = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  const headers = Object.fromEntries(Object.entries(call.responseHeaders || {}).map(([key, value]) => [key.toLowerCase(), String(value)]));
  const contentType = headers['content-type'] || '';
  const contentEncoding = headers['content-encoding'] || '';
  if ((/application\/json/i.test(contentType) || /^\s*[\[{]/.test(bodyText)) && typeof body === 'string') {
    try { JSON.parse(body); } catch { return 'Response body is not valid JSON; showing the raw response.'; }
  }
  if ((contentType && !/^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded))/i.test(contentType)) || /gzip|br|deflate/i.test(contentEncoding) || bodyText.includes('\uFFFD') || bodyText.includes('\u0000')) {
    return 'Binary or compressed response; showing a bounded text preview.';
  }
  if (bodyText.includes('[BASE64_REDACTED') || bodyText.includes('[TRUNCATED')) return 'Response preview is truncated or redacted.';
  let parsed: unknown = body;
  if (typeof body === 'string') {
    try { parsed = JSON.parse(body); } catch { parsed = body; }
  }
  const depthOf = (value: unknown, depth = 0): number => {
    if (!value || typeof value !== 'object') return depth;
    return Math.max(depth, ...Object.values(value).map((child) => depthOf(child, depth + 1)));
  };
  if (bodyText.length > 2000 || bodyText.split('\n').length > 80 || depthOf(parsed) > 20) return 'Response is shown in a scrollable preview.';
  return null;
};

const CopyCurl = ({ call }: { call: TraceCall }) => {
  const { message } = App.useApp();
  const curl = buildCurl({
    method: call.method,
    url: call.url,
    headers: call.requestHeaders,
    body: call.requestBody,
  });
  if (!curl) return null;
  return (
    <div className="dt-call__curl">
      <div className="dt-call__curl-head">
        <span className="dt-mono">cURL</span>
        <Button
          size="small"
          type="text"
          onClick={async () => {
            const copied = await copyTextToClipboard(curl);
            if (copied) message.success('cURL copied');
            else message.error('Could not copy');
          }}
        >
          Copy
        </Button>
      </div>
          <pre className="dt-code" tabIndex={0}>{curl}</pre>
    </div>
  );
};

const CallBlock = ({ call, isFirstAttempt }: { call: TraceCall; isFirstAttempt: boolean }) => {
  const prefKey = `call:${isFirstAttempt ? 'first' : 'retry'}`;
  const defaultOpen = isFirstAttempt || Boolean(call.error) || (call.statusCode || 0) >= 400;
  const [open, setOpen] = useState(() => readPref(prefKey) ?? defaultOpen);
  const toggle = () => {
    setOpen((value) => {
      const next = !value;
      writePref(prefKey, next);
      return next;
    });
  };
  const response = call.responseBody;
  const callTone: TraceTone =
    call.error || (call.statusCode !== null && call.statusCode !== undefined && call.statusCode >= 400)
      ? 'error'
      : call.statusCode !== null && call.statusCode !== undefined && call.statusCode < 400
        ? 'success'
        : 'neutral';

  return (
    <section className="dt-call" data-failed={callTone === 'error'}>
      <button type="button" className="dt-call__head" onClick={toggle} aria-expanded={open}>
        <Text className={`dt-dot dt-dot--${callTone}`} aria-hidden="true" />
        <Text className="dt-call__label dt-mono">{callLabel(call)}</Text>
        {durationText(call.durationMs) && <Text className="dt-muted">{durationText(call.durationMs)}</Text>}
        <span className="dt-caret" aria-hidden="true">{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div className="dt-call__body">
          <CopyCurl call={call} />
          {call.requestBody !== null && call.requestBody !== undefined && (
            <div>
              <div className="dt-label">Request body</div>
              <pre className="dt-code" tabIndex={0}>{typeof call.requestBody === 'string' ? call.requestBody : JSON.stringify(call.requestBody, null, 2)}</pre>
              {(truncationNote(call.requestBody) || cutNote(call.requestBodyCut)) && <p className="dt-note">{truncationNote(call.requestBody) || cutNote(call.requestBodyCut)}</p>}
            </div>
          )}
          {response !== null && response !== undefined && (
            <div>
              <div className="dt-label">Response {call.statusCode ? `· ${call.statusCode}` : ''}</div>
              <pre className="dt-code" tabIndex={0}>{typeof response === 'string' ? response : JSON.stringify(response, null, 2)}</pre>
              {(truncationNote(response) || cutNote(call.responseBodyCut) || responseNote(call)) && <p className="dt-note">{truncationNote(response) || cutNote(call.responseBodyCut) || responseNote(call)}</p>}
            </div>
          )}
          {call.bodiesOmitted && (
            <p className="dt-note">Bodies were not kept: recording level “{call.bodiesOmitted}”.</p>
          )}
          {JSON.stringify({ request: call.requestBody, response: call.responseBody }).includes('[REDACTED]') && (
            <p className="dt-note">Values marked [REDACTED] were hidden by the redaction policy.</p>
          )}
          {call.error && (
            <p className="dt-error">
              {call.error.code ? `${call.error.code}: ` : ''}
              {call.error.message || 'The call failed'}
            </p>
          )}
          {call.redirects && (
            <p className="dt-note">{call.redirects.length} redirect(s) followed.</p>
          )}
        </div>
      )}
    </section>
  );
};

const StepRow = ({ step, isFirstAttempt }: { step: TraceStep; isFirstAttempt: boolean }) => {
  const prefKey = `step:${step.stepId}:${isFirstAttempt ? 'first' : 'retry'}`;
  // Failed steps and first-attempt HTTP call steps open by default so evidence is immediately visible.
  const defaultOpen = Boolean(step.error) || (isFirstAttempt && step.calls.length > 0);
  const [open, setOpen] = useState(() => readPref(prefKey) ?? defaultOpen);
  const toggle = () => {
    setOpen((value) => {
      const next = !value;
      writePref(prefKey, next);
      return next;
    });
  };
  const tone = toneOf(step.status, step.outcome);
  const label = statusLabelOf(step.status, step.outcome);

  return (
    <div className="dt-step">
      <button type="button" className="dt-step__head" aria-expanded={open} onClick={toggle}>
        <Text className={`dt-status-icon dt-status-icon--${tone}`} aria-hidden="true">
          <GatewayIcon name={statusIconName(tone)} size="xsm" />
        </Text>
        <span className="dt-step__name">{step.name}</span>
        {step.hook && <Text className="dt-muted">{hookLabel(step.hook)}</Text>}
        {step.isRetry && <Text className="dt-badge">retry {step.executionAttempt}</Text>}
        {durationText(step.durationMs) && <Text className="dt-muted">{durationText(step.durationMs)}</Text>}
        <Text className="dt-step__status">
          <StatusBadge label={label} variant={tone} size="small" showIcon={false} />
        </Text>
        <span className="dt-caret" aria-hidden="true">{open ? '\u2212' : '+'}</span>
      </button>
      {open && (
        <div className="dt-step__body">
          {step.error && (
            <p className="dt-error">
              {step.errorCode ? `${step.errorCode}: ` : ''}
              {step.error}
            </p>
          )}
          {step.reason && <p className="dt-note">{step.reason}</p>}
          {step.calls.map((call) => (
            <CallBlock key={`${call.id}-${call.at || ''}`} call={call} isFirstAttempt={isFirstAttempt} />
          ))}
          {step.callsOmitted > 0 && (
            <p className="dt-note">{step.callsOmitted} further call(s) were not kept.</p>
          )}
          {!step.calls.length && !step.error && step.result && (
            <p className="dt-note">
              Returned {step.result.status || label}
              {step.result.data && Object.keys(step.result.data).length ? ` with ${Object.keys(step.result.data).join(', ')}` : ''}.
            </p>
          )}
          {step.logs.length > 0 && (
            <div>
              <div className="dt-label">Script logs</div>
              <ul className="dt-logs">
                {step.logs.map((line, index) => (
                  <li key={`${line.at || ''}-${index}`} data-level={line.level}>
                    <Text className="dt-mono dt-muted">{line.at ? formatDateTimeWithSeconds(line.at) : ''}</Text>{' '}
                    {line.message}
                  </li>
                ))}
              </ul>
              {step.logsOmitted > 0 && <p className="dt-note">{step.logsOmitted} further line(s) were not kept.</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const AttemptBlock = ({
  attempt,
  isFirst,
  isLast,
}: {
  attempt: TraceAttempt;
  isFirst: boolean;
  isLast: boolean;
}) => {
  const tone = toneOf(attempt.status);
  return (
    <section className="dt-attempt" aria-label={`Attempt ${attempt.attempt}`}>
      <header className="dt-attempt__head">
        <Text className={`dt-status-icon dt-status-icon--${tone}`} aria-hidden="true">
          <GatewayIcon name={statusIconName(tone)} size="xsm" />
        </Text>
        <strong>Attempt {attempt.attempt}</strong>
        {isLast && attempt.steps.length > 0 && <Text className="dt-muted">final</Text>}
        <StatusBadge label={statusLabelOf(attempt.status)} variant={tone} size="small" showIcon={false} />
        {typeof attempt.responseStatus === 'number' ? <Text className="dt-muted">HTTP {attempt.responseStatus}</Text> : null}
        {durationText(attempt.durationMs) && <Text className="dt-muted">{durationText(attempt.durationMs)}</Text>}
        {attempt.startedAt && <Text className="dt-muted">{formatDateTimeWithSeconds(attempt.startedAt)}</Text>}
      </header>
      {attempt.errorMessage && <p className="dt-error">{attempt.errorMessage}</p>}
      <section className="dt-attempt__steps">
        {attempt.steps.map((step, index) => (
          <StepRow key={`${step.runId || step.stepId}-${index}`} step={step} isFirstAttempt={isFirst} />
        ))}
      </section>
    </section>
  );
};

const stepFromStageRun = (run: StageRun, attemptNumber: number): TraceStep => {
  const status = run.status
    ? String(run.status).toUpperCase()
    : run.outcome === 'ok'
      ? 'OK'
      : run.outcome === 'skipped'
        ? 'SKIPPED'
        : run.outcome === 'timeout'
          ? 'TIMEOUT'
          : 'FAILED';
  return {
    runId: run.runId,
    stepId: run.stage.id,
    name: run.stage.name,
    hook: run.stage.hook,
    runner: run.stage.runner,
    effect: null,
    seq: run.seq,
    attempt: attemptNumber,
    executionAttempt: run.executionAttempt || 1,
    isRetry: (run.executionAttempt || 1) > 1,
    status,
    outcome: run.outcome,
    startedAt: run.at || null,
    durationMs: typeof run.durationMs === 'number' ? run.durationMs : null,
    reason: run.reason || null,
    errorCode: run.errorCode || null,
    error: run.error || null,
    result:
      run.result && typeof run.result === 'object'
        ? (run.result as TraceStep['result'])
        : null,
    kept: null,
    logs: (run.logs || []).map((l) => ({ level: l.level, at: l.at || null, message: l.message })),
    logsOmitted: run.logsOmitted || 0,
    calls: (run.calls || []).map((c) => ({
      id: c.id,
      at: c.at || null,
      method: c.method || null,
      url: c.url || null,
      finalUrl: c.finalUrl || null,
      requestHeaders: c.requestHeaders || null,
      requestBody: c.requestBody ?? null,
      requestBodyCut: c.requestBodyCut || null,
      statusCode: c.statusCode ?? null,
      responseHeaders: c.responseHeaders || null,
      responseBody: c.responseBody ?? null,
      responseBodyCut: c.responseBodyCut || null,
      durationMs: c.durationMs ?? null,
      error: c.error || null,
      redirects: c.redirects || null,
      bodiesOmitted: c.bodiesOmitted || null,
    })),
    callsOmitted: run.callsOmitted || 0,
  };
};

const stepFromRetryAttempt = (retryAttempt: DeliveryAttempt, log?: DeliveryLog): TraceStep => {
  const url = retryAttempt.targetUrl || log?.targetUrl || null;
  const method = retryAttempt.httpMethod || log?.httpMethod || 'POST';
  const hasCall = Boolean(url);
  return {
    runId: null,
    stepId: 'send',
    name: 'Send request',
    hook: 'send',
    runner: 'http',
    effect: null,
    seq: 0,
    attempt: retryAttempt.attemptNumber,
    executionAttempt: 1,
    isRetry: false,
    status: String(retryAttempt.status || 'UNKNOWN').toUpperCase(),
    outcome: retryAttempt.status === 'SUCCESS' ? 'ok' : 'error',
    startedAt: retryAttempt.attemptedAt || null,
    durationMs: typeof retryAttempt.responseTimeMs === 'number' ? retryAttempt.responseTimeMs : null,
    reason: retryAttempt.retryReason || null,
    errorCode: null,
    error: retryAttempt.errorMessage || null,
    result: null,
    kept: null,
    logs: [],
    logsOmitted: 0,
    calls: hasCall
      ? [
          {
            id: 1,
            at: retryAttempt.attemptedAt || null,
            method,
            url,
            finalUrl: null,
            requestHeaders: (retryAttempt.requestHeaders as Record<string, string>) || null,
            requestBody: retryAttempt.requestPayload ?? null,
            requestBodyCut: null,
            statusCode: typeof retryAttempt.responseStatus === 'number' ? retryAttempt.responseStatus : null,
            responseHeaders: null,
            responseBody: retryAttempt.responseBody ?? null,
            responseBodyCut: null,
            durationMs: typeof retryAttempt.responseTimeMs === 'number' ? retryAttempt.responseTimeMs : null,
            error: retryAttempt.errorMessage ? { message: retryAttempt.errorMessage } : null,
            redirects: null,
            bodiesOmitted: null,
          },
        ]
      : [],
    callsOmitted: 0,
  };
};

const orderSteps = (steps: TraceStep[]) =>
  steps.slice().sort((a, b) => {
    const ha = HOOK_ORDER[a.hook || ''] ?? 99;
    const hb = HOOK_ORDER[b.hook || ''] ?? 99;
    if (ha !== hb) return ha - hb;
    const sa = a.seq ?? Number.MAX_SAFE_INTEGER;
    const sb = b.seq ?? Number.MAX_SAFE_INTEGER;
    if (sa !== sb) return sa - sb;
    return (a.startedAt || '').localeCompare(b.startedAt || '');
  });

export const reconcileAttempts = (
  trace: DeliveryTraceData | undefined,
  log?: DeliveryLog,
  stageRuns: StageRun[] = []
): { attempts: TraceAttempt[]; attemptCount: number } => {
  const baseAttempts = trace?.attempts || [];
  const retryAttempts = log?.retryAttempts || [];
  const byRetryNum = new Map<number, DeliveryAttempt>(retryAttempts.map((a) => [a.attemptNumber, a]));
  const byTraceNum = new Map<number, TraceAttempt>(baseAttempts.map((a) => [a.attempt, a]));

  if (trace && baseAttempts.length === 0 && !log && stageRuns.length === 0) {
    return { attempts: [], attemptCount: 0 };
  }

  const maxAttempt = Math.max(
    trace?.delivery?.attemptCount || 0,
    baseAttempts.length,
    log?.attemptCount || 0,
    ...retryAttempts.map((a) => a.attemptNumber || 0)
  );

  if (maxAttempt === 0 && stageRuns.length === 0) {
    return { attempts: [], attemptCount: 0 };
  }

  const total = Math.max(maxAttempt, stageRuns.length > 0 ? 1 : 0);
  const result: TraceAttempt[] = [];

  for (let num = 1; num <= total; num += 1) {
    const tAttempt = byTraceNum.get(num);
    const rAttempt = byRetryNum.get(num);

    if (tAttempt) {
      const sendCallStatus = tAttempt.steps.find((s) => s.calls.length > 0)?.calls[0]?.statusCode ?? null;
      const isStaleFirstAttemptStatus = total > 1 && num === 1 && !rAttempt;
      const status = rAttempt
        ? String(rAttempt.status).toUpperCase()
        : isStaleFirstAttemptStatus
          ? tAttempt.steps.find((s) => s.stepId === 'send')?.error || (sendCallStatus && sendCallStatus >= 400)
            ? 'FAILED'
            : 'RETRYING'
          : tAttempt.status;
      const responseStatus =
        typeof rAttempt?.responseStatus === 'number'
          ? rAttempt.responseStatus
          : tAttempt.responseStatus ?? (num === total ? (log?.responseStatus ?? sendCallStatus) : sendCallStatus);
      result.push({
        ...tAttempt,
        status,
        startedAt: rAttempt?.attemptedAt || tAttempt.startedAt || (num === 1 ? log?.createdAt || null : null),
        durationMs:
          typeof rAttempt?.responseTimeMs === 'number'
            ? rAttempt.responseTimeMs
            : tAttempt.durationMs,
        responseStatus: typeof responseStatus === 'number' ? responseStatus : null,
        errorMessage: rAttempt?.errorMessage ?? tAttempt.errorMessage,
        steps: tAttempt.steps.map((s) =>
          isStaleFirstAttemptStatus && s.stepId === 'send' && s.status === 'SUCCESS'
            ? { ...s, status, outcome: 'error' }
            : s
        ),
      });
    } else if (rAttempt) {
      result.push({
        attempt: num,
        status: String(rAttempt.status || 'UNKNOWN').toUpperCase(),
        startedAt: rAttempt.attemptedAt || null,
        durationMs: typeof rAttempt.responseTimeMs === 'number' ? rAttempt.responseTimeMs : null,
        responseStatus: typeof rAttempt.responseStatus === 'number' ? rAttempt.responseStatus : null,
        errorMessage: rAttempt.errorMessage || null,
        steps: [stepFromRetryAttempt(rAttempt, log)],
      });
    } else {
      const isFinal = num === total;
      result.push({
        attempt: num,
        status: isFinal ? String(log?.status || 'UNKNOWN').toUpperCase() : 'RETRYING',
        startedAt: num === 1 ? log?.createdAt || null : null,
        durationMs: isFinal && typeof log?.responseTimeMs === 'number' ? log.responseTimeMs : null,
        responseStatus: isFinal && typeof log?.responseStatus === 'number' ? log.responseStatus : null,
        errorMessage: isFinal ? log?.errorMessage || null : null,
        steps: [],
      });
    }
  }

  // Merge any stage_runs (inline or deferred) not already present in trace steps.
  const seenRunIds = new Set(
    result.flatMap((a) => a.steps.map((s) => s.runId).filter((id): id is string => Boolean(id)))
  );
  const seenStepKeys = new Set(
    result.flatMap((a) => a.steps.map((s) => `${s.stepId}:${s.hook || ''}:${s.seq ?? ''}`))
  );

  for (const run of stageRuns) {
    if (!run || !run.stage) continue;
    if (run.runId && seenRunIds.has(run.runId)) continue;
    const key = `${run.stage.id}:${run.stage.hook}:${run.seq}`;
    if (seenStepKeys.has(key)) continue;
    const targetAttempt =
      run.stage.hook === 'after_delivery' || run.stage.hook === 'on_failure'
        ? result[result.length - 1]
        : result[0];
    if (targetAttempt) {
      targetAttempt.steps = orderSteps([...targetAttempt.steps, stepFromStageRun(run, targetAttempt.attempt)]);
    }
  }

  // Surface executionTrace spans if no non-send inline steps were recorded on attempt 1.
  const executionSpans = (log as (DeliveryLog & { executionTrace?: Array<{ name?: string; stage?: string; status?: string; duration?: number; error?: string; startedAt?: string }> }) | undefined)?.executionTrace;
  if (Array.isArray(executionSpans) && executionSpans.length > 0 && result[0]) {
    const hasInlineStages = result[0].steps.some((s) => s.stepId !== 'send');
    if (!hasInlineStages) {
      const spanSteps: TraceStep[] = executionSpans.map((span, idx) => ({
        runId: null,
        stepId: `trace-span-${idx}`,
        name: span.name || span.stage || `Step ${idx + 1}`,
        hook: span.stage || null,
        runner: null,
        effect: null,
        seq: idx + 1,
        attempt: 1,
        executionAttempt: 1,
        isRetry: false,
        status: String(span.status || (span.error ? 'FAILED' : 'OK')).toUpperCase(),
        outcome: span.error ? 'error' : 'ok',
        startedAt: span.startedAt || null,
        durationMs: typeof span.duration === 'number' ? span.duration : null,
        reason: null,
        errorCode: null,
        error: span.error || null,
        result: null,
        kept: null,
        logs: [],
        logsOmitted: 0,
        calls: [],
        callsOmitted: 0,
      }));
      result[0].steps = orderSteps([...result[0].steps, ...spanSteps]);
    }
  }

  return { attempts: result, attemptCount: Math.max(total, result.length) };
};

/**
 * What actually happened to one delivery: every step of every attempt, the call
 * it made (as a cURL), the response, the script logs and each retry. The engine
 * already records all of it; this renders it instead of hiding the trace behind a
 * request/response pair.
 */
export const DeliveryTrace = ({
  logId,
  log,
  stageRuns = [],
}: {
  logId: string;
  log?: DeliveryLog;
  stageRuns?: StageRun[];
}) => {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['delivery-trace', logId],
    queryFn: () => getDeliveryTrace(logId),
    enabled: Boolean(logId),
    staleTime: 60_000,
    retry: false,
  });

  if (isLoading) {
    return (
      <Panel title="Delivery trace">
        <StatePanel glyph="connecting" tone="busy" size="compact" title="Loading delivery trace" />
      </Panel>
    );
  }

  const reconciled = reconcileAttempts(
    isError ? undefined : data,
    log,
    stageRuns
  );
  const responseStatus = data?.delivery.responseStatus ?? log?.responseStatus;
  const responseAccepted = typeof responseStatus === 'number' && responseStatus >= 200 && responseStatus < 300;
  const rawDeliveryStatus = data?.delivery.status ?? log?.status ?? 'UNKNOWN';
  const effectiveDeliveryStatus = rawDeliveryStatus === 'SKIPPED' && responseAccepted ? 'SUCCESS' : rawDeliveryStatus;
  const attemptCount = reconciled.attemptCount;
  const attempts = reconciled.attempts.map((attempt) => {
    if (!responseAccepted || effectiveDeliveryStatus !== 'SUCCESS' || attempt.attempt !== attemptCount || attempt.status !== 'SKIPPED') return attempt;
    return {
      ...attempt,
      status: 'SUCCESS',
      steps: attempt.steps.map((step) => step.stepId === 'send' && step.status === 'SKIPPED'
        ? { ...step, status: 'SUCCESS', outcome: 'ok' }
        : step),
    };
  });

  if (!data && attempts.length === 0) {
    return (
      <Panel title="Delivery trace" description="Every step of every attempt, with the call it made.">
        <StatePanel
          glyph="searching"
          tone="neutral"
          size="compact"
          title="No trace recorded"
          description="This delivery was recorded before step traces existed, or it has not run yet."
        />
      </Panel>
    );
  }

  if (attempts.length === 0) {
    return (
      <Panel title="Delivery trace" description="Every step of every attempt, with the call it made.">
        <StatePanel
          glyph="searching"
          tone="neutral"
          size="compact"
          title="No trace recorded"
          description="This delivery was recorded before step traces existed, or it has not run yet."
        />
      </Panel>
    );
  }

  const delivery = data?.delivery ?? {
    id: log?.id || logId,
    traceId: (log as (DeliveryLog & { traceId?: string }) | undefined)?.traceId || null,
    status: String(log?.status || 'UNKNOWN').toUpperCase(),
    integrationId: log?.integrationConfigId ? String(log.integrationConfigId) : null,
    integrationName: log?.integrationName || null,
    eventName: log?.eventType || null,
    direction: log?.direction || 'OUTBOUND',
    triggerType: log?.triggerType || null,
    startedAt: log?.createdAt || null,
    durationMs: log?.responseTimeMs ?? null,
    attemptCount,
    responseStatus: log?.responseStatus ?? null,
    errorMessage: log?.errorMessage || null,
    errorCategory: null,
  };
  const displayDelivery = delivery.status === 'SKIPPED' && responseAccepted
    ? { ...delivery, status: 'SUCCESS' }
    : delivery;
  const scheduling = data?.scheduling ?? null;

  return (
    <Panel
      title="Delivery trace"
      description="Every step of every attempt, with the call it made, the response and its logs."
      actions={<StatusBadge status={displayDelivery.status} />}
    >
      <div className="dt-summary">
        <Text>
          {attemptCount} {attemptCount === 1 ? 'attempt' : 'attempts'}
        </Text>
        {durationText(delivery.durationMs) && <Text>{durationText(delivery.durationMs)}</Text>}
        {typeof delivery.responseStatus === 'number' ? <Text>HTTP {delivery.responseStatus}</Text> : null}
        {delivery.eventName && <Text className="dt-mono">{delivery.eventName}</Text>}
      </div>

      {scheduling && (
        <div className="dt-scheduling">
          <span className="dt-label">Scheduled delivery</span>
          <span>
            {scheduling.scheduledFor ? `For ${formatDateTimeWithSeconds(scheduling.scheduledFor)}` : 'Timing recorded'}
            {scheduling.cancelledAt ? ` · cancelled ${formatDateTimeWithSeconds(scheduling.cancelledAt)}` : ''}
            {scheduling.movedAt ? ` · moved ${formatDateTimeWithSeconds(scheduling.movedAt)}` : ''}
            {scheduling.reason ? ` (${scheduling.reason})` : ''}
          </span>
        </div>
      )}

      <div className="dt-attempts">
        {attempts.map((attempt, index) => (
          <AttemptBlock
            key={attempt.attempt}
            attempt={attempt}
            isFirst={index === 0}
            isLast={attempt.attempt === attempts[attempts.length - 1].attempt}
          />
        ))}
      </div>
    </Panel>
  );
};
