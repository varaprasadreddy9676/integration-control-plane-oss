import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { App, message } from '@/components/common/controls';

const tenantState = vi.hoisted(() => ({ orgId: 33 }));

vi.mock('../app/tenant-context', () => ({
  useTenant: () => ({ orgId: tenantState.orgId }),
}));

const mockApi = {
  acknowledgeOverviewIncident: vi.fn(),
  getAnalyticsOverview: vi.fn(),
  getAnalyticsTimeseries: vi.fn(),
  getAnalyticsErrors: vi.fn(),
  getAnalyticsPerformance: vi.fn(),
  getEventAuditStats: vi.fn(),
  getUIConfig: vi.fn(),
  getUIConfigOverride: vi.fn(),
  sendDashboardEmail: vi.fn(),
  getAllIntegrations: vi.fn(),
  getAllScheduledJobs: vi.fn(),
  getLogs: vi.fn(),
  getScheduledJobLogs: vi.fn(),
  getDeliveryHealthSummary: vi.fn(),
};

vi.mock('../services/api', () => mockApi);

const navigateMock = vi.hoisted(() => vi.fn());
vi.mock('../utils/navigation', () => ({
  useNavigateWithParams: () => navigateMock,
}));

const signInAs = (role: string) =>
  localStorage.setItem('integration_gateway_user', JSON.stringify({ id: 'u1', email: 'u@example.com', role }));

vi.mock('../features/dashboard/hooks/useDashboardExport', () => ({
  useDashboardExport: () => ({
    exportDashboard: vi.fn(),
    isExporting: false,
  }),
}));

vi.mock('../design-system/utils', async () => ({
  // Real cssVar rather than a stub: it is a flat map of CSS custom property
  // strings, so using the actual one keeps the mock from drifting every time a
  // component reaches for another token.
  cssVar: (await import('../design-system/utils/cssVar')).cssVar,
  useDesignTokens: () => ({
    themeColors: {
      text: { primary: '#1c2128' },
      primary: { default: '#2563eb' },
      success: { text: '#16a34a' },
      warning: { text: '#ca8a04' },
      info: { text: '#0891b2' },
      error: { text: '#dc2626' },
    },
    spacing: {
      2: '8px',
      3: '12px',
      4: '16px',
    },
  }),
}));

vi.mock('../features/dashboard/components', () => ({
  DashboardHeader: ({ onRefresh, exportMenuItems, children }: { onRefresh: () => void; exportMenuItems: any[]; children: React.ReactNode }) => (
    <>
      <button onClick={onRefresh}>Refresh</button>
      {exportMenuItems.filter((item) => item.label).map((item) => <button key={item.key} onClick={item.onClick}>{item.label}</button>)}
      {children}
    </>
  ),
  DashboardToolbar: ({
    statusText,
    setDirection,
  }: {
    statusText?: string;
    setDirection?: (value: string) => void;
  }) => (
    <div>
      <div>{statusText}</div>
      {/* Direction is a filter; the stub exposes it the way the real toolbar does. */}
      <button onClick={() => setDirection?.('INBOUND')}>Inbound</button>
      <button onClick={() => setDirection?.('SCHEDULED')}>Scheduled</button>
    </div>
  ),
  DashboardKpiSection: () => <div>KPI</div>,
  DashboardDetailsTabs: ({
    activeKey,
    onChange,
    items,
  }: {
    activeKey: string;
    onChange: (key: string) => void;
    items: Array<{ key: string; label: string }>;
  }) => (
    <div>
      <div>Active: {activeKey}</div>
      {items.map((item) => (
        <button key={item.key} onClick={() => onChange(item.key)}>
          {item.label}
        </button>
      ))}
    </div>
  ),
  DashboardOverviewTab: () => <div>Overview Tab</div>,
  DashboardErrorsTab: () => <div>Errors Tab</div>,
  DashboardLatencyTab: () => <div>Latency Tab</div>,
  DashboardDeliveriesTab: () => <div>Deliveries Tab</div>,
  DashboardLogsTab: () => <div>Logs Tab</div>,
  DashboardOutboundTab: () => <div>Outbound Tab</div>,
  DashboardInboundTab: () => <div>Inbound Tab</div>,
  DashboardScheduledTab: () => <div>Scheduled Tab</div>,
  GettingStartedCard: () => <div>Get started</div>,
}));

describe('DashboardRoute query gating', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tenantState.orgId = 33;
    signInAs('ORG_ADMIN');

    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.getUIConfigOverride.mockResolvedValue({});
    // One outbound rule: an org with none at all gets the setup checklist instead of tabs.
    mockApi.getAllIntegrations.mockResolvedValue([{ id: 'out-1', name: 'Outbound Rule', direction: 'OUTBOUND' }]);
    mockApi.getAllScheduledJobs.mockResolvedValue([]);
    mockApi.getAnalyticsOverview.mockResolvedValue({
      summary: { total: 0, successful: 0, failed: 0, skipped: 0, retrying: 0, successRate: 0 },
      performance: { avgResponseTime: 0, p95ResponseTime: 0, totalRequests: 0 },
      eventTypes: {},
      integrationPerformance: [],
    });
    mockApi.getAnalyticsTimeseries.mockResolvedValue({ data: [] });
    mockApi.getAnalyticsErrors.mockResolvedValue({
      summary: { errorCategories: {}, topErrors: [] },
      topErrors: [],
      integrationBreakdown: [],
    });
    mockApi.getAnalyticsPerformance.mockResolvedValue({
      metrics: {},
      distribution: { buckets: [] },
    });
    mockApi.getEventAuditStats.mockResolvedValue({
      totalReceived: 0,
      delivered: 0,
      skipped: 0,
      failed: 0,
      stuck: 0,
    });
    mockApi.getLogs.mockResolvedValue({ data: [] });
    mockApi.getScheduledJobLogs.mockResolvedValue([]);
  });

  const renderRoute = async (address = '/dashboard') => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    });

    const { DashboardRoute } = await import('../features/dashboard/DashboardRoute');

    const dashboard = () => (
      <QueryClientProvider client={queryClient}>
        <App>
          <MemoryRouter initialEntries={[address]}>
            <DashboardRoute />
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );

    const result = render(dashboard());
    return { ...result, dashboard };
  };

  it('refetches visible dashboard data when the selected organization changes', async () => {
    const { rerender, dashboard } = await renderRoute();

    await waitFor(() => {
      expect(mockApi.getAllIntegrations).toHaveBeenCalledTimes(1);
      expect(mockApi.getAnalyticsOverview).toHaveBeenCalledTimes(1);
    });

    tenantState.orgId = 84;
    rerender(dashboard());

    await waitFor(() => {
      expect(mockApi.getAllIntegrations).toHaveBeenCalledTimes(2);
      expect(mockApi.getAnalyticsOverview).toHaveBeenCalledTimes(2);
    });
  });

  it('uses the message population instead of destination totals and shows the real integration name', async () => {
    mockApi.getAllIntegrations.mockResolvedValue([{ id: 'letters', name: 'example.invalid', direction: 'OUTBOUND' }]);
    mockApi.getAnalyticsOverview.mockResolvedValue({
      summary: { total: 3, successful: 2, failed: 1 },
      messages: {
        summary: { total: 1, successful: 1, failed: 1, skipped: 0 },
        contributors: [{ id: 'letters', total: 1, failed: 1, version: 'first', lastFailure: '2026-01-01' }],
        timeline: [],
        asOf: '2026-01-01',
        canAcknowledge: false,
      },
    });
    await renderRoute();
    expect(await screen.findByText('1 integration needs attention')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Messages 1' })).toBeVisible();
    expect(screen.getByText('example.invalid')).toBeVisible();
    expect(screen.queryByText(/KPI|Overview Tab|Acknowledge/)).toBeNull();
    expect(mockApi.getAnalyticsOverview.mock.calls[0][4]).toMatchObject({ messages: true });
  });

  it('loads only overview data on first render', async () => {
    await renderRoute();

    await waitFor(() => {
      expect(mockApi.getAnalyticsOverview).toHaveBeenCalledTimes(1);
    });

    expect(mockApi.getAnalyticsTimeseries).toHaveBeenCalledTimes(2);
    expect(mockApi.getAnalyticsErrors).not.toHaveBeenCalled();
    expect(mockApi.getAnalyticsPerformance).not.toHaveBeenCalled();
    expect(mockApi.getEventAuditStats).not.toHaveBeenCalled();
    expect(mockApi.getLogs).not.toHaveBeenCalled();
    expect(mockApi.getScheduledJobLogs).not.toHaveBeenCalled();
  });

  it('fetches heavy data only when the related tab is opened', async () => {
    await renderRoute();

    await waitFor(() => {
      expect(mockApi.getAnalyticsOverview).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Errors' }));
    await waitFor(() => {
      expect(mockApi.getAnalyticsErrors).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Latency' }));
    await waitFor(() => {
      expect(mockApi.getAnalyticsPerformance).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Deliveries' }));
    await waitFor(() => {
      expect(mockApi.getEventAuditStats).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Recent failures' }));
    await waitFor(() => {
      expect(mockApi.getLogs).toHaveBeenCalledTimes(1);
    });
  });

  it('shows the setup checklist instead of empty charts for an org with no integrations', async () => {
    mockApi.getAllIntegrations.mockResolvedValue([]);
    await renderRoute();

    expect(await screen.findByText('Get started')).toBeInTheDocument();
    expect(screen.queryByText('KPI')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Errors' })).not.toBeInTheDocument();
  });

  it('shows a retry state when the integration inventory fails instead of implying the org is empty', async () => {
    mockApi.getAllIntegrations.mockRejectedValueOnce(new Error('Network unavailable'));
    await renderRoute();

    expect(await screen.findByText('Could not load dashboard configuration')).toBeInTheDocument();
    expect(screen.queryByText('Get started')).not.toBeInTheDocument();

    mockApi.getAllIntegrations.mockResolvedValueOnce([{ id: 'out-1', name: 'Outbound Rule', direction: 'OUTBOUND' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mockApi.getAllIntegrations).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('Active: overview')).toBeInTheDocument());
  });

  it('does not fetch scoped analytics for directions with nothing configured', async () => {
    await renderRoute();

    await waitFor(() => {
      expect(mockApi.getAnalyticsOverview).toHaveBeenCalledTimes(1);
    });

    // Direction is a filter now; it must not mount the performance view by itself.
    fireEvent.click(screen.getByRole('button', { name: 'Inbound' }));
    fireEvent.click(screen.getByRole('button', { name: 'Scheduled' }));

    // The filter changes the scope; the view stays on the overview.
    await waitFor(() => {
      expect(screen.getByText('Active: overview')).toBeInTheDocument();
    });

    expect(mockApi.getAnalyticsOverview).toHaveBeenCalledTimes(1);
    expect(mockApi.getAnalyticsPerformance).not.toHaveBeenCalled();
    expect(mockApi.getAnalyticsErrors).not.toHaveBeenCalled();
    expect(mockApi.getAnalyticsTimeseries).toHaveBeenCalledTimes(2);
    // The integration-options query always loads scheduled jobs to label them.
    expect(mockApi.getAllScheduledJobs).toHaveBeenCalledTimes(1);
  });

  it('shows an informational empty-range banner with working wider-range actions', async () => {
    await renderRoute();

    expect(await screen.findByText('No deliveries today yet')).toBeInTheDocument();
    expect(screen.getByText('Widen the date range to see recent delivery activity.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Last 30 days' }));

    await waitFor(() => {
      expect(mockApi.getAnalyticsOverview).toHaveBeenCalledWith(
        1,
        undefined,
        undefined,
        undefined,
        expect.objectContaining({ startDate: expect.any(String), endDate: expect.any(String) }),
        undefined
      );
    });
    expect(screen.queryByText('No deliveries today yet')).not.toBeInTheDocument();
  });

  it('explains that today starts at midnight when the last 24 hours had deliveries', async () => {
    mockApi.getDeliveryHealthSummary.mockResolvedValue({
      status: 'critical',
      metrics: { delivery: { successRate24h: 66.7, failedCount24h: 5, total24h: 15 } },
    });
    await renderRoute();

    expect(await screen.findByText('No deliveries today yet')).toBeInTheDocument();
    expect(
      await screen.findByText(
        'Today starts at midnight. The last 24 hours had 15 deliveries; widen the range to see them.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Live delivery health · last 24 hours')).toBeInTheDocument();
  });

  it('scopes dashboard analytics to the active tab when integrations exist', async () => {
    mockApi.getAllIntegrations.mockResolvedValue([
      { id: 'out-1', name: 'Outbound Rule', direction: 'OUTBOUND' },
      { id: 'in-1', name: 'Inbound API', direction: 'INBOUND' },
    ]);
    mockApi.getAllScheduledJobs.mockResolvedValue([{ id: 'job-1', name: 'Nightly Sync' }]);

    await renderRoute();

    await waitFor(() => {
      expect(mockApi.getAnalyticsOverview).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Inbound' }));

    await waitFor(() => {
      expect(mockApi.getAnalyticsOverview).toHaveBeenCalledTimes(2);
    });
    // The performance data is fetched by the view that shows it, not by the filter.
    expect(mockApi.getAnalyticsPerformance).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Inbound performance' }));
    await waitFor(() => {
      expect(mockApi.getAnalyticsPerformance).toHaveBeenCalledTimes(1);
    });

    expect(mockApi.getAnalyticsOverview).toHaveBeenLastCalledWith(
      1,
      'INBOUND',
      undefined,
      undefined,
      expect.objectContaining({
        startDate: expect.any(String),
        endDate: expect.any(String),
      }),
      undefined
    );

    fireEvent.click(screen.getByRole('button', { name: 'Scheduled' }));

    await waitFor(() => {
      expect(mockApi.getAnalyticsOverview).toHaveBeenCalledTimes(3);
    });

    expect(mockApi.getAnalyticsOverview).toHaveBeenLastCalledWith(
      1,
      undefined,
      'SCHEDULED',
      undefined,
      expect.objectContaining({
        startDate: expect.any(String),
        endDate: expect.any(String),
      }),
      undefined
    );
  });

  it('opens for a role that may not see scheduled jobs or events, and offers it no email', async () => {
    signInAs('ORG_USER');
    mockApi.getAllScheduledJobs.mockRejectedValue(new Error('Insufficient permissions'));
    await renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Deliveries' }));
    expect(await screen.findByText('Deliveries Tab')).toBeInTheDocument();
    expect(mockApi.getAllScheduledJobs).not.toHaveBeenCalled();
    expect(mockApi.getEventAuditStats).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Send via Email' })).toBeNull();
  });

  it('reads the period from its own address', async () => {
    await renderRoute('/dashboard?days=30');
    await waitFor(() => expect(mockApi.getAnalyticsOverview.mock.calls[0][0]).toBe(30));
  });

  it('shows a failed tab as failed, with a retry, and does not claim a refresh that failed', async () => {
    mockApi.getAnalyticsErrors.mockRejectedValue(new Error('offline'));
    await renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Errors' }));
    expect(await screen.findByText('Could not load this view')).toBeInTheDocument();
    expect(screen.queryByText('Errors Tab')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText(/Some figures could not be refreshed/)).toBeInTheDocument();
    expect(screen.queryByText('Dashboard refreshed')).toBeNull();
    act(() => message.destroy());

    mockApi.getAnalyticsErrors.mockResolvedValue({ summary: {}, topErrors: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Errors Tab')).toBeInTheDocument();
  });

  it('says why an email was not sent and offers no PDF', async () => {
    mockApi.sendDashboardEmail.mockRejectedValue(new Error('No mail account is set up'));
    await renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Send via Email' }));
    expect(screen.queryByText(/PDF attachment/)).toBeNull();
    fireEvent.change(await screen.findByLabelText('Recipient email addresses'), { target: { value: 'a@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Email' }));
    expect(await screen.findByText(/The email was not sent. No mail account is set up/)).toBeInTheDocument();
    expect(mockApi.sendDashboardEmail).toHaveBeenCalledWith({ recipients: ['a@example.com'], days: 1 });
  });

  it('counts each integration once even though the outbound list returns every direction', async () => {
    // The outbound endpoint also returns inbound and scheduled configs, so the
    // same ids arrive from more than one list.
    mockApi.getAllIntegrations.mockResolvedValue([
      { id: 'in-1', name: 'Lookup', direction: 'INBOUND' },
      { id: 'out-1', name: 'Orders', direction: 'OUTBOUND' },
      { id: 'in-1', name: 'Lookup', direction: 'INBOUND' },
      { id: 'job-1', name: 'Sync', direction: 'SCHEDULED' },
    ]);
    mockApi.getAllScheduledJobs.mockResolvedValue([{ _id: 'job-1', name: 'Sync' }]);

    await renderRoute();

    expect(await screen.findByText(/^3 integrations ·/)).toBeInTheDocument();
  });
});
