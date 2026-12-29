import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';
import { formatDateTimeWithSeconds } from '../utils/format';

const api = vi.hoisted(() => ({ getSystemStatus: vi.fn() }));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'SUPER_ADMIN' } }) }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 7, tenant: { tenantName: 'Northstar' } }) }));
vi.mock('../features/system-status/ServiceStatusStrip', () => ({ ServiceStatusStrip: () => null }));

import { SystemStatusRoute } from '../features/system-status/routes/SystemStatusRoute';

const status = {
  timestamp: '2026-12-28T10:15:30Z',
  scope: 'org',
  overall: { status: 'warning', alertCount: { total: 2 }, summary: { deliveries24h: 120, failed24h: 3, pendingCount: 0, successRate24h: 97.5, p95ResponseTimeMs: 800 } },
  alerts: [{ type: 'DELIVERY_FAILING', severity: 'warning', message: 'Deliveries to the sample partner are failing' }],
  checks: { database: 'healthy', queue: 'warning' },
  workers: { summary: { total: 2, healthy: 1, stopped: 0, stale: 1 }, items: [{ workerName: 'delivery-worker', displayName: 'Delivery worker', status: 'running', lastHeartbeat: new Date().toISOString() }] },
  eventSources: { configuration: { state: 'not_configured', configured: false }, orgAdapters: [], manager: {} },
  senderProfiles: { summary: {}, items: [] },
  traffic: { deliveries: { last5m: 1, last15m: 2, last60m: 3 }, inboundEvents: { last60m: 4, last24h: 5 }, directionMixLast60m: { OUTBOUND: 3 } },
  backlogs: { pendingDeliveries: { queued: 1 }, dlq: {}, scheduledIntegrations: {} },
  logs: { app: { status: 'fresh' }, access: { status: 'stale' } },
  process: { uptime: { formatted: '3d' }, host: {}, memory: { stats: {} } },
  processLifecycle: { current: { status: 'running' }, abruptRestart: { detected: false } },
  scheduledJobs: { summary: { total: 1, active: 1 }, worker: { loadedTasks: 1 }, recentExecutions: [] },
};

describe('system status screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  });

  const renderRoute = () =>
    render(
      <ThemeProvider>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter initialEntries={['/admin/system-status?orgId=7']}><SystemStatusRoute /></MemoryRouter>
        </QueryClientProvider>
      </ThemeProvider>
    );

  it('says in plain sentences what needs attention, with a next step, and when it was checked', async () => {
    api.getSystemStatus.mockResolvedValue(status);
    renderRoute();
    expect(await screen.findByText('What needs attention')).toBeInTheDocument();
    expect(screen.getByText('Some deliveries are failing')).toBeInTheDocument();
    expect(screen.getByText('3 deliveries of 120 failed in the last 24 hours.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open failed deliveries' })).toBeInTheDocument();
    expect(screen.getByText('Some background work is not running')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Technical figures' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Overall')).toBeInTheDocument();
    expect(screen.getByText('Deliveries (24h)')).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`Northstar.*Checked ${formatDateTimeWithSeconds(status.timestamp)}`))).toBeInTheDocument();
  });

  it('lists workers, then alerts and checks, on their own tabs', async () => {
    api.getSystemStatus.mockResolvedValue(status);
    renderRoute();
    fireEvent.click(await screen.findByRole('tab', { name: 'Workers' }));
    expect(await screen.findByText('Delivery worker')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Alerts' }));
    expect((await screen.findAllByText('Deliveries to the sample partner are failing')).length).toBeGreaterThan(0);
    expect(screen.getByText('Database')).toBeInTheDocument();
  });

  it('says when the status cannot be loaded', async () => {
    api.getSystemStatus.mockRejectedValue(new Error('Status service unreachable'));
    renderRoute();
    expect(await screen.findByText('Could not load the system status')).toBeInTheDocument();
    expect(screen.queryByText('No system status data')).not.toBeInTheDocument();
    api.getSystemStatus.mockResolvedValue(status);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('What needs attention')).toBeInTheDocument();
  });

  it.each([
    [{ state: 'not_configured', configured: false }, 'No event source is set up'],
    [{ state: 'configured', configured: true, sourceType: 'mysql' }, 'MySQL polling is set up but not running'],
    [{ state: 'error', configured: true, sourceType: 'kafka', error: { errorMessage: 'Broker unreachable' } }, 'Kafka consumer is set up but could not start'],
  ])('tells an event source that is not set up from one that is not running (%o)', async (configuration, title) => {
    api.getSystemStatus.mockResolvedValue({ ...status, eventSources: { configuration, orgAdapters: [], manager: {} } });
    renderRoute();
    // Only a source that should run and does not is a problem on the overview.
    await screen.findByText('What needs attention');
    expect(screen.queryAllByText(title)).toHaveLength(configuration.configured ? 1 : 0);
    fireEvent.click(screen.getByRole('tab', { name: 'Event sources' }));
    expect((await screen.findAllByText(title)).length).toBeGreaterThan(0);
  });
});
