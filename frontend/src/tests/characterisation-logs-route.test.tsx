import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from 'antd';
import { ThemeProvider } from '../app/theme-provider';

// Characterisation tests (issue #14). They document what the Delivery logs page does TODAY.
// A it.fails(...) asserts the CORRECT behaviour and passes while the bug exists; when the
// fix lands the test starts passing, vitest reports it, and the marker must be removed.
// See docs/design/known-delivery-bugs.md.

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

describe('characterisation: Delivery logs', () => {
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

  describe('Pending filter (LogsRoute.tsx ~623 and ~902)', () => {
    // Page 1 of 40 matches' pages: the server returns an unfiltered page because the
    // special status is not sent; the page is then filtered in the browser.
    const unfilteredPage = {
      data: [row('a', 'PENDING'), row('b', 'SUCCESS'), row('c', 'RETRYING'), row('d', 'FAILED')],
      pagination: { total: 4000, page: 1, limit: 15, totalPages: 267 },
    };

    it('current: the Pending filter is not sent to the server', async () => {
      mockApi.getLogs.mockResolvedValue(unfilteredPage);
      await renderRoute('/logs?status=PENDING_OR_RETRYING');
      await waitFor(() => expect(mockApi.getLogs).toHaveBeenCalled());
      expect(mockApi.getLogs.mock.calls.at(-1)?.[0].status).toBeUndefined();
    });

    it('current: only the loaded page is filtered in the browser, so other pages are invisible', async () => {
      mockApi.getLogs.mockResolvedValue(unfilteredPage);
      await renderRoute('/logs?status=PENDING_OR_RETRYING');
      expect(await screen.findByText('Partner a')).toBeInTheDocument();
      expect(screen.getByText('Partner c')).toBeInTheDocument();
      expect(screen.queryByText('Partner b')).not.toBeInTheDocument();
      expect(screen.queryByText('Partner d')).not.toBeInTheDocument();
    });

    // KNOWN BUG: #20 (filters, counts and exports agree). The filter should reach the server
    // so matches on page 3 are found, not hidden by a client-side filter of page 1.
    it.fails('should send the pending filter to the server', async () => {
      mockApi.getLogs.mockResolvedValue(unfilteredPage);
      await renderRoute('/logs?status=PENDING_OR_RETRYING');
      await waitFor(() => expect(mockApi.getLogs).toHaveBeenCalled());
      expect(mockApi.getLogs.mock.calls.at(-1)?.[0].status).toBeDefined();
    });
  });

  describe('Export completion label (LogsRoute.tsx handleExport / performExport)', () => {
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

    it('current: the export button counts the pagination total', async () => {
      mockApi.getLogs.mockResolvedValue(page);
      await renderRoute('/logs');
      expect(await screen.findByRole('button', { name: /Export.*\(4,000\)/ })).toBeInTheDocument();
    });

    it('current: the completion label reports the loaded page length (3), not what the server wrote', async () => {
      await exportAll();
      expect(finish).toHaveBeenCalledWith('Exported 3 log(s)');
    });

    // KNOWN BUG: #20. The server wrote 4,000 rows; the label should say so (or give no number).
    it.fails('should report the number of rows the export wrote', async () => {
      await exportAll();
      expect(finish).toHaveBeenCalledWith('Exported 4000 log(s)');
    });
  });
});
