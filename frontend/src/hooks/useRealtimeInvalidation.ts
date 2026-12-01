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

function invalidateViews(queryClient: ReturnType<typeof useQueryClient>, view: string) {
  const prefixes: Record<string, string[][]> = {
    dashboard: [
      ['analytics-overview'], ['analytics-timeseries'], ['analytics-errors'], ['analytics-performance'],
      ['event-audit-stats'], ['dashboard-scheduled-jobs'], ['dashboard-scheduled-job-logs'], ['dashboard-recent-logs'],
    ],
    logs: [['logs'], ['logs-stats-summary'], ['logs-follow-up-stats'], ['headerFailedStats']],
    'scheduled-jobs': [['scheduled-job'], ['scheduled-jobs'], ['scheduled-job-logs'], ['dashboard-scheduled-jobs'], ['dashboard-scheduled-job-logs']],
    'system-status': [['systemStatus']],
    storage: [['adminStorageStats']],
  };
  const keys = prefixes[view] || Object.values(prefixes).flat();
  keys.forEach((queryKey) => { void queryClient.invalidateQueries({ queryKey }); });
  void queryClient.invalidateQueries({ queryKey: ['gatewayHealth'] });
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
      try { view = JSON.parse(event.data).view || 'all'; } catch { /* invalidate all on an unknown frame */ }
      invalidateViews(queryClient, view);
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

const SAFETY_POLL_MS = 300_000;

/**
 * Keep the established polling cadence until SSE has opened successfully. While
 * the stream is healthy, polling drops to a slow safety pass so a silently
 * stalled stream cannot leave a view stale. A disabled poll stays disabled.
 */
export function useRealtimeInterval<T>(fallback: T): T | number {
  const isConnected = useSyncExternalStore(subscribe, getSnapshot, () => false);
  if (!isConnected) return fallback;
  return fallback === false || fallback === 0 || fallback === undefined || fallback === null ? false as unknown as T : SAFETY_POLL_MS;
}

export function useRealtimeIsConnected() {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
