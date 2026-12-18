import { readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from 'antd';
import { ThemeProvider } from '../app/theme-provider';

// Characterisation (issue #14): the Dashboard "vs previous period" trend.
// KNOWN BUG: #21 — the trend compares the first half of the current series with its second
// half, but is labelled "vs previous period". See docs/design/known-delivery-bugs.md.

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
};
vi.mock('../services/api', () => mockApi);

const point = (day: number, total: number) => ({
  timestamp: `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`,
  total,
  successful: total,
  failed: 0,
  skipped: 0,
});

describe('characterisation: Dashboard trend', () => {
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

  it('current: shows a +100.0% change that comes from comparing halves of the same series', async () => {
    await renderRoute();
    // 10,10 then 20,20 -> averages 10 and 20 -> +100%. No earlier window is involved.
    expect((await screen.findAllByText('100.0%')).length).toBeGreaterThan(0);
  });

  it('current: the route labels that change "vs previous period" and builds it from two halves of one series', () => {
    const source = readFileSync(path.resolve(import.meta.dirname, '../features/dashboard/DashboardRoute.tsx'), 'utf8');
    expect(source).toContain('vs previous period');
    expect(source).toContain('const midpoint = Math.floor(series.length / 2);');
    expect(source).toContain('series.slice(0, midpoint)');
  });

  // KNOWN BUG: #21. A real comparison needs the previous equal window, which means a second
  // request for the same granularity over an earlier range. Today only the current window is requested.
  it.fails('should request the previous equal window to compare against', async () => {
    await renderRoute();
    await screen.findAllByText('100.0%');
    const daily = mockApi.getAnalyticsTimeseries.mock.calls.filter((call) => call[1] === 'day');
    const windows = new Set(daily.map((call) => JSON.stringify([call[0], call[5]])));
    expect(windows.size).toBeGreaterThan(1);
  });
});
