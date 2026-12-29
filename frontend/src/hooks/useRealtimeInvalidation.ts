import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../app/auth-context';
import { useTenant } from '../app/tenant-context';
import { createRealtimeTicket, getRealtimeStreamUrl } from '../services/api';
import { publishRealtimeEvent } from '../services/realtime-events';

let source: EventSource | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
/**
 * `idle`: nothing to connect to (signed out, or no organization open). `off`: switched off on the server.
 * `connecting`: never connected yet. `lost`: was live and dropped. Only `lost` is worth telling people about.
 */
export type RealtimeState = 'idle' | 'connecting' | 'connected' | 'lost' | 'off';
let state: RealtimeState = 'idle';
let hasConnected = false;
let lastEventId = '';
let attempt = 0;
let runId = 0;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const setState = (next: RealtimeState) => {
  if (state === next) return;
  const wasConnected = state === 'connected';
  state = next;
  if (wasConnected !== (next === 'connected')) publishRealtimeEvent({ view: 'all', connected: next === 'connected' });
  listeners.forEach((listener) => listener());
};

// A busy organisation changes data many times a second. Changes are gathered and the queries they touch are
// reloaded together, at most once per window, so one open page stays well inside the API's request limit.
const GATHER_MS = 250;
const REFRESH_WINDOW_MS = 10_000;
const pendingKeys = new Map<string, string[]>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lastFlushAt = 0;

function dropPendingRefresh() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  pendingKeys.clear();
}

function queueRefresh(queryClient: ReturnType<typeof useQueryClient>, keys: string[][]) {
  keys.forEach((key) => pendingKeys.set(JSON.stringify(key), key));
  if (flushTimer || pendingKeys.size === 0) return;
  const wait = Math.max(GATHER_MS, lastFlushAt + REFRESH_WINDOW_MS - Date.now());
  flushTimer = setTimeout(() => {
    flushTimer = null;
    lastFlushAt = Date.now();
    const due = [...pendingKeys.values()];
    pendingKeys.clear();
    due.forEach((queryKey) => { void queryClient.invalidateQueries({ queryKey }); });
  }, wait);
}

function closeCurrent() {
  if (timer) clearTimeout(timer);
  timer = null;
  source?.close();
  source = null;
  setState('idle');
}

const QUERY_KEYS_BY_VIEW: Record<string, string[][]> = {
  dashboard: [['analytics-overview'], ['analytics-timeseries'], ['analytics-errors'], ['analytics-performance'], ['event-audit-stats'], ['dashboard-scheduled-jobs'], ['dashboard-scheduled-job-logs'], ['dashboard-recent-logs'], ['dashboard-integrations'], ['dashboard-delivery-health']],
  logs: [['logs'], ['log'], ['logs-stats-summary'], ['logs-follow-up-stats'], ['headerFailedStats'], ['delivery-stages'], ['delivery-trace'], ['execution-log-timeline'], ['bulk-recovery-job']],
  'scheduled-jobs': [['scheduled-job'], ['scheduled-jobs'], ['scheduled-job-logs'], ['scheduled-integrations'], ['scheduled-integrations-stats'], ['dashboard-scheduled-jobs'], ['dashboard-scheduled-job-logs']],
  integrations: [['integrations'], ['integration'], ['integration-draft'], ['integration-draft-review'], ['integration-health'], ['integration-history'], ['integration-history-diff'], ['integration-compatibility'], ['integration-versions'], ['integration-stage-sample'], ['flowbuilder-integration'], ['follow-up-preset'], ['inbound-integrations'], ['inbound-integration'], ['inbound-integrations-for-alerts'], ['eventSourceConfig'], ['eventSourceColumns'], ['outboundEventTypes'], ['eventSourceConfigs'], ['integration-context-runs'], ['providers']],
  'event-catalog': [['eventTypeCatalog'], ['eventTypes'], ['event-types'], ['eventType'], ['eventSourceConfig'], ['easy-create-recent-events'], ['receivedSample']],
  lookups: [['lookups'], ['lookup'], ['lookup-types'], ['lookup-stats']],
  templates: [['templates'], ['template'], ['template-catalog'], ['galleryExamples']],
  dlq: [['failed-deliveries'], ['dlq'], ['logs'], ['delivery-health'], ['headerFailedStats']],
  alerts: [['alert-center'], ['alert-center-status'], ['alert-center-stats'], ['alert-channels'], ['alert-channel-plugins']],
  audit: [['audit-logs'], ['audit-stats'], ['event-audit'], ['event-audit-detail'], ['receivedEventTypes'], ['adminAuditLogs'], ['admin-audit-action-types'], ['admin-audit-resource-types']],
  'user-activity': [['activity-events'], ['activity-categories'], ['user-activity-stats'], ['user-activities']],
  admin: [['adminUsers'], ['roles'], ['api-keys'], ['adminOrgsSummary'], ['adminOrgUnits'], ['adminRateLimits'], ['admin-rate-limits']],
  settings: [['uiConfig'], ['uiConfigOverride'], ['ui-config'], ['tenant'], ['tenant-info'], ['ui-branding'], ['adminUiConfig'], ['adminSystemConfig'], ['workerCheckpoint'], ['senderProfiles']],
  'system-logs': [['system-logs'], ['admin-system-logs']],
  operations: [['operations']],
  'system-status': [['systemStatus'], ['gatewayHealth'], ['service-status']],
  storage: [['adminStorageStats']],
  stages: [['stage-outcomes'], ['save-impact'], ['stage-issues'], ['canvas-delivery'], ['canvas-delivery-stages'], ['delivery-flow-integration'], ['similar-failures'], ['stage-credentials'], ['stage-runners'], ['stage-runtime'], ['stage-templates']],
};

/** Single client crosswalk: every watched collection maps its view and query prefixes. */
export const REALTIME_DATA_TABLE: Record<string, { views: string[]; queryKeys: string[][] }> = {};
function mapCollections(collections: string[], view: string) {
  collections.forEach((collection) => {
    const row = REALTIME_DATA_TABLE[collection] || { views: [], queryKeys: [] };
    row.views = [...new Set([...row.views, view])];
    row.queryKeys = [...new Map([...row.queryKeys, ...(QUERY_KEYS_BY_VIEW[view] || [])].map((key) => [JSON.stringify(key), key])).values()];
    REALTIME_DATA_TABLE[collection] = row;
  });
}
mapCollections(['execution_logs', 'pending_events', 'pending_deliveries', 'delivery_follow_ups'], 'logs');
mapCollections(['execution_logs', 'pending_events', 'pending_deliveries', 'delivery_follow_ups'], 'dashboard');
mapCollections(['scheduled_jobs', 'stage_jobs', 'scheduled_integrations', 'scheduled_job_logs'], 'scheduled-jobs');
mapCollections(['integration_configs', 'event_source_configs', 'inbound_integrations', 'integration_revisions', 'integration_drafts'], 'integrations');
mapCollections(['event_types'], 'event-catalog');
mapCollections(['lookups', 'lookup_types'], 'lookups');
mapCollections(['integration_templates'], 'templates');
mapCollections(['failed_deliveries', 'delivery_failure_health', 'dlq_backlog_health'], 'dlq');
mapCollections(['alert_center_logs', 'alert_channels'], 'alerts');
mapCollections(['audit_logs', 'admin_audit', 'event_audit'], 'audit');
mapCollections(['user_activities'], 'user-activity');
mapCollections(['users', 'roles', 'api_keys', 'organizations', 'org_units'], 'admin');
mapCollections(['ui_config', 'instance_settings', 'instance_settings_history', 'sender_profiles'], 'settings');
mapCollections(['error_logs'], 'system-logs');
mapCollections(['dashboard_analytics_rollups', 'dashboard_analytics_rollup_meta'], 'dashboard');
mapCollections(['stage_jobs'], 'stages');
mapCollections(['log_export_jobs'], 'logs');
mapCollections(['event_audit_export_jobs', 'admin_audit_export_jobs'], 'audit');
mapCollections(['alert_center_export_jobs'], 'alerts');
mapCollections(['system_log_export_jobs'], 'system-logs');
mapCollections(['ops_recovery_jobs'], 'logs');
mapCollections(['operations', 'integration_hold_release_jobs'], 'operations');
// Exports are background operations too: their own job collections refresh the activity list.
mapCollections(['log_export_jobs', 'event_audit_export_jobs', 'admin_audit_export_jobs', 'alert_center_export_jobs', 'system_log_export_jobs'], 'operations');
mapCollections(['execution_logs', 'pending_events', 'pending_deliveries', 'scheduled_jobs', 'stage_jobs', 'event_source_configs', 'integration_configs', 'failed_deliveries', 'ops_recovery_jobs'], 'system-status');

// Derived exports keep callers/tests declarative while the crosswalk above remains authoritative.
export const REALTIME_QUERY_KEYS = QUERY_KEYS_BY_VIEW;
export const REALTIME_COLLECTION_VIEWS = Object.fromEntries(Object.entries(REALTIME_DATA_TABLE).map(([collection, row]) => [collection, row.views]));

function invalidateViews(queryClient: ReturnType<typeof useQueryClient>, view: string, collection?: string) {
  const mappedKeys = collection
    ? (REALTIME_DATA_TABLE[collection]?.queryKeys || QUERY_KEYS_BY_VIEW[view] || [])
    : view === 'all' || view === 'unknown'
      ? Object.values(QUERY_KEYS_BY_VIEW).flat()
      : QUERY_KEYS_BY_VIEW[view] || [];
  queueRefresh(queryClient, mappedKeys);
}

function retryLater(queryClient: ReturnType<typeof useQueryClient>, activeRun: number) {
  setState(hasConnected ? 'lost' : 'connecting');
  const delay = Math.min(30_000, 500 * (2 ** Math.min(attempt++, 6)));
  timer = setTimeout(() => { void connect(queryClient, activeRun); }, delay);
}

async function connect(queryClient: ReturnType<typeof useQueryClient>, activeRun: number) {
  try {
    const { ticket } = await createRealtimeTicket();
    if (activeRun !== runId) return;
    const next = new EventSource(getRealtimeStreamUrl(ticket, lastEventId), { withCredentials: true });
    source = next;
    next.onopen = () => {
      if (activeRun !== runId) return next.close();
      attempt = 0;
      const isReopen = hasConnected;
      hasConnected = true;
      setState('connected');
      // Catch up after reconnects, including when the server restarted and its
      // in-memory SSE replay IDs were reset while this browser was offline.
      if (isReopen) invalidateViews(queryClient, 'all');
    };
    next.addEventListener('invalidate', (rawEvent) => {
      if (activeRun !== runId) return;
      const event = rawEvent as MessageEvent<string>;
      if (event.lastEventId) lastEventId = event.lastEventId;
      let view = 'all';
      let collection: string | undefined;
      try { const payload = JSON.parse(event.data); view = payload.view || 'all'; collection = payload.collection; } catch { /* invalidate all on an unknown frame */ }
      invalidateViews(queryClient, view, collection);
      publishRealtimeEvent({ view, collection, connected: true });
    });
    next.onerror = () => {
      if (activeRun !== runId) return next.close();
      next.close();
      source = null;
      retryLater(queryClient, activeRun);
    };
  } catch (error) {
    if (activeRun !== runId) return;
    // 404: live updates are switched off on this server, so asking again changes nothing.
    if ((error as { statusCode?: number } | null)?.statusCode === 404) setState('off');
    else retryLater(queryClient, activeRun);
  }
}

/** Mount once under AuthProvider and TenantProvider to own the shared stream. */
export function useRealtimeInvalidation() {
  const { token, isAuthenticated } = useAuth();
  const { orgId } = useTenant();
  const queryClient = useQueryClient();
  const requiresRealtime = isAuthenticated && Boolean(token) && orgId > 0 && typeof EventSource !== 'undefined';
  // No polling while the stream is down: nothing refetches in the background (no intervals, no refetch on focus or
  // network reconnect). Pages still load when someone opens them and saves still go through, so a blocked or
  // switched-off stream makes the console stop being live, never empty.

  useEffect(() => {
    runId += 1;
    const currentRun = runId;
    closeCurrent();
    dropPendingRefresh();
    lastFlushAt = 0;
    attempt = 0;
    hasConnected = false;
    lastEventId = '';
    if (requiresRealtime) {
      setState('connecting');
      void connect(queryClient, currentRun);
    }
    return () => {
      runId += 1;
      closeCurrent();
      dropPendingRefresh();
    };
  }, [isAuthenticated, token, orgId, queryClient, requiresRealtime]);
}

export function useRealtimeState(): RealtimeState {
  return useSyncExternalStore(subscribe, () => state, () => 'idle' as const);
}
