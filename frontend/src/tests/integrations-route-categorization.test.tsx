import React from 'react';
import { MessageOverview } from '../features/dashboard/MessageOverview';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from 'antd';
import { ThemeProvider } from '../app/theme-provider';

// Regression test: the Outbound Integrations tab filtered with `direction !== 'INBOUND'`,
// which let SCHEDULED/SCRIPT_JOB records (e.g. "Nova Daily Sync Report") leak into a tab meant
// only for real-time event-triggered deliveries — duplicating them with the dedicated
// Scheduled Jobs tab, inflating the "total" count, and rendering broken empty Event/Method
// tags for a record type that has neither. Fixed to filter with `direction === 'OUTBOUND'`.
// Also covers the related crash-risk fix: `item.eventType.toLowerCase()` (no optional
// chaining) in the search-query filter would throw for any outbound record with no eventType
// the moment a user typed into the search box — fixed to `item.eventType?.toLowerCase()`.

vi.mock('../utils/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/navigation')>()),
  useNavigateWithParams: () => vi.fn(),
}));

vi.mock('../app/auth-context', () => ({
  useAuth: () => ({ user: { role: 'ORG_ADMIN' } }),
}));

vi.mock('../components/common/PageHeader', () => ({
  PageHeader: ({ title }: { title: string }) => <div>{title}</div>,
}));


const mockApi = {
  getIntegrations: vi.fn(),
  getIntegrationHealth: vi.fn().mockResolvedValue([]),
  deleteIntegration: vi.fn(),
  toggleIntegration: vi.fn(),
};

vi.mock('../services/api', () => mockApi);

describe('Outbound Integrations tab — categorization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getIntegrations.mockResolvedValue([
      {
        id: 'out-1',
        name: 'CleverTap - Advance Created',
        direction: 'OUTBOUND',
        eventType: 'ADVANCE_CREATED',
        httpMethod: 'POST',
        isActive: true,
        provider: 'CleverTap',
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'sched-1',
        name: 'Nova Daily Sync Report',
        direction: 'SCHEDULED',
        isActive: true,
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'out-2',
        name: 'Legacy Webhook (no eventType)',
        direction: 'OUTBOUND',
        // Deliberately no eventType — this is what crashed the old
        // `item.eventType.toLowerCase()` search-filter code without optional chaining,
        // the moment a user typed anything into the search box.
        isActive: true,
        updatedAt: new Date().toISOString(),
      },
    ]);
  });

  const renderRoute = async (client?: QueryClient) => {
    const { IntegrationsRoute } = await import('../features/integrations/routes/IntegrationsRoute');
    const qc = client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });

    return render(
      <ThemeProvider>
        <QueryClientProvider client={qc}>
          <App>
            <MemoryRouter>
              <IntegrationsRoute />
            </MemoryRouter>
          </App>
        </QueryClientProvider>
      </ThemeProvider>
    );
  };

  const records = ['Atlas', 'Birch', 'Clover', 'Dawn', 'Elm', 'Frost'].map((name) => ({
    id: name.toLowerCase(),
    name,
    direction: 'OUTBOUND',
    eventType: 'VISIT_CLOSED',
    provider: 'CRM',
    isActive: name !== 'Birch',
    updatedAt: new Date().toISOString(),
  }));
  const health = [
    { integrationId: 'atlas', status: 'ok', attempts24h: 96, failures24h: 0 },
    { integrationId: 'birch', status: 'failing', attempts24h: 4, failures24h: 4 },
    { integrationId: 'clover', status: 'silent', silenceHours: 52, attempts24h: 0, failures24h: 0 },
    { integrationId: 'elm', status: 'failing', attempts24h: 5, failures24h: 3 },
    { integrationId: 'frost', status: 'auth-broken', attempts24h: 1, failures24h: 1,
      reason: 'The last attempt was refused with HTTP 401.', lastAttemptAt: '2026-12-17T09:12:00Z' },
  ];
  const findRow = async (name: string) => (await screen.findByRole('link', { name })).closest<HTMLElement>('[role="row"]')!;
  const order = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('link')[0].textContent);

  it('has one header and one compact row per integration with hover text and event tags', async () => {
    mockApi.getIntegrations.mockResolvedValue(records);
    mockApi.getIntegrationHealth.mockResolvedValue(health);
    await renderRoute();
    const table = within(await screen.findByRole('table', { name: 'Integrations' }));
    expect(table.getAllByRole('columnheader').map(cell => cell.textContent).filter(Boolean))
      .toEqual(['Name', 'What it does', 'State', 'Last 24 h', 'Last change', 'Status']);
    expect(table.getAllByRole('row')).toHaveLength(records.length + 1);
    const row = within(await findRow('Atlas'));
    expect(row.getByText('VISIT_CLOSED')).toBeVisible();
    // Two lines at most (one line was unreadable at laptop width); the full text is on hover.
    const purpose = row.getByTitle('When a visit closes, send to CRM.');
    expect(purpose).toHaveStyle({ overflow: 'hidden' });
    expect(purpose.getAttribute('style')).toContain('line-clamp: 2');
    expect(row.getByTitle('Atlas')).toBeVisible();
    expect(row.getByRole('switch', {name: 'Pause Atlas'})).toBeChecked();
  });

  it.each([
    ['Atlas', 'Working'],
    ['Birch', 'Inactive'],
    ['Clover', 'Quiet'],
    ['Dawn', 'No activity in 7 days'],
    ['Elm', 'Failing'],
    ['Frost', 'Failing'],
  ])('shows %s as %s with a state dot', async (name, state) => {
    mockApi.getIntegrations.mockResolvedValue(records);
    mockApi.getIntegrationHealth.mockResolvedValue(health);
    await renderRoute();
    const row = await findRow(name);
    expect(await within(row).findByText(state)).toBeInTheDocument();
    expect(row.querySelector('.status-badge__dot')).toBeInTheDocument();
  });

  it('shows Health unavailable after a failed refresh even with cached health', async () => {
    mockApi.getIntegrations.mockResolvedValue(records.slice(0, 1));
    mockApi.getIntegrationHealth.mockResolvedValueOnce(health).mockRejectedValueOnce(new Error('Offline'));
    await renderRoute();
    await screen.findByText('Working');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh outbound integrations' }));
    expect(await screen.findByText('Health unavailable')).toBeInTheDocument();
    expect(screen.queryByText('Working')).not.toBeInTheDocument();
  });

  it('sorts problems first then by name and keeps rows in place during interaction', async () => {
    mockApi.getIntegrations.mockResolvedValue([...records].reverse());
    mockApi.getIntegrationHealth.mockResolvedValue(health);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await renderRoute(client);
    await screen.findByText('Problems first, then by name');
    await screen.findByText('Working');
    const expected = ['Clover', 'Elm', 'Frost', 'Atlas', 'Birch', 'Dawn'];
    expect(order()).toEqual(expected);
    fireEvent.focus(screen.getByRole('link', { name: 'Atlas' }));
    client.setQueryData(['integration-health'], []);
    await waitFor(() => expect(screen.queryByText('Working')).not.toBeInTheDocument());
    expect(order()).toEqual(expected);
  });

  it('flags the same below-threshold failures on Overview and the integrations list', async () => {
    const [record] = records;
    const contributor = { id: record.id, name: record.name, scheduled: false, total: 19, failed: 3, version: 'v1' };
    mockApi.getIntegrations.mockResolvedValue([record]);
    mockApi.getIntegrationHealth.mockResolvedValue([
      { integrationId: record.id, status: 'ok', attempts24h: contributor.total, failures24h: contributor.failed },
    ]);
    await renderRoute();
    render(
      <ThemeProvider>
        <MessageOverview
          data={{
            contributors: [contributor],
            summary: { total: 19, failed: 3, successful: 16, skipped: 0 },
            timeline: [],
            comparison: { available: false, reason: 'no_data', changes: {} },
            asOf: record.updatedAt,
          }}
          filters={{}}
          navigate={vi.fn()}
          acknowledge={vi.fn()}
        />
      </ThemeProvider>
    );
    expect(screen.getByText('1 integration needs attention')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Atlas 3 failed messages' })).toBeVisible();
    const row = within(await findRow(record.name));
    await row.findByText('19 attempts in 24 h');
    expect(row.getByText('Working · 3 failed').closest('.status-badge')).toHaveClass('status-badge--tone-warning');
    expect(row.queryByText('Working')).toBeNull();
  });

  it('shows the purpose and scoped evidence and puts disable in the actions menu', async () => {
    mockApi.getIntegrations.mockResolvedValue(records);
    mockApi.getIntegrationHealth.mockResolvedValue([{ ...health[0], failures24h: 2 }, ...health.slice(1)]);
    await renderRoute();
    const row = within(await findRow('Atlas'));
    expect(row.getByText('When a visit closes, send to CRM.')).toBeInTheDocument();
    expect(await row.findByText('96 attempts in 24 h')).toBeInTheDocument();
    expect(row.getByRole('link', { name: 'View failures' }).getAttribute('href')).toContain('/logs?integrationId=atlas&status=FAILED');
    const failing = within(await findRow('Elm'));
    expect(failing.getByText('3 failed')).toBeVisible();
    expect(failing.getByRole('link', { name: 'View failures' })).toHaveAttribute('href', expect.stringContaining('integrationId=elm&status=FAILED'));
    expect(screen.getByText(/Partner returned 401/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review authentication' })).toHaveAttribute('href', '/integrations/frost');
    expect(row.getByRole('switch', { name: 'Pause Atlas' })).toBeChecked();
    const trigger = screen.getByRole('button', { name: 'Open actions for Atlas' });
    fireEvent.click(trigger);
    const menu = document.getElementById(trigger.getAttribute('aria-controls') ?? '') as HTMLElement;
    expect(await within(menu).findByRole('menuitem', { name: 'Stop and discard new events' })).toBeInTheDocument();
  });

  it('does not crash when searching while an outbound record has no eventType', async () => {
    await renderRoute();
    await screen.findByText('CleverTap - Advance Created');

    const searchInput = screen.getByPlaceholderText('Search...');
    expect(() => fireEvent.change(searchInput, { target: { value: 'legacy' } })).not.toThrow();

    expect(await screen.findByText('Legacy Webhook (no eventType)')).toBeInTheDocument();
    expect(screen.queryByText('CleverTap - Advance Created')).not.toBeInTheDocument();
  });

  it('excludes SCHEDULED/SCRIPT_JOB records from the outbound table', async () => {
    window.history.replaceState({}, '', '/?orgId=33');
    await renderRoute();

    expect(await screen.findByText('CleverTap - Advance Created')).toBeInTheDocument();
    expect(screen.queryByText('Nova Daily Sync Report')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'CleverTap - Advance Created' })).toHaveAttribute(
      'href',
      '/integrations/out-1?orgId=33'
    );
    expect(document.querySelector('.ant-tag')).not.toBeInTheDocument();
    expect(document.querySelector('.ant-typography')).not.toBeInTheDocument();
    window.history.replaceState({}, '', '/');
  });

  it('counts only real outbound records in the "total" chip, not scheduled jobs', async () => {
    await renderRoute();

    await screen.findByText('CleverTap - Advance Created');
    // 2 OUTBOUND fixtures + 1 SCHEDULED fixture that must not be counted.
    expect(screen.getByText('2 total')).toBeInTheDocument();
    expect(screen.queryByText('3 total')).not.toBeInTheDocument();
  });

  it('shows a retryable shared error state and recovers after a failed load', async () => {
    mockApi.getIntegrations.mockRejectedValueOnce(new Error('Network unavailable')).mockResolvedValueOnce([]);
    await renderRoute();

    expect(await screen.findByText('Failed to load integrations')).toBeInTheDocument();
    expect(screen.getByText('Network unavailable')).toBeInTheDocument();
    expect(document.querySelector('.ant-alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(mockApi.getIntegrations).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('No integrations yet')).toBeInTheDocument();
  });
});

describe('Outbound Integrations tab — watchfulness', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getIntegrations.mockResolvedValue([
      { id: 'out-1', name: 'CleverTap - Advance Created', direction: 'OUTBOUND', eventType: 'ADVANCE_CREATED', isActive: true },
      { id: 'out-2', name: 'Visits to Analytics', direction: 'OUTBOUND', eventType: 'VISIT_COMPLETED', isActive: true },
    ]);
  });

  it('shows how many integrations need attention, naming them in the tooltip', async () => {
    mockApi.getIntegrationHealth.mockResolvedValue([
      {
        integrationId: 'out-2',
        status: 'failing',
        attempts7d: 18,
        failures7d: 11,
        attempts24h: 6,
        failures24h: 5,
        lastAttemptAt: new Date().toISOString(),
        lastSuccessAt: null,
        silenceHours: 0,
        reason: '5 of 6 attempts in the last 24 hours failed.',
      },
      { integrationId: 'out-1', status: 'ok', attempts24h: 5, failures24h: 0, silenceHours: 0, reason: null },
    ]);

    const { IntegrationsRoute } = await import('../features/integrations/routes/IntegrationsRoute');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <ThemeProvider>
        <QueryClientProvider client={qc}>
          <App>
            <MemoryRouter>
              <IntegrationsRoute />
            </MemoryRouter>
          </App>
        </QueryClientProvider>
      </ThemeProvider>
    );

    expect(await screen.findByText('1 need attention')).toBeInTheDocument();
  });

  it('shows no badge when every integration is healthy or unused', async () => {
    mockApi.getIntegrationHealth.mockResolvedValue([
      { integrationId: 'out-1', status: 'ok', attempts24h: 5, failures24h: 0, silenceHours: 0, reason: null },
      { integrationId: 'out-2', status: 'never', attempts24h: 0, failures24h: 0, silenceHours: null, reason: null },
    ]);

    const { IntegrationsRoute } = await import('../features/integrations/routes/IntegrationsRoute');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <ThemeProvider>
        <QueryClientProvider client={qc}>
          <App>
            <MemoryRouter>
              <IntegrationsRoute />
            </MemoryRouter>
          </App>
        </QueryClientProvider>
      </ThemeProvider>
    );

    await screen.findByText('CleverTap - Advance Created');
    expect(screen.queryByText(/need attention/)).not.toBeInTheDocument();
  });
});

describe('Outbound Integrations tab — empty state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getIntegrations.mockResolvedValue([]);
    mockApi.getIntegrationHealth.mockResolvedValue([]);
  });

  const renderRoute = async () => {
    const { IntegrationsRoute } = await import('../features/integrations/routes/IntegrationsRoute');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <ThemeProvider>
        <QueryClientProvider client={qc}>
          <App>
            <MemoryRouter>
              <IntegrationsRoute />
            </MemoryRouter>
          </App>
        </QueryClientProvider>
      </ThemeProvider>
    );
  };

  it('explains an empty list and offers both ways to start one', async () => {
    await renderRoute();

    expect(await screen.findByText('No integrations yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create Integration/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Browse Templates/ })).toBeInTheDocument();
  });
});
