import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { App } from '@/components/common/controls';
import { ThemeProvider } from '../app/theme-provider';

const { useBreakpoint, prefsMock, apiMock } = vi.hoisted(() => ({
  useBreakpoint: vi.fn(),
  prefsMock: {
    fetchWorkspacePreferences: vi.fn(),
    patchWorkspacePreferences: vi.fn(),
    recordWorkspaceRecentlyViewed: vi.fn(),
    deleteWorkspacePreferences: vi.fn(),
  },
  apiMock: {
    getUIConfig: vi.fn(),
    getUIConfigOverride: vi.fn(),
    getLogs: vi.fn(),
    getLogStatsSummary: vi.fn(),
    getDeliveryFollowUpStats: vi.fn(),
    getIntegrations: vi.fn(),
    getEventTypes: vi.fn(),
    getLogById: vi.fn(),
  },
}));

vi.mock('../components/common/controls', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/common/controls')>();
  return { ...actual, Grid: { ...actual.Grid, useBreakpoint } };
});

vi.mock('../app/auth-context', () => ({
  useAuth: () => ({ user: { id: 'user-alpha', role: 'ORG_ADMIN', orgId: 101 }, isAuthenticated: true }),
}));

vi.mock('../app/tenant-context', () => ({
  useTenant: () => ({ orgId: 101, tenant: { orgId: 101, name: 'Test Org' } }),
}));

vi.mock('../services/api', () => apiMock);

vi.mock('../services/workspace-preferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/workspace-preferences')>();
  return {
    ...actual,
    fetchWorkspacePreferences: prefsMock.fetchWorkspacePreferences,
    patchWorkspacePreferences: prefsMock.patchWorkspacePreferences,
    recordWorkspaceRecentlyViewed: prefsMock.recordWorkspaceRecentlyViewed,
    deleteWorkspacePreferences: prefsMock.deleteWorkspacePreferences,
  };
});

vi.mock('../components/common/PageHeader', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

vi.mock('../services/stages-api', () => ({
  getDeliveryStages: vi.fn(async () => ({ states: [], runs: [] })),
}));

describe('LogsRoute workspace preferences integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBreakpoint.mockReturnValue({ md: true, lg: true, xl: true });
    apiMock.getUIConfig.mockResolvedValue({});
    apiMock.getUIConfigOverride.mockResolvedValue({});
    apiMock.getLogStatsSummary.mockResolvedValue({ total: 1, success: 0, failed: 1, skipped: 0, pending: 0 });
    apiMock.getDeliveryFollowUpStats.mockResolvedValue({ total: 0, pending: 0, confirmed: 0 });
    apiMock.getIntegrations.mockResolvedValue([]);
    apiMock.getEventTypes.mockResolvedValue([]);
    const sampleLog = {
      id: 'del-101-1',
      integrationConfigId: 'int-1',
      integrationName: 'Orders webhook',
      eventType: 'ORDER_CREATED',
      direction: 'OUTBOUND',
      status: 'FAILED',
      responseStatus: 502,
      responseTimeMs: 140,
      attemptCount: 1,
      createdAt: '2026-12-18T10:00:00.000Z',
    };
    apiMock.getLogs.mockResolvedValue({
      data: [sampleLog],
      pagination: { total: 1, page: 1, limit: 15, totalPages: 1 },
    });
    apiMock.getLogById.mockResolvedValue(sampleLog);

    prefsMock.fetchWorkspacePreferences.mockResolvedValue({
      filters: { status: 'FAILED' },
      columns: { visibility: { eventType: false }, order: [], widths: {} },
      inspector: { size: 56, section: 'response' },
      recentlyViewed: [],
    });
    prefsMock.patchWorkspacePreferences.mockImplementation(async (_view, patch) => ({
      filters: patch.filters ?? { status: 'FAILED' },
      columns: { visibility: { eventType: false }, order: [], widths: {}, ...patch.columns },
      inspector: { size: 56, section: 'response', ...patch.inspector },
      recentlyViewed: [],
    }));
    prefsMock.recordWorkspaceRecentlyViewed.mockResolvedValue({
      filters: { status: 'FAILED' },
      columns: { visibility: { eventType: false }, order: [], widths: {} },
      inspector: { size: 56, section: 'response' },
      recentlyViewed: [
        {
          id: 'del-101-1',
          type: 'delivery',
          title: 'Orders webhook',
          path: '/logs/del-101-1',
          viewedAt: '2026-12-18T10:00:00.000Z',
        },
      ],
    });
  });

  it('restores compatible filters and column visibility, and records recently viewed deliveries', async () => {
    const { LogsRoute } = await import('../features/logs/routes/LogsRoute');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <ThemeProvider>
        <QueryClientProvider client={qc}>
          <App>
            <MemoryRouter initialEntries={['/logs?orgId=101']}>
              <LogsRoute />
            </MemoryRouter>
          </App>
        </QueryClientProvider>
      </ThemeProvider>
    );

    // Restores compatible filter status=FAILED from saved preferences
    await waitFor(() => {
      expect(apiMock.getLogs).toHaveBeenCalledWith(expect.objectContaining({ status: 'FAILED' }));
    });

    // Column preferences button reflects hidden eventType column
    fireEvent.click(await screen.findByRole('button', { name: 'Columns' }));
    expect(screen.getByRole('checkbox', { name: 'Event' })).not.toBeChecked();

    // Opening a delivery records it in recentlyViewed
    fireEvent.click(await screen.findByRole('button', { name: 'Orders webhook' }));
    await waitFor(() => {
      expect(prefsMock.recordWorkspaceRecentlyViewed).toHaveBeenCalledWith(
        'logs',
        expect.objectContaining({
          id: 'del-101-1',
          type: 'delivery',
          title: 'Orders webhook',
          path: '/logs/del-101-1',
        }),
        { userId: 'user-alpha', orgId: 101 }
      );
    });
  });
});
