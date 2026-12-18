import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { createAppQueryClient } from '../app/query-client';
import { TenantProvider, useTenant } from '../app/tenant-context';
import { useWorkspacePreferences } from '../hooks/useWorkspacePreferences';
import { writeSafeConvenience, readSafeConvenience } from '../utils/workspace-storage';
import { sanitizeWorkspaceFilters } from '../services/workspace-preferences';

const authState = {
  user: { id: 'user-alpha', email: 'alpha@example.com', role: 'SUPER_ADMIN' as const },
  token: 'token-alpha',
  isAuthenticated: true,
};

vi.mock('../app/auth-context', () => ({
  useAuth: () => authState,
}));

const serverStore = new Map<string, any>();
const pendingResolvers: Array<() => void> = [];

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  let currentOrg: number | null = null;
  return {
    ...actual,
    setCurrentOrgId: (orgId: number | null) => {
      currentOrg = orgId;
      actual.setCurrentOrgId(orgId);
    },
    getCurrentOrgId: () => currentOrg,
    getTenantInfo: vi.fn(async () => ({ orgId: currentOrg, tenantName: `Org ${currentOrg}` })),
  };
});

vi.mock('../services/workspace-preferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/workspace-preferences')>();
  return {
    ...actual,
    fetchWorkspacePreferences: vi.fn(async (view: string, scope: { userId: string; orgId: number }) => {
      const key = `${scope.userId}:${scope.orgId}:${view}`;
      if (scope.orgId === 202) {
        // Hold Org 202 loading briefly so we can assert old Org 101 data is never shown while loading.
        await new Promise<void>((resolve) => {
          pendingResolvers.push(resolve);
        });
      }
      return (
        serverStore.get(key) ?? {
          filters: {},
          columns: { visibility: {}, order: [], widths: {} },
          inspector: {},
          recentlyViewed: [],
        }
      );
    }),
    saveWorkspacePreferences: vi.fn(async (view: string, patch: any, scope: { userId: string; orgId: number }) => {
      const key = `${scope.userId}:${scope.orgId}:${view}`;
      const existing = serverStore.get(key) ?? {
        filters: {},
        columns: { visibility: {}, order: [], widths: {} },
        inspector: {},
        recentlyViewed: [],
      };
      const next = {
        ...existing,
        ...patch,
      };
      serverStore.set(key, next);
      return next;
    }),
  };
});

const PreferencesProbe = () => {
  const { orgId, setManualOrgId } = useTenant();
  const { preferences, isLoading, updateFilters, updateInspector } = useWorkspacePreferences('logs');

  return (
    <div>
      <div data-testid="org-id">{orgId}</div>
      <div data-testid="user-id">{authState.user.id}</div>
      <div data-testid="prefs-loading">{String(isLoading)}</div>
      <div data-testid="prefs-status">{String(preferences.filters.status ?? 'none')}</div>
      <div data-testid="prefs-inspector-size">{String(preferences.inspector.size ?? 'none')}</div>
      <div data-testid="prefs-recent">{preferences.recentlyViewed.map((r) => r.id).join(',') || 'none'}</div>
      <button onClick={() => updateFilters({ status: 'FAILED' })}>Set failed filter</button>
      <button onClick={() => updateInspector({ size: 62, section: 'response' })}>Set inspector</button>
      <button onClick={() => setManualOrgId(202)}>Switch to org 202</button>
    </div>
  );
};

describe('workspace preferences: two users, two organizations, no leakage', () => {
  beforeEach(() => {
    serverStore.clear();
    pendingResolvers.length = 0;
    localStorage.clear();
    sessionStorage.clear();
    authState.user = { id: 'user-alpha', email: 'alpha@example.com', role: 'SUPER_ADMIN' };
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('never leaks preferences between two users or two organizations and never renders old org data while loading', async () => {
    serverStore.set('user-alpha:101:logs', {
      filters: { status: 'FAILED' },
      columns: { visibility: { eventType: true }, order: ['createdAt', 'status'], widths: { status: 140 } },
      inspector: { size: 62, section: 'response' },
      recentlyViewed: [{ id: 'del-101', type: 'delivery', title: 'Org 101 delivery', path: '/logs/del-101', viewedAt: '2026-12-18T10:00:00.000Z' }],
    });
    serverStore.set('user-alpha:202:logs', {
      filters: { status: 'SUCCESS' },
      columns: { visibility: { eventType: false }, order: ['status', 'createdAt'], widths: { status: 180 } },
      inspector: { size: 45, section: 'request' },
      recentlyViewed: [{ id: 'del-202', type: 'delivery', title: 'Org 202 delivery', path: '/logs/del-202', viewedAt: '2026-12-18T10:05:00.000Z' }],
    });
    serverStore.set('user-beta:101:logs', {
      filters: { status: 'RETRYING' },
      columns: { visibility: {}, order: [], widths: {} },
      inspector: { size: 40, section: 'overview' },
      recentlyViewed: [],
    });

    window.history.replaceState({}, '', '/logs?orgId=101');
    const queryClient = createAppQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });

    const { rerender } = render(
      <BrowserRouter>
        <QueryClientProvider client={queryClient}>
          <TenantProvider>
            <PreferencesProbe />
          </TenantProvider>
        </QueryClientProvider>
      </BrowserRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('prefs-status')).toHaveTextContent('FAILED');
      expect(screen.getByTestId('prefs-inspector-size')).toHaveTextContent('62');
      expect(screen.getByTestId('prefs-recent')).toHaveTextContent('del-101');
    });

    // Switch User Alpha from Org 101 to Org 202
    fireEvent.click(screen.getByRole('button', { name: 'Switch to org 202' }));

    // While Org 202 is loading, Org 101's data MUST NOT be shown under Org 202
    await waitFor(() => {
      expect(screen.getByTestId('org-id')).toHaveTextContent('202');
      expect(screen.getByTestId('prefs-status')).toHaveTextContent('none');
      expect(screen.getByTestId('prefs-inspector-size')).toHaveTextContent('none');
      expect(screen.getByTestId('prefs-recent')).toHaveTextContent('none');
    });

    // Finish loading Org 202
    act(() => {
      while (pendingResolvers.length > 0) pendingResolvers.shift()?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('prefs-status')).toHaveTextContent('SUCCESS');
      expect(screen.getByTestId('prefs-inspector-size')).toHaveTextContent('45');
      expect(screen.getByTestId('prefs-recent')).toHaveTextContent('del-202');
    });

    // Now switch user in Org 101 from User Alpha to User Beta (simulating session switch + navigation to Org 101)
    act(() => {
      window.history.pushState({}, '', '/logs?orgId=101');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    authState.user = { id: 'user-beta', email: 'beta@example.com', role: 'SUPER_ADMIN' };
    rerender(
      <BrowserRouter>
        <QueryClientProvider client={queryClient}>
          <TenantProvider>
            <PreferencesProbe />
          </TenantProvider>
        </QueryClientProvider>
      </BrowserRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('org-id')).toHaveTextContent('101');
      expect(screen.getByTestId('user-id')).toHaveTextContent('user-beta');
      expect(screen.getByTestId('prefs-status')).toHaveTextContent('RETRYING');
      expect(screen.getByTestId('prefs-inspector-size')).toHaveTextContent('40');
      expect(screen.getByTestId('prefs-recent')).toHaveTextContent('none');
    });
  });

  it('refuses secrets, payloads, credentials, and recipient values in localStorage conveniences and strips old IDs', () => {
    writeSafeConvenience('panel-state', {
      openSection: 'overview',
      secret: 'should-be-dropped',
      password: 'password123',
      apiKey: 'ak_12345',
      credentials: { token: 'abc' },
      payload: { body: 'sensitive' },
      recipient: 'alice@example.com',
      phone: '+15550199999',
    });

    const saved = readSafeConvenience<Record<string, unknown>>('panel-state');
    expect(saved).toEqual({ openSection: 'overview' });

    const compatible = sanitizeWorkspaceFilters(
      {
        status: 'FAILED',
        direction: 'OUTBOUND',
        integrationId: '507f1f77bcf86cd799439011',
        jobId: 'job-123',
        logId: 'log-456',
        selected: 'row-1',
        preview: 'true',
        search: 'alice@example.com',
        recipient: 'alice@example.com',
        payload: '{"x":1}',
      },
      { compatibleOnly: true }
    );
    expect(compatible).toEqual({ status: 'FAILED', direction: 'OUTBOUND' });
  });
});
