import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../app/auth-context';
import { useTenant } from '../app/tenant-context';
import { createRealtimeTicket, getRealtimeStreamUrl } from '../services/api';

let source: EventSource | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let connected = false;
let lastEventId = '';
let attempt = 0;
let runId = 0;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const getSnapshot = () => connected;
const setConnected = (value: boolean) => {
  if (connected === value) return;
  connected = value;
  listeners.forEach((listener) => listener());
};

function closeCurrent() {
  if (timer) clearTimeout(timer);
  timer = null;
  source?.close();
  source = null;
  setConnected(false);
}

export const REALTIME_QUERY_KEYS: Record<string, string[][]> = {
  dashboard: [['analytics-overview'], ['analytics-timeseries'], ['analytics-errors'], ['analytics-performance'], ['event-audit-stats'], ['dashboard-scheduled-jobs'], ['dashboard-scheduled-job-logs'], ['dashboard-recent-logs'], ['dashboard-integrations'], ['dashboard-delivery-health']],
  logs: [['logs'], ['logs-stats-summary'], ['logs-follow-up-stats'], ['headerFailedStats']],
  'scheduled-jobs': [['scheduled-job'], ['scheduled-jobs'], ['scheduled-job-logs'], ['dashboard-scheduled-jobs'], ['dashboard-scheduled-job-logs']],
  integrations: [['integrations'], ['integration'], ['integration-health'], ['integration-history'], ['integration-history-diff'], ['inbound-integrations'], ['inbound-integration'], ['eventSourceConfig'], ['eventSourceColumns'], ['outboundEventTypes']],
  'event-catalog': [['eventTypeCatalog'], ['eventTypes'], ['event-types'], ['eventType'], ['eventSourceConfig']],
  lookups: [['lookups'], ['lookup'], ['lookup-types'], ['lookup-stats']],
  templates: [['templates'], ['template-catalog']],
  dlq: [['failed-deliveries'], ['dlq'], ['logs']],
  alerts: [['alert-center'], ['alert-center-status'], ['alert-center-stats'], ['alert-channels']],
  audit: [['audit-logs'], ['audit-stats'], ['adminAuditLogs'], ['admin-audit-action-types'], ['admin-audit-resource-types']],
  'user-activity': [['activity-events'], ['activity-categories'], ['user-activity-stats']],
  admin: [['adminUsers'], ['roles'], ['api-keys'], ['adminOrgsSummary'], ['adminOrgUnits']],
  settings: [['uiConfig'], ['uiConfigOverride'], ['ui-config'], ['tenant'], ['ui-branding'], ['adminUiConfig'], ['adminSystemConfig']],
  'system-logs': [['system-logs'], ['admin-system-logs']],
  'system-status': [['systemStatus'], ['gatewayHealth']],
  storage: [['adminStorageStats']],
};

export const REALTIME_COLLECTION_VIEWS: Record<string, string[]> = {
  execution_logs: ['logs', 'dashboard'], pending_events: ['logs', 'dashboard'], pending_deliveries: ['logs', 'dashboard'],
  scheduled_jobs: ['scheduled-jobs'], stage_jobs: ['scheduled-jobs'], scheduled_integrations: ['scheduled-jobs'], scheduled_job_logs: ['scheduled-jobs'],
  integration_configs: ['integrations'], event_source_configs: ['integrations'], inbound_integrations: ['integrations'], integration_revisions: ['integrations'],
  failed_deliveries: ['dlq'], alert_center_logs: ['alerts'], alert_channels: ['alerts'], lookups: ['lookups'], integration_templates: ['templates'], event_types: ['event-catalog'], audit_logs: ['audit'], admin_audit: ['audit'], user_activities: ['user-activity'], users: ['admin'], roles: ['admin'], api_keys: ['admin'], organizations: ['admin'], org_units: ['admin'], ui_config: ['settings'], instance_settings: ['settings'], instance_settings_history: ['settings'], error_logs: ['system-logs'],
};

function invalidateViews(queryClient: ReturnType<typeof useQueryClient>, view: string, collection?: string) {
  const views = collection ? (REALTIME_COLLECTION_VIEWS[collection] || [view]) : [view];
  const keys = views.includes('all') || views.includes('unknown') ? Object.values(REALTIME_QUERY_KEYS).flat() : views.flatMap((item) => REALTIME_QUERY_KEYS[item] || []);
  keys.forEach((queryKey) => { void queryClient.invalidateQueries({ queryKey }); });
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
      // Catch up after reconnects, including when the server restarted and its
      // in-memory SSE replay IDs were reset while this browser was offline.
      invalidateViews(queryClient, 'all');
      setConnected(true);
    };
    next.addEventListener('invalidate', (rawEvent) => {
      if (activeRun !== runId) return;
      const event = rawEvent as MessageEvent<string>;
      if (event.lastEventId) lastEventId = event.lastEventId;
      let view = 'all';
      let collection: string | undefined;
      try { const payload = JSON.parse(event.data); view = payload.view || 'all'; collection = payload.collection; } catch { /* invalidate all on an unknown frame */ }
      invalidateViews(queryClient, view, collection);
    });
    next.onerror = () => {
      if (activeRun !== runId) return next.close();
      next.close();
      source = null;
      setConnected(false);
      const delay = Math.min(30_000, 500 * (2 ** Math.min(attempt++, 6)));
      timer = setTimeout(() => { void connect(queryClient, activeRun); }, delay);
    };
  } catch {
    if (activeRun !== runId) return;
    setConnected(false);
    const delay = Math.min(30_000, 500 * (2 ** Math.min(attempt++, 6)));
    timer = setTimeout(() => { void connect(queryClient, activeRun); }, delay);
  }
}

/** Mount once under AuthProvider and TenantProvider to own the shared stream. */
export function useRealtimeInvalidation() {
  const { token, isAuthenticated } = useAuth();
  const { orgId } = useTenant();
  const queryClient = useQueryClient();

  useEffect(() => {
    runId += 1;
    const currentRun = runId;
    closeCurrent();
    attempt = 0;
    lastEventId = '';
    if (isAuthenticated && token && orgId > 0 && typeof EventSource !== 'undefined') {
      void connect(queryClient, currentRun);
    }
    return () => {
      runId += 1;
      closeCurrent();
    };
  }, [isAuthenticated, token, orgId, queryClient]);
}

export function useRealtimeIsConnected() {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
