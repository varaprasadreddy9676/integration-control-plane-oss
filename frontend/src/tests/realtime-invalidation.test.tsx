import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useRealtimeInvalidation, useRealtimeInterval } from '../hooks/useRealtimeInvalidation';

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
  invalidate(view: string, lastEventId: string) {
    this.listeners.get('invalidate')?.({ data: JSON.stringify({ view }), lastEventId } as MessageEvent<string>);
  }
}

describe('shared SSE invalidation', () => {
  afterEach(() => {
    cleanup();
    FakeEventSource.instances = [];
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('keeps polling until SSE opens, then invalidates matching queries and closes on unmount', async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['logs', 11], []);
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result, unmount } = renderHook(() => {
      useRealtimeInvalidation();
      return useRealtimeInterval(5000);
    }, { wrapper });

    expect(result.current).toBe(5000);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0];
    act(() => source.open());
    await waitFor(() => expect(result.current).toBe(300_000));
    act(() => source.invalidate('logs', '41'));
    await waitFor(() => expect(queryClient.getQueryState(['logs', 11])?.isInvalidated).toBe(true));

    unmount();
    expect(source.closed).toBe(true);
  });

  it('reconnects with a fresh ticket and keeps the resume event id', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    const queryClient = new QueryClient();
    queryClient.setQueryData(['logs', 11], []);
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { unmount } = renderHook(() => useRealtimeInvalidation(), { wrapper });
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const first = FakeEventSource.instances[0];
    act(() => {
      first.open();
      first.invalidate('logs', '55');
      queryClient.setQueryData(['logs', 11], []);
      first.onerror?.();
    });
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    expect(FakeEventSource.instances[1].url).toContain('lastEventId=55');
    act(() => FakeEventSource.instances[1].open());
    await vi.waitFor(() => expect(queryClient.getQueryState(['logs', 11])?.isInvalidated).toBe(true));
    unmount();
    vi.useRealTimers();
  });
});
