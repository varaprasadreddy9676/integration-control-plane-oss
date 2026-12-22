/**
 * Shared step-list configuration models for Outbound, Inbound, Scheduled data,
 * Scheduled script, and HL7 send editors (#35).
 *
 * Every step exposes: id, name, one-line value, resultSource (live | simulation | history | none),
 * elapsedMs, and one actionLabel. Policies (timing, retry, rate limit) attach to destinations
 * rather than appearing as steps that "did not run".
 */

import { computeNextRuns, formatRunInTimezone, type ScheduleConfigLike } from './scheduleRuns';
import { type ScriptVarRow } from './scriptJobVariables';

export type StepResultSource = 'live' | 'simulation' | 'history' | 'none';
export type TrustBoundary = 'caller' | 'gateway' | 'partner';

export interface DestinationSummary {
  id: string;
  name: string;
  protocol: 'HTTP' | 'HL7_MLLP';
  target: string;
  status: string;
  tone: 'success' | 'warning' | 'error' | 'neutral';
  policies: string[];
}

export interface EditorStep {
  id: string;
  name: string;
  value: string;
  resultSource: StepResultSource;
  elapsedMs: number | null;
  actionLabel: string;
  trustBoundary?: TrustBoundary;
  policies?: string[];
  destinations?: DestinationSummary[];
}

function collectDestinationPolicies(target: Record<string, any>): string[] {
  const policies: string[] = [];
  const timeoutMs = target.timeoutMs ?? target.timeout ?? target.hl7Config?.connectTimeoutMs;
  if (timeoutMs) policies.push(`Timeout ${timeoutMs} ms`);
  if (target.retryCount !== undefined && target.retryCount !== null) {
    policies.push(`Retry ${target.retryCount}x`);
  }
  const rate = target.rateLimits || target.requestPolicy;
  if (rate?.enabled !== false && rate?.maxRequests && rate?.windowSeconds) {
    policies.push(`Rate limit ${rate.maxRequests}/${rate.windowSeconds}s`);
  }
  return policies;
}

export function buildOutboundSteps(
  config: Record<string, any> | null | undefined,
  opts?: { resultSource?: StepResultSource; elapsedByStep?: Record<string, number | null> }
): EditorStep[] {
  const c = config || {};
  const source: StepResultSource = opts?.resultSource ?? 'none';
  const elapsed = opts?.elapsedByStep || {};

  const eventName = c.eventType || c.type || 'Not set';
  const scope = c.scope === 'ENTITY_ONLY' ? 'This organization only' : 'Includes child organizations';

  const ruleCount = Array.isArray(c.conditionConfig?.rules) ? c.conditionConfig.rules.length : 0;
  const lookupCount = Array.isArray(c.lookups) ? c.lookups.length : 0;
  const condLookupSummary =
    ruleCount === 0 && lookupCount === 0
      ? 'No conditions or lookups'
      : `${ruleCount} condition${ruleCount === 1 ? '' : 's'} · ${lookupCount} lookup${lookupCount === 1 ? '' : 's'}`;

  const shapeMode = c.transformationMode || 'NONE';
  const shapeSummary =
    shapeMode === 'NONE'
      ? 'Send event as is'
      : shapeMode === 'FIELD_MAPPING'
        ? 'Visual field mapping'
        : 'Custom script';

  const rawActions = Array.isArray(c.actions) ? c.actions : [];
  const destinations: DestinationSummary[] =
    rawActions.length > 0
      ? rawActions.map((a: any, idx: number) => {
          const protocol = a?.kind === 'HL7_MLLP' ? 'HL7_MLLP' : 'HTTP';
          const target =
            protocol === 'HL7_MLLP'
              ? `${a?.hl7Config?.host || 'host'}:${a?.hl7Config?.port || 2575}`
              : a?.targetUrl || 'URL not set';
          return {
            id: String(a?.id || `unsaved-${idx + 1}`),
            name: a?.name || `Destination ${idx + 1}`,
            protocol,
            target,
            status: a?.enabled === false ? 'Disabled' : a?.lastStatus || 'Ready',
            tone: a?.enabled === false ? 'neutral' : a?.lastStatus === 'failed' ? 'error' : 'success',
            policies: collectDestinationPolicies({ ...c, ...a }),
          };
        })
      : [
          {
            id: String(c.primaryActionId || 'primary'),
            name: c.name || 'Primary destination',
            protocol: 'HTTP',
            target: c.targetUrl || 'URL not set',
            status: c.targetUrl ? 'Ready' : 'Needs URL',
            tone: c.targetUrl ? 'success' : 'warning',
            policies: collectDestinationPolicies(c),
          },
        ];

  const mergedPolicies = [...new Set(destinations.flatMap((d) => d.policies))];
  const authType = c.outgoingAuthType || 'NONE';
  const destValue =
    destinations.length > 1
      ? `${destinations.length} destinations · Sign-in: ${authType}`
      : `${destinations[0].target} · Sign-in: ${authType}`;

  const followUpEnabled = Boolean(c.deliveryFollowUp?.enabled);
  const responseRulesCount = Array.isArray(c.responseRules) ? c.responseRules.length : 0;
  const afterValue =
    followUpEnabled || responseRulesCount > 0
      ? `${followUpEnabled ? 'Follow-up on' : 'No follow-up'} · ${responseRulesCount} response rule${responseRulesCount === 1 ? '' : 's'}`
      : 'No after-sending rules';

  return [
    {
      id: 'event-scope',
      name: 'Event and scope',
      value: `${eventName} · ${scope}`,
      resultSource: source,
      elapsedMs: elapsed['event-scope'] ?? null,
      actionLabel: 'Edit',
    },
    {
      id: 'conditions-lookups',
      name: 'Conditions and lookups',
      value: condLookupSummary,
      resultSource: source,
      elapsedMs: elapsed['conditions-lookups'] ?? null,
      actionLabel: 'Edit',
    },
    {
      id: 'shape',
      name: 'Shape',
      value: shapeSummary,
      resultSource: source,
      elapsedMs: elapsed['shape'] ?? null,
      actionLabel: 'Preview',
    },
    {
      id: 'destination-auth',
      name: 'Destination and sign-in',
      value: destValue,
      resultSource: source,
      elapsedMs: elapsed['destination-auth'] ?? null,
      actionLabel: 'Configure',
      trustBoundary: 'partner',
      policies: mergedPolicies,
      destinations,
    },
    {
      id: 'send',
      name: 'Send',
      value: c.deliveryMode && c.deliveryMode !== 'IMMEDIATE' ? `${c.deliveryMode} delivery` : 'Send immediately',
      resultSource: source,
      elapsedMs: elapsed['send'] ?? null,
      actionLabel: 'Test without sending',
      trustBoundary: 'partner',
    },
    {
      id: 'after-sending',
      name: 'After sending',
      value: afterValue,
      resultSource: source,
      elapsedMs: elapsed['after-sending'] ?? null,
      actionLabel: 'Edit',
    },
  ];
}

export function buildInboundSteps(
  config: Record<string, any> | null | undefined,
  opts?: { resultSource?: StepResultSource; elapsedByStep?: Record<string, number | null> }
): EditorStep[] {
  const c = config || {};
  const source: StepResultSource = opts?.resultSource ?? 'none';
  const elapsed = opts?.elapsedByStep || {};
  const isCommunication = String(c.actionType || '').toUpperCase() === 'COMMUNICATION';

  const reqMode = c.requestTransformation?.mode || 'NONE';
  const resMode = c.responseTransformation?.mode || 'NONE';

  return [
    {
      id: 'endpoint',
      name: 'Endpoint',
      value: c.type ? `POST /integrations/${c.type}` : 'Type not set',
      resultSource: source,
      elapsedMs: elapsed['endpoint'] ?? null,
      actionLabel: 'Edit',
      trustBoundary: 'caller',
    },
    {
      id: 'caller-auth',
      name: 'Caller authentication',
      value: `${c.inboundAuthType || 'NONE'} (caller trust boundary)`,
      resultSource: source,
      elapsedMs: elapsed['caller-auth'] ?? null,
      actionLabel: 'Configure',
      trustBoundary: 'caller',
    },
    {
      id: 'request-mapping',
      name: 'Request mapping',
      value: reqMode === 'NONE' ? 'Pass caller payload through' : `${reqMode} request mapping`,
      resultSource: source,
      elapsedMs: elapsed['request-mapping'] ?? null,
      actionLabel: 'Edit',
      trustBoundary: 'gateway',
    },
    {
      id: 'target-call',
      name: 'Target call',
      value: isCommunication
        ? `Send via ${c.communicationConfig?.channel || 'communication'}`
        : `${c.targetUrl || 'Target URL not set'} · Auth: ${c.outgoingAuthType || 'NONE'} (partner trust boundary)`,
      resultSource: source,
      elapsedMs: elapsed['target-call'] ?? null,
      actionLabel: 'Configure',
      trustBoundary: 'partner',
      policies: collectDestinationPolicies(c),
    },
    {
      id: 'response-to-caller',
      name: 'Response to caller',
      value: c.streamResponse
        ? 'Stream target response back'
        : resMode === 'NONE'
          ? 'Return target response as is'
          : `${resMode} response mapping`,
      resultSource: source,
      elapsedMs: elapsed['response-to-caller'] ?? null,
      actionLabel: 'Preview',
      trustBoundary: 'caller',
    },
  ];
}

export interface DataJobPreviewMetrics {
  durationMs?: number | null;
  rowsRead?: number | null;
  rowsPreviewed?: number | null;
}

export function buildScheduledDataSteps(
  config: Record<string, any> | null | undefined,
  metrics?: DataJobPreviewMetrics,
  fromDate = new Date()
): EditorStep[] {
  const c = config || {};
  const dsType = c.dataSource?.type || 'SQL';
  const query = String(c.dataSource?.query || c.dataSource?.pipeline || c.dataSource?.url || '').trim();
  const schedule = (c.schedule || {}) as ScheduleConfigLike;
  const tz = schedule.timezone || 'UTC';
  const nextRuns = computeNextRuns(schedule, 3, fromDate);
  const nextRunsLabel =
    nextRuns.length > 0
      ? `Next: ${nextRuns.map((iso) => formatRunInTimezone(iso, tz)).join(', ')}`
      : 'Schedule not set';

  const sampleValue =
    metrics?.rowsRead != null
      ? `${metrics.rowsRead} read · ${metrics.rowsPreviewed ?? 0} previewed`
      : 'Run preview to inspect sample rows';

  return [
    {
      id: 'source',
      name: 'Source',
      value: `${dsType} data source`,
      resultSource: 'none',
      elapsedMs: null,
      actionLabel: 'Edit',
    },
    {
      id: 'query',
      name: 'Query',
      value: query ? query.slice(0, 72) : 'Query not set',
      resultSource: metrics?.durationMs != null ? 'simulation' : 'none',
      elapsedMs: metrics?.durationMs ?? null,
      actionLabel: 'Edit',
    },
    {
      id: 'sample-rows',
      name: 'Sample rows',
      value: sampleValue,
      resultSource: metrics?.rowsRead != null ? 'simulation' : 'none',
      elapsedMs: metrics?.durationMs ?? null,
      actionLabel: 'Preview',
    },
    {
      id: 'shape',
      name: 'Shape',
      value: c.transformation?.script ? 'Custom transform script' : 'Pass rows as is',
      resultSource: 'none',
      elapsedMs: null,
      actionLabel: 'Edit',
    },
    {
      id: 'destination',
      name: 'Destination',
      value: c.destination?.type === 'INTERNAL_EVENT'
        ? 'Internal event'
        : c.destination?.targetUrl || c.targetUrl || 'Destination not set',
      resultSource: 'none',
      elapsedMs: null,
      actionLabel: 'Configure',
      trustBoundary: 'partner',
    },
    {
      id: 'schedule',
      name: 'Schedule',
      value: `${schedule.type === 'CRON' ? `${schedule.expression || ''} (${tz})` : `Every ${Math.round((Number(schedule.intervalMs) || 0) / 60000)} min`} · ${nextRunsLabel}`,
      resultSource: 'none',
      elapsedMs: null,
      actionLabel: 'Edit',
    },
  ];
}

export function buildScheduledScriptSteps(
  config: Record<string, any> | null | undefined,
  envVarRows: ScriptVarRow[] = [],
  lastRun?: { status?: string; elapsedMs?: number | null } | null
): EditorStep[] {
  const c = config || {};
  const runtime = c.runtime || 'VM_SANDBOX';
  const depsStatus = c.depsStatus ? ` · Deps: ${c.depsStatus}` : '';
  const storedCount = envVarRows.filter((r) => r.state === 'stored').length;
  const replacedCount = envVarRows.filter((r) => r.state === 'replaced').length;
  const unsetCount = envVarRows.filter((r) => r.state === 'unset').length;
  const schedule = (c.schedule || {}) as ScheduleConfigLike;
  const tz = schedule.timezone || 'UTC';
  const nextRuns = computeNextRuns(schedule, 3);

  return [
    {
      id: 'runtime',
      name: 'Runtime',
      value: `${runtime}${depsStatus}`,
      resultSource: 'none',
      elapsedMs: null,
      actionLabel: 'Install',
    },
    {
      id: 'script',
      name: 'Script',
      value: c.script ? `${String(c.script).split('\n').length} lines` : 'Script not set',
      resultSource: 'none',
      elapsedMs: null,
      actionLabel: 'Validate',
    },
    {
      id: 'connections-variables',
      name: 'Connections and variables',
      value: `${storedCount} stored · ${replacedCount} replaced · ${unsetCount} unset`,
      resultSource: 'none',
      elapsedMs: null,
      actionLabel: 'Edit',
    },
    {
      id: 'schedule',
      name: 'Schedule',
      value:
        schedule.type === 'CRON'
          ? `${schedule.expression || ''} (${tz})${nextRuns[0] ? ` · Next ${formatRunInTimezone(nextRuns[0], tz)}` : ''}`
          : `Every ${Math.round((Number(schedule.intervalMs) || 0) / 60000)} min`,
      resultSource: 'none',
      elapsedMs: null,
      actionLabel: 'Edit',
    },
    {
      id: 'run-output',
      name: 'Run output',
      value: lastRun?.status ? `Last run: ${lastRun.status}` : 'No runs recorded yet',
      resultSource: lastRun ? 'history' : 'none',
      elapsedMs: lastRun?.elapsedMs ?? null,
      actionLabel: 'Run',
    },
  ];
}

export function buildHl7SendStepSummary(action: Record<string, any> | null | undefined) {
  const host = action?.hl7Config?.host || 'host';
  const port = action?.hl7Config?.port || 2575;
  return {
    id: String(action?.id || 'hl7-dest'),
    name: action?.name || 'HL7 destination',
    protocol: 'HL7_MLLP' as const,
    value: `HL7 MLLP · ${host}:${port}${action?.hl7Config?.tls?.enabled ? ' (TLS)' : ''}`,
  };
}
