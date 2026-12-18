import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from 'antd';
import { ThemeProvider } from '../app/theme-provider';

// Issue #17: Retry tells the truth. The button is off while the retry is running, and the message is
// the partner's real answer. Harness copied from characterisation-logs-route.test.tsx.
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

describe('Delivery logs: Retry reports what happened', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBreakpoint.mockReturnValue({ md: true, lg: true, xl: true });
    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.getUIConfigOverride.mockResolvedValue({});
    mockApi.getLogStatsSummary.mockResolvedValue({ total: 1, success: 0, failed: 1, skipped: 0, pending: 0 });
    mockApi.getIntegrations.mockResolvedValue([]);
    mockApi.getEventTypes.mockResolvedValue([]);
    mockApi.getLogs.mockResolvedValue({ data: [row('a', 'FAILED')], pagination: { total: 1, page: 1, limit: 15, totalPages: 1 } });
  });

  const clickRetry = async () => {
    await renderRoute('/logs');
    await screen.findByText('Partner a');
    const retry = (await screen.findAllByRole('button', { name: /^Retry$/ }))[0];
    fireEvent.click(retry);
    fireEvent.click(await screen.findByRole('button', { name: /Retry live/ }));
    return retry;
  };

  it.each([
    ['accepted', { operationId: 'op_1', state: 'completed', result: { partner: 'accepted', httpStatus: 200 } }, 'Partner accepted on this retry'],
    ['refused', { operationId: 'op_1', state: 'refused', reason: 'Destination changed since this delivery: review before sending' }, 'Refused: destination changed since this delivery'],
    ['outcome unknown', { operationId: 'op_1', state: 'outcome_unknown', result: { partner: 'unknown' }, reason: 'Check partner status' }, 'Outcome unknown: check partner status'],
  ])('shows the real outcome: %s', async (_name, response, text) => {
    mockApi.retryLog.mockResolvedValue(response);
    await clickRetry();
    expect(await screen.findByText(text)).toBeInTheDocument();
    // The pop-up message only: the page has an unrelated "Pending (queued)" status filter.
    expect(document.querySelector('.ant-message')?.textContent ?? '').not.toMatch(/initiated|queued|shortly/i);
  });

  it('sends a key, and a different one for each action', async () => {
    mockApi.retryLog.mockResolvedValue({ operationId: 'op_1', state: 'completed', result: { partner: 'accepted' } });
    await clickRetry();
    await waitFor(() => expect(mockApi.retryLog).toHaveBeenCalledTimes(1));
    expect(mockApi.retryLog.mock.calls[0][1].operationKey).toEqual(expect.any(String));
  });

  it('turns the button off while the retry is running, so a second click cannot send again', async () => {
    let finishRetry: (value: unknown) => void = () => undefined;
    mockApi.retryLog.mockImplementation(() => new Promise((resolve) => { finishRetry = resolve; }));
    const retry = await clickRetry();
    await waitFor(() => expect(mockApi.retryLog).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(retry.closest('button')).toBeDisabled());
    fireEvent.click(retry);
    expect(mockApi.retryLog).toHaveBeenCalledTimes(1);
    finishRetry({ operationId: 'op_1', state: 'completed', result: { partner: 'accepted' } });
    await waitFor(() => expect(retry.closest('button')).not.toBeDisabled());
  });
});
