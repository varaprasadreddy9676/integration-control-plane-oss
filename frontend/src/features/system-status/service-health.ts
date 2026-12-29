import type { RealtimeState } from '../../hooks/useRealtimeInvalidation';

export type ServiceState = 'healthy' | 'warning' | 'critical' | 'disabled' | 'starting' | 'unknown';
export type OverallServiceState = 'working' | 'attention' | 'starting' | 'unavailable';

export interface GatewayHealthPayload {
  status?: string;
  checks?: Record<string, any>;
  workers?: Record<string, any>;
  logShipper?: Record<string, any>;
  metrics?: { system?: { uptime?: { seconds?: number } } };
}

export interface ServiceRow {
  key: string;
  name: string;
  state: ServiceState;
  label: string;
  meaning: string;
  action: string;
}

const readStatus = (value: unknown): ServiceState => {
  if (typeof value === 'string') {
    if (['healthy', 'warning', 'critical', 'disabled', 'starting'].includes(value)) return value as ServiceState;
    return 'unknown';
  }
  if (value && typeof value === 'object' && 'status' in value) return readStatus((value as { status?: unknown }).status);
  return 'unknown';
};

const statusOf = (payload: GatewayHealthPayload, key: string) => readStatus(payload.checks?.[key]);
const minutes = (seconds: number) => Math.max(1, Math.round(seconds / 60));

// Only a connection that was live and dropped is a problem; the others are normal ways to run.
const REALTIME_ROW: Record<RealtimeState, Pick<ServiceRow, 'state' | 'label' | 'action'>> = {
  connected: { state: 'healthy', label: 'Live', action: 'No action needed.' },
  lost: { state: 'warning', label: 'Reconnecting…', action: 'Check the browser connection; automatic data updates resume after the stream reconnects.' },
  connecting: { state: 'unknown', label: 'Not connected', action: 'Pages still load. Refresh a page to see new data until live updates connect.' },
  idle: { state: 'disabled', label: 'Starts when an organization is open', action: 'No action needed.' },
  off: { state: 'disabled', label: 'Turned off on this gateway', action: 'Refresh a page to see new data, or turn live updates on in Instance settings.' },
};

export function deriveServiceRows(
  payload: GatewayHealthPayload,
  realtime: boolean | RealtimeState = false
): ServiceRow[] {
  const realtimeState: RealtimeState = typeof realtime === 'string' ? realtime : realtime ? 'connected' : 'lost';
  const mongoState = statusOf(payload, 'mongodb');
  const mongoCheck = payload.checks?.mongodb;
  const mongoExtra = mongoCheck?.replicaSet ? ` · replica set ${mongoCheck.replicaSet}` : '';
  const clickhouseState = statusOf(payload, 'clickhouse');
  const copyLag = payload.checks?.logCopyLag || {};
  const copyLagSeconds = Number(copyLag.seconds ?? payload.logShipper?.lagSeconds);
  const effectiveClickhouseState: ServiceState = clickhouseState === 'healthy' && ['warning', 'critical'].includes(readStatus(copyLag))
    ? readStatus(copyLag)
    : clickhouseState;
  const diskUsage = payload.checks?.diskUsage || {};
  const diskState = readStatus(diskUsage);
  const runnerState = statusOf(payload, 'stageRunner');
  const runnerReason = payload.checks?.stageRunner?.reason || payload.checks?.stageRunner?.message;
  const queue = payload.checks?.queueLag || {};
  const queueState = readStatus(queue);
  const lagValue = queue.seconds ?? payload.logShipper?.lagSeconds;
  const lagSeconds = lagValue === null || lagValue === undefined ? Number.NaN : Number(lagValue);
  const queued = Number(payload.logShipper?.queued ?? queue.queued);

  const workers = payload.checks?.workers || {};
  const workerEntries = Object.values(workers) as Array<Record<string, any>>;
  const enabledWorkers = workerEntries.filter((worker) => worker.enabled !== false && readStatus(worker) !== 'disabled');
  const stoppedWorkers = enabledWorkers.filter((worker) => ['critical', 'unknown'].includes(readStatus(worker))).length;
  const startingWorkers = enabledWorkers.some((worker) => ['starting', 'warning'].includes(readStatus(worker)));
  const workerState: ServiceState = !enabledWorkers.length ? 'unknown' : stoppedWorkers ? 'critical' : startingWorkers ? 'starting' : 'healthy';

  let queueLabel = 'Queue status unavailable';
  if (Number.isFinite(queued)) {
    if (queued <= 0) queueLabel = 'No backlog';
    else {
      const oldest = Number.isFinite(lagSeconds) ? minutes(lagSeconds) : 0;
      queueLabel = `${queued} events waiting${oldest ? `, oldest ${oldest} min` : ''}`;
    }
  }

  return [
    {
      key: 'mongodb', name: 'Database (MongoDB)', state: mongoState,
      label: mongoState === 'healthy' ? `Connected${mongoExtra}` : mongoState === 'critical' ? 'Not reachable' : mongoState === 'starting' ? 'Starting' : 'Status unavailable',
      meaning: 'Stores configuration and gateway data.',
      action: mongoState === 'critical' ? 'The gateway cannot work without it. Ask a server administrator to check the MongoDB service now.' : 'No action needed while connected.',
    },
    {
      key: 'clickhouse', name: 'Log analytics (ClickHouse)', state: effectiveClickhouseState,
      label: clickhouseState === 'healthy' && Number.isFinite(copyLagSeconds) && copyLagSeconds >= 60
        ? `Log copy is lagging by ${minutes(copyLagSeconds)} min`
        : clickhouseState === 'healthy' ? 'Connected'
          : clickhouseState === 'disabled' ? 'Not enabled (optional)'
            : clickhouseState === 'warning' || clickhouseState === 'critical' ? 'Unavailable · log reads are using MongoDB' : 'Status unavailable',
      meaning: 'Stores searchable deliveries when enabled.',
      action: clickhouseState === 'warning' || clickhouseState === 'critical' ? 'Deliveries are not affected. Ask a platform administrator to restart ClickHouse on the Services page.' : effectiveClickhouseState === 'warning' || effectiveClickhouseState === 'critical' ? 'New deliveries show up late in searches. If the delay grows, ask a platform administrator to look at ClickHouse on the Services page.' : 'Optional service; no action needed when disabled.',
    },
    {
      key: 'stageRunner', name: 'Script runner', state: runnerState,
      label: runnerState === 'healthy' ? 'Running' : runnerState === 'disabled' ? 'Needs attention · disabled' : runnerState === 'critical' ? `Needs attention${runnerReason ? ` · ${runnerReason}` : ' · runner health check failed'}` : runnerState === 'starting' ? 'Starting' : 'Status unavailable',
      meaning: 'Runs isolated integration scripts.',
      action: runnerState === 'critical' || runnerState === 'disabled' ? 'Integrations with scripts may fail. Ask a platform administrator to restart the script runner on the Services page.' : 'No action needed while running.',
    },
    {
      key: 'workers', name: 'Delivery workers', state: workerState,
      label: workerState === 'healthy' ? `All running (${enabledWorkers.length})` : workerState === 'starting' ? `Starting (${enabledWorkers.length})` : workerState === 'critical' ? `${stoppedWorkers} stopped` : 'Status unavailable',
      meaning: 'Moves deliveries and scheduled work through the system.',
      action: stoppedWorkers ? 'Deliveries may be late. If this stays for a few minutes, ask a platform administrator to restart the gateway.' : 'No action needed while workers are running.',
    },
    {
      key: 'queue', name: 'Queue', state: queueState,
      label: queueLabel,
      meaning: 'Shows events waiting for log storage.',
      action: queueState === 'critical' || queueState === 'warning' ? 'Press Refresh in a few minutes. If the number keeps growing, ask a platform administrator to check the log storage.' : 'No action needed when there is no backlog.',
    },
    {
      key: 'realtime', name: 'Realtime updates', ...REALTIME_ROW[realtimeState],
      meaning: 'Keeps this page current when system events change.',
    },
    {
      key: 'diskUsage', name: 'Disk usage', state: diskState,
      label: Number.isFinite(Number(diskUsage.percent)) ? `${Math.round(Number(diskUsage.percent))}% used` : 'Status unavailable',
      meaning: 'Shows space used by the backend container filesystem.',
      action: diskState === 'critical' || diskState === 'warning' ? 'Ask a server administrator to free space or enlarge the disk before it is full.' : 'No action needed while below 80%.',
    },
  ];
}

export function deriveOverallServiceState(
  payload?: GatewayHealthPayload | null,
  error?: boolean,
  realtime: boolean | RealtimeState = true
): OverallServiceState {
  if (error) return 'unavailable';
  if (!payload) return 'starting';
  if (String(payload.status || '').toLowerCase() === 'starting') return 'starting';
  const rows = deriveServiceRows(payload, realtime);
  const hasProblem = rows.some((row) => ['critical', 'warning'].includes(row.state));
  const hasStartingService = rows.some((row) => row.state === 'starting');
  const uptime = Number(payload.metrics?.system?.uptime?.seconds);
  const reportedProblem = ['critical', 'warning'].includes(String(payload.status || '').toLowerCase());
  if (hasStartingService || ((hasProblem || reportedProblem) && Number.isFinite(uptime) && uptime < 120)) return 'starting';
  return hasProblem || reportedProblem ? 'attention' : 'working';
}

export const overallServiceLabel: Record<OverallServiceState, string> = {
  working: 'All systems working',
  attention: 'Needs attention',
  starting: 'Starting up',
  unavailable: 'Status unavailable',
};

export function stateLabel(state: ServiceState): string {
  if (state === 'healthy') return 'Connected';
  if (state === 'critical') return 'Not reachable';
  if (state === 'disabled') return 'Not enabled (optional)';
  if (state === 'starting') return 'Starting';
  if (state === 'warning') return 'Needs attention';
  return 'Status unavailable';
}
