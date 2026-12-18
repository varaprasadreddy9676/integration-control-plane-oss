import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({ getSystemStatus: vi.fn() }));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'SUPER_ADMIN' } }) }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 7, tenant: { tenantName: 'Northstar' } }) }));
vi.mock('../features/system-status/ServiceStatusStrip', () => ({ ServiceStatusStrip: () => null }));

import { SystemStatusRoute } from '../features/system-status/routes/SystemStatusRoute';

const status = {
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

  it('shows the health drivers and figures on the overview', async () => {
    api.getSystemStatus.mockResolvedValue(status);
    renderRoute();
    expect(await screen.findByText('Health Drivers')).toBeInTheDocument();
    expect(screen.getByText('Warning alerts active')).toBeInTheDocument();
    expect(screen.getByText('Overall Health')).toBeInTheDocument();
    expect(screen.getByText('Deliveries (24h)')).toBeInTheDocument();
    expect(screen.getByText('Viewing: Northstar', { exact: false })).toBeInTheDocument();
  });

  it('lists workers, then alerts and checks, on their own tabs', async () => {
    api.getSystemStatus.mockResolvedValue(status);
    renderRoute();
    fireEvent.click(await screen.findByRole('tab', { name: 'Workers' }));
    expect(await screen.findByText('Delivery worker')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Alerts' }));
    expect(await screen.findByText('Deliveries to the sample partner are failing')).toBeInTheDocument();
    expect(screen.getByText('database')).toBeInTheDocument();
  });

  it('says when the status cannot be loaded', async () => {
    api.getSystemStatus.mockRejectedValue(new Error('Status service unreachable'));
    renderRoute();
    expect(await screen.findByText('Failed to load system status')).toBeInTheDocument();
    expect(screen.getByText('Status service unreachable')).toBeInTheDocument();
  });
});
