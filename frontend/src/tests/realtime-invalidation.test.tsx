import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { REALTIME_COLLECTION_VIEWS, REALTIME_QUERY_KEYS, useRealtimeInvalidation } from '../hooks/useRealtimeInvalidation';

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
  });

  it.each(Object.entries(REALTIME_COLLECTION_VIEWS).flatMap(([collection, views]) => views.map((view) => [collection, view] as const)))(
    'maps %s changes to the %s view query prefixes', (collection, view) => {
      expect(REALTIME_QUERY_KEYS[view]?.length).toBeGreaterThan(0);
      expect(REALTIME_COLLECTION_VIEWS[collection]).toContain(view);
    },
  );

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
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    queryFn.mockClear();
    act(() => source.open());
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    queryFn.mockClear();
    act(() => source.invalidate('integrations', 'integrations', '41'));
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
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
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    expect(queryFn).not.toHaveBeenCalled();
    act(() => FakeEventSource.instances[1].open());
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    unmount();
  });
});
