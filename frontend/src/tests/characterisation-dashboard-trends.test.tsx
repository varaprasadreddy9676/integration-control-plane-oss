import { readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '@/components/common/controls';
import { ThemeProvider } from '../app/theme-provider';

// First a characterisation test in #14 (the trend compared two halves of the current series and
// called it "vs previous period"); fixed by #21: the server compares equal windows, in percent for
// volumes and points for rates, and the tiles show nothing without a real previous window.

vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ORG_ADMIN' } }) }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 33 }) }));
vi.mock('../components/common/PageHeader', () => ({ PageHeader: ({ title }: { title: string }) => <div>{title}</div> }));

const mockApi = {
  getAllIntegrations: vi.fn(),
  getAnalyticsOverview: vi.fn(),
  getAnalyticsTimeseries: vi.fn(),
  getAnalyticsErrors: vi.fn(),
  getAnalyticsPerformance: vi.fn(),
  getUIConfig: vi.fn(),
  getUIConfigOverride: vi.fn(),
  getIntegrations: vi.fn(),
  getInboundIntegrations: vi.fn(),
  getAllScheduledJobs: vi.fn(),
  getRecentLogs: vi.fn(),
  getEventAuditStats: vi.fn(),
  getDeliveryHealthSummary: vi.fn(),
};
vi.mock('../services/api', () => mockApi);

const point = (day: number, total: number) => ({
  timestamp: `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`,
  total,
  successful: total,
  failed: 0,
  skipped: 0,
});

describe('Dashboard trend', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver', class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    });
    mockApi.getAllIntegrations.mockResolvedValue([{ id: 'out-1', name: 'Outbound Rule', direction: 'OUTBOUND' }]);
    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.getUIConfigOverride.mockResolvedValue({});
    mockApi.getIntegrations.mockResolvedValue([]);
    mockApi.getInboundIntegrations.mockResolvedValue([]);
    mockApi.getAllScheduledJobs.mockResolvedValue([]);
    mockApi.getRecentLogs.mockResolvedValue({ data: [], pagination: { total: 0 } });
    mockApi.getEventAuditStats.mockResolvedValue({});
    mockApi.getDeliveryHealthSummary.mockResolvedValue(null);
    mockApi.getAnalyticsErrors.mockResolvedValue([]);
    mockApi.getAnalyticsPerformance.mockResolvedValue({});
    mockApi.getAnalyticsOverview.mockResolvedValue({
      summary: { total: 60, successful: 60, failed: 0, skipped: 0, retrying: 0, pending: 0, successRate: 99.5 },
    });
    // Four days: 10, 10, 20, 20. Halves average 10 then 20.
    mockApi.getAnalyticsTimeseries.mockResolvedValue({ data: [point(1, 10), point(2, 10), point(3, 20), point(4, 20)] });
  });

  const renderRoute = async () => {
    const { DashboardRoute } = await import('../features/dashboard/DashboardRoute');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <ThemeProvider>
        <QueryClientProvider client={qc}>
          <App>
            <MemoryRouter initialEntries={['/dashboard']}>
              <DashboardRoute />
            </MemoryRouter>
          </App>
        </QueryClientProvider>
      </ThemeProvider>
    );
  };

  const overview = (comparison?: unknown) => ({
    summary: { total: 60, successful: 58, failed: 2, skipped: 0, retrying: 0, pending: 0, successRate: 96.7 },
    ...(comparison ? { comparison } : {}),
  });

  it('a real previous window: volume in percent, success rate in points, and the label', async () => {
    mockApi.getAnalyticsOverview.mockResolvedValue(
      overview({
        available: true,
        reason: null,
        changes: {
          total: { kind: 'percent', value: 20 },
          successRate: { kind: 'points', value: 1.2 },
          failed: { kind: 'percent', value: null },
          skipped: { kind: 'percent', value: 0 },
        },
      })
    );
    await renderRoute();
    expect(await screen.findByText('20.0%')).toBeInTheDocument();
    expect(screen.getByText('1.2 pts')).toBeInTheDocument();
    expect(screen.getByText(/Changes are vs previous period/)).toBeInTheDocument();
  });

  it.each(['no_data', 'incomplete'])('%s: no trend anywhere and the plain note, whatever the series looks like', async (reason) => {
    // The daily series rises 10, 10, 20, 20: the old code showed +100% from it.
    mockApi.getAnalyticsOverview.mockResolvedValue(overview({ available: false, reason, changes: {} }));
    await renderRoute();
    expect(await screen.findByText('No comparison: not enough history')).toBeInTheDocument();
    expect(screen.queryByText('100.0%')).not.toBeInTheDocument();
    expect(screen.queryByText(/vs previous period/)).not.toBeInTheDocument();
  });

  it('a server that sends no comparison gets no trend and no label', async () => {
    mockApi.getAnalyticsOverview.mockResolvedValue(overview());
    await renderRoute();
    await screen.findByText('Success rate');
    expect(screen.queryByText('100.0%')).not.toBeInTheDocument();
    expect(screen.queryByText(/vs previous period/)).not.toBeInTheDocument();
  });

  it('does not build a trend from halves of the current series', () => {
    const source = readFileSync(path.resolve(import.meta.dirname, '../features/dashboard/DashboardRoute.tsx'), 'utf8');
    expect(source).not.toContain('const midpoint = Math.floor(series.length / 2);');
    expect(source).not.toContain('series.slice(0, midpoint)');
  });

  it('keeps live organisation health apart from the filtered range', async () => {
    mockApi.getDeliveryHealthSummary.mockResolvedValue({ status: 'healthy', metrics: { delivery: { successRate24h: 99, failedCount24h: 1, total24h: 100 } } });
    mockApi.getAnalyticsOverview.mockResolvedValue(overview());
    await renderRoute();
    expect(await screen.findByText('Live delivery health · last 24 hours')).toBeInTheDocument();
    expect(screen.getByText(/The range and filters below do not change it/)).toBeInTheDocument();
  });
});
