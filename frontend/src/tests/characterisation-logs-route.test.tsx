import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from 'antd';
import { ThemeProvider } from '../app/theme-provider';

// First written as characterisation tests in #14 (they pinned the Pending filter and the export
// label as bugs); issue #20 fixed both, so they now assert the correct behaviour.

const { useBreakpoint, finish } = vi.hoisted(() => ({ useBreakpoint: vi.fn(), finish: vi.fn() }));
vi.mock('../components/common/LegacyAntdControls', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/common/LegacyAntdControls')>();
  return { ...actual, Grid: { ...actual.Grid, useBreakpoint } };
});
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ORG_ADMIN' } }) }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 33 }) }));
vi.mock('../components/common/PageHeader', () => ({
  PageHeader: ({ title, description, actions }: any) => (
    <div>
      <div>{title}</div>
      <div>{description}</div>
      <div>{actions}</div>
    </div>
  ),
}));
vi.mock('../utils/export-progress', () => ({
  createExportProgress: () => ({ onProgress: vi.fn(), finish }),
}));

const mockApi = {
  getUIConfig: vi.fn(),
  getUIConfigOverride: vi.fn(),
  getLogs: vi.fn(),
  getLogStatsSummary: vi.fn(),
  getIntegrations: vi.fn(),
  getEventTypes: vi.fn(),
  retryLog: vi.fn(),
  forceRetryLog: vi.fn(),
  exportLogsToCsv: vi.fn(),
  exportLogsToJson: vi.fn(),
  exportSelectedLogs: vi.fn(),
};
vi.mock('../services/api', () => mockApi);

const row = (id: string, status: string) => ({
  id,
  integrationName: `Partner ${id}`,
  integrationConfigId: `cfg-${id}`,
  eventType: 'ORDER_SHIPPED',
  status,
  responseStatus: 200,
  responseTimeMs: 100,
  attemptCount: 1,
  createdAt: new Date().toISOString(),
});

const renderRoute = async (entry: string) => {
  const { LogsRoute } = await import('../features/logs/routes/LogsRoute');
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <App>
          <MemoryRouter initialEntries={[entry]}>
            <LogsRoute />
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    </ThemeProvider>
  );
};

describe('Delivery logs: filters and exports agree', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBreakpoint.mockReturnValue({ md: true, lg: true, xl: true });
    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.getUIConfigOverride.mockResolvedValue({});
    mockApi.getLogStatsSummary.mockResolvedValue({ total: 4000, success: 3900, failed: 60, skipped: 0, pending: 40 });
    mockApi.getIntegrations.mockResolvedValue([]);
    mockApi.getEventTypes.mockResolvedValue([]);
    mockApi.exportLogsToCsv.mockResolvedValue(undefined);
  });

  // Issue #20 made these true: the status set goes to the server, the server filters before
  // pagination, and the screen shows what it was sent.
  describe('Pending filter', () => {
    const pendingPage = {
      data: [row('a', 'PENDING'), row('c', 'RETRYING')],
      pagination: { total: 40, page: 1, limit: 15, totalPages: 3 },
      unit: 'destination_deliveries',
    };

    it('sends the Pending filter to the server', async () => {
      mockApi.getLogs.mockResolvedValue(pendingPage);
      await renderRoute('/logs?status=PENDING_OR_RETRYING');
      await waitFor(() => expect(mockApi.getLogs).toHaveBeenCalled());
      expect(mockApi.getLogs.mock.calls.at(-1)?.[0].status).toBe('PENDING_OR_RETRYING');
    });

    it('shows exactly the rows the server returned, without filtering the page again', async () => {
      // A row whose status is not Pending is shown if the server returned it: the browser does not second-guess.
      mockApi.getLogs.mockResolvedValue({ ...pendingPage, data: [row('a', 'PENDING'), row('b', 'SUCCESS'), row('c', 'RETRYING')] });
      await renderRoute('/logs?status=PENDING_OR_RETRYING');
      expect(await screen.findByText('Partner a')).toBeInTheDocument();
      expect(screen.getByText('Partner b')).toBeInTheDocument();
      expect(screen.getByText('Partner c')).toBeInTheDocument();
    });

    it('exports with the same filter', async () => {
      mockApi.getLogs.mockResolvedValue(pendingPage);
      mockApi.exportLogsToCsv.mockResolvedValue({ written: 40 });
      await renderRoute('/logs?status=PENDING_OR_RETRYING');
      fireEvent.mouseEnter(await screen.findByRole('button', { name: /Export.*\(40\)/ }));
      fireEvent.click(await screen.findByText('Filtered results (CSV)'));
      await waitFor(() => expect(mockApi.exportLogsToCsv).toHaveBeenCalled());
      expect(mockApi.exportLogsToCsv.mock.calls.at(-1)?.[0].status).toBe('PENDING_OR_RETRYING');
    });
  });

  describe('Export completion label', () => {
    const page = {
      data: [row('a', 'SUCCESS'), row('b', 'SUCCESS'), row('c', 'FAILED')],
      pagination: { total: 4000, page: 1, limit: 3, totalPages: 1334 },
    };

    const exportAll = async () => {
      mockApi.getLogs.mockResolvedValue(page);
      await renderRoute('/logs');
      // The export menu is an antd Dropdown that opens on hover.
      fireEvent.mouseEnter(await screen.findByRole('button', { name: /Export.*\(4,000\)/ }));
      fireEvent.click(await screen.findByText('All logs (CSV)'));
      await waitFor(() => expect(finish).toHaveBeenCalled());
    };

    it('the export button counts the pagination total the server gave', async () => {
      mockApi.getLogs.mockResolvedValue(page);
      await renderRoute('/logs');
      expect(await screen.findByRole('button', { name: /Export.*\(4,000\)/ })).toBeInTheDocument();
    });

    it('the completion label reports what the server wrote, not the page length', async () => {
      mockApi.exportLogsToCsv.mockResolvedValue({ written: 4000 });
      await exportAll();
      expect(finish).toHaveBeenCalledWith('Downloaded 4,000 logs');
    });

    it('says only "Downloaded" until the server supplies a number', async () => {
      mockApi.exportLogsToCsv.mockResolvedValue({ written: null });
      await exportAll();
      expect(finish).toHaveBeenCalledWith('Downloaded');
    });

    it('does not put a count on the button when the server could not count', async () => {
      mockApi.getLogs.mockResolvedValue({ ...page, pagination: { ...page.pagination, total: 0 }, totalUnknown: true });
      await renderRoute('/logs');
      const button = await screen.findByRole('button', { name: /Export/ });
      expect(button.textContent).not.toMatch(/\d/);
    });
  });
});
