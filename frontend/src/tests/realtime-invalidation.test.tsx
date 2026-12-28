import { afterEach, describe, expect, it, vi } from 'vitest';
import { onlineManager, QueryClient, QueryClientProvider, useQueries, useQuery } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { REALTIME_COLLECTION_VIEWS, REALTIME_DATA_TABLE, REALTIME_QUERY_KEYS, useRealtimeInvalidation, useRealtimeIsConnected } from '../hooks/useRealtimeInvalidation';

vi.mock('../app/auth-context', () => ({ useAuth: () => ({ token: 'session-token', isAuthenticated: true }) }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 11 }) }));
vi.mock('../services/api', () => ({
  createRealtimeTicket: vi.fn(async () => ({ ticket: 'single-use-ticket', expiresInMs: 30_000 })),
  getRealtimeStreamUrl: vi.fn((ticket: string, lastEventId?: string) => `/stream?ticket=${ticket}&lastEventId=${lastEventId || ''}`),
}));

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  listeners = new Map<string, (event: MessageEvent<string>) => void>();
  closed = false;
  constructor(public url: string) { FakeEventSource.instances.push(this); }
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void) { this.listeners.set(type, listener); }
  close() { this.closed = true; }
  open() { this.onopen?.(); }
  invalidate(view: string, collection: string, lastEventId: string) {
    this.listeners.get('invalidate')?.({ data: JSON.stringify({ view, collection }), lastEventId } as MessageEvent<string>);
  }
}

const wrapperFor = (client: QueryClient) => ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

describe('shared SSE invalidation', () => {
  afterEach(() => {
    cleanup();
    FakeEventSource.instances = [];
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    vi.useRealTimers();
    onlineManager.setOnline(true);
  });

  it.each(Object.entries(REALTIME_COLLECTION_VIEWS).flatMap(([collection, views]) => views.map((view) => [collection, view] as const)))(
    'maps %s changes to the %s view query prefixes', (collection, view) => {
      expect(REALTIME_QUERY_KEYS[view]?.length).toBeGreaterThan(0);
      expect(REALTIME_COLLECTION_VIEWS[collection]).toContain(view);
    },
  );

  it('stores collection, view, and query prefixes in one crosswalk', () => {
    for (const [collection, views] of Object.entries(REALTIME_COLLECTION_VIEWS)) {
      expect(REALTIME_DATA_TABLE[collection]?.views).toEqual(views);
      expect(REALTIME_DATA_TABLE[collection]?.queryKeys.length).toBeGreaterThan(0);
    }
  });

  it('invalidates the mapped active query on a push frame', async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryFn = vi.fn(async () => []);
    const { result } = renderHook(() => {
      useRealtimeInvalidation();
      return useQuery({ queryKey: ['integrations', 11], queryFn });
    }, { wrapper: wrapperFor(queryClient) });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0];
    act(() => source.open());
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    queryFn.mockClear();
    act(() => source.invalidate('integrations', 'integrations', '41'));
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
  });

  it.each(Object.entries(REALTIME_QUERY_KEYS))('refetches active %s queries for its invalidate frame', async (view, keys) => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryFns = keys.map(() => vi.fn(async () => []));
    const { unmount } = renderHook(() => {
      useRealtimeInvalidation();
      useQueries({ queries: keys.map((queryKey, index) => ({ queryKey: [...queryKey, 'crosswalk-test', index], queryFn: queryFns[index] })) });
    }, { wrapper: wrapperFor(queryClient) });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0];
    act(() => source.open());
    await waitFor(() => expect(queryFns.every((fn) => fn.mock.calls.length === 1)).toBe(true));
    queryFns.forEach((fn) => fn.mockClear());
    act(() => source.listeners.get('invalidate')?.({ data: JSON.stringify({ view }), lastEventId: '42' } as MessageEvent<string>));
    await waitFor(() => expect(queryFns.every((fn) => fn.mock.calls.length === 1)).toBe(true));
    unmount();
  });

  it('reloads at most once per window however many changes arrive, and still picks up the last one', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryFn = vi.fn(async () => []);
    const { result, unmount } = renderHook(() => {
      useRealtimeInvalidation();
      return useQuery({ queryKey: ['logs', 11], queryFn });
    }, { wrapper: wrapperFor(queryClient) });
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0];
    act(() => source.open());
    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    queryFn.mockClear();
    // A busy organisation: one delivery a second for a minute, each announced for three views.
    for (let second = 0; second < 60; second += 1) {
      act(() => ['logs', 'dashboard', 'system-status'].forEach((view) => source.invalidate(view, 'execution_logs', `${second}-${view}`)));
      await act(() => vi.advanceTimersByTimeAsync(1_000));
    }
    expect(queryFn.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(queryFn.mock.calls.length).toBeLessThanOrEqual(7);
    queryFn.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(queryFn.mock.calls.length).toBeLessThanOrEqual(1);
    unmount();
  });

  it('reconnects without refreshing while disconnected, then refreshes active queries on reopen', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryFn = vi.fn(async () => []);
    const { result, unmount } = renderHook(() => {
      useRealtimeInvalidation();
      return useQuery({ queryKey: ['integrations', 11], queryFn });
    }, { wrapper: wrapperFor(queryClient) });
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const first = FakeEventSource.instances[0];
    act(() => first.open());
    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    queryFn.mockClear();
    act(() => first.onerror?.());
    expect(result.current.isSuccess).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    expect(queryFn).not.toHaveBeenCalled();
    act(() => FakeEventSource.instances[1].open());
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    unmount();
  });

  it('still loads a page opened while the stream is down, without retrying it in the background', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryFn = vi.fn(async () => []);
    const { result, unmount } = renderHook(() => {
      useRealtimeInvalidation();
      return useQuery({ queryKey: ['integrations', 12], queryFn });
    }, { wrapper: wrapperFor(queryClient) });
    await vi.waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
    act(() => FakeEventSource.instances[0].onerror?.());
    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(queryFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(queryFn).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('shows the single reconnecting status while the stream is disconnected', async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const queryClient = new QueryClient();
    const Status = () => {
      useRealtimeInvalidation();
      return <span role="status">{useRealtimeIsConnected() ? 'Live' : 'Reconnecting…'}</span>;
    };
    render(<Status />, { wrapper: wrapperFor(queryClient) });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0];
    act(() => source.open());
    expect(screen.getByRole('status')).toHaveTextContent('Live');
    act(() => source.onerror?.());
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting…');
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });
});
