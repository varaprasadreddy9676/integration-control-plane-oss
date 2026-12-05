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

export function deriveServiceRows(
  payload: GatewayHealthPayload,
  realtimeConnected = false
): ServiceRow[] {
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
      action: mongoState === 'critical' ? 'Check the database container; run `docker compose logs mongodb`.' : 'No action needed while connected.',
    },
    {
      key: 'clickhouse', name: 'Log analytics (ClickHouse)', state: effectiveClickhouseState,
      label: clickhouseState === 'healthy' && Number.isFinite(copyLagSeconds) && copyLagSeconds >= 60
        ? `Log copy is lagging by ${minutes(copyLagSeconds)} min`
        : clickhouseState === 'healthy' ? 'Connected'
          : clickhouseState === 'disabled' ? 'Not enabled (optional)'
            : clickhouseState === 'warning' || clickhouseState === 'critical' ? 'Unavailable · log reads are using MongoDB' : 'Status unavailable',
      meaning: 'Stores searchable delivery logs when enabled.',
      action: clickhouseState === 'warning' || clickhouseState === 'critical' ? 'Check ClickHouse; delivery logs remain available from MongoDB.' : effectiveClickhouseState === 'warning' || effectiveClickhouseState === 'critical' ? 'Check the ClickHouse shipper and its MongoDB checkpoint.' : 'Optional service; no action needed when disabled.',
    },
    {
      key: 'stageRunner', name: 'Script runner', state: runnerState,
      label: runnerState === 'healthy' ? 'Running' : runnerState === 'disabled' ? 'Needs attention · disabled' : runnerState === 'critical' ? `Needs attention${runnerReason ? ` · ${runnerReason}` : ' · runner health check failed'}` : runnerState === 'starting' ? 'Starting' : 'Status unavailable',
      meaning: 'Runs isolated integration scripts.',
      action: runnerState === 'critical' || runnerState === 'disabled' ? 'Check the stage-runner container and its connection to the backend.' : 'No action needed while running.',
    },
    {
      key: 'workers', name: 'Delivery workers', state: workerState,
      label: workerState === 'healthy' ? `All running (${enabledWorkers.length})` : workerState === 'starting' ? `Starting (${enabledWorkers.length})` : workerState === 'critical' ? `${stoppedWorkers} stopped` : 'Status unavailable',
      meaning: 'Moves deliveries and scheduled work through the system.',
      action: stoppedWorkers ? 'Check backend worker logs and restart the affected worker.' : 'No action needed while workers are running.',
    },
    {
      key: 'queue', name: 'Queue', state: queueState,
      label: queueLabel,
      meaning: 'Shows events waiting for log storage.',
      action: queueState === 'critical' || queueState === 'warning' ? 'Check the log store and log shipper; a growing queue may indicate a storage outage.' : 'No action needed when there is no backlog.',
    },
    {
      key: 'realtime', name: 'Realtime updates', state: realtimeConnected ? 'healthy' : 'warning',
      label: realtimeConnected ? 'Live' : 'Reconnecting…',
      meaning: 'Keeps this page current when system events change.',
      action: realtimeConnected ? 'No action needed.' : 'Check the browser connection; automatic data updates resume after the stream reconnects.',
    },
    {
      key: 'diskUsage', name: 'Disk usage', state: diskState,
      label: Number.isFinite(Number(diskUsage.percent)) ? `${Math.round(Number(diskUsage.percent))}% used` : 'Status unavailable',
      meaning: 'Shows space used by the backend container filesystem.',
      action: diskState === 'critical' || diskState === 'warning' ? 'Free disk space or expand the host disk; remove old backups only after checking retention needs.' : 'No action needed while below 80%.',
    },
  ];
}

export function deriveOverallServiceState(
  payload?: GatewayHealthPayload | null,
  error?: boolean,
  realtimeConnected = true
): OverallServiceState {
  if (error) return 'unavailable';
  if (!payload) return 'starting';
  if (String(payload.status || '').toLowerCase() === 'starting') return 'starting';
  const rows = deriveServiceRows(payload, realtimeConnected);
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
