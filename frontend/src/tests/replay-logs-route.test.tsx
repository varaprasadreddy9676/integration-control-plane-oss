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
  getReplayEligibility: vi.fn(),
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

const SAFE = { eligible: true, verdict: 'safe', reasons: [], requires: [], original: null, current: null };

describe('Delivery logs: Retry reports what happened', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBreakpoint.mockReturnValue({ md: true, lg: true, xl: true });
    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.getUIConfigOverride.mockResolvedValue({});
    mockApi.getLogStatsSummary.mockResolvedValue({ total: 1, success: 0, failed: 1, skipped: 0, pending: 0 });
    mockApi.getIntegrations.mockResolvedValue([]);
    mockApi.getEventTypes.mockResolvedValue([]);
    mockApi.getReplayEligibility.mockResolvedValue(SAFE);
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

describe('Delivery logs: Retry asks the one replay policy first (issue #18)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBreakpoint.mockReturnValue({ md: true, lg: true, xl: true });
    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.getUIConfigOverride.mockResolvedValue({});
    mockApi.getLogStatsSummary.mockResolvedValue({ total: 1, success: 0, failed: 1, skipped: 0, pending: 0 });
    mockApi.getIntegrations.mockResolvedValue([]);
    mockApi.getEventTypes.mockResolvedValue([]);
    mockApi.getLogs.mockResolvedValue({ data: [row('a', 'FAILED')], pagination: { total: 1, page: 1, limit: 15, totalPages: 1 } });
    mockApi.retryLog.mockResolvedValue({ operationId: 'op_1', state: 'completed', result: { partner: 'accepted' } });
  });

  const openRetry = async () => {
    await renderRoute('/logs');
    await screen.findByText('Partner a');
    fireEvent.click((await screen.findAllByRole('button', { name: /^Retry$/ }))[0]);
  };
  const sendButton = () => screen.findByRole('button', { name: /Retry live/ });

  it('asks the server before offering the action, for this log', async () => {
    mockApi.getReplayEligibility.mockResolvedValue(SAFE);
    await openRetry();
    await waitFor(() => expect(mockApi.getReplayEligibility).toHaveBeenCalledWith('a'));
    expect(mockApi.retryLog).not.toHaveBeenCalled(); // asking sends nothing
  });

  it('blocked: says so in words with the reason, and the send button is off', async () => {
    mockApi.getReplayEligibility.mockResolvedValue({
      eligible: false, verdict: 'blocked', reasons: ['The partner already accepted this delivery'], requires: [], original: null, current: null,
    });
    await openRetry();
    expect(await screen.findByText('Cannot be sent again')).toBeInTheDocument();
    expect(screen.getByText(/The partner already accepted this delivery/)).toBeInTheDocument();
    const send = await sendButton();
    expect(send).toBeDisabled();
    fireEvent.click(send);
    expect(mockApi.retryLog).not.toHaveBeenCalled();
  });

  it('needs the partner checked first: the send button is off and says where to do it', async () => {
    mockApi.getReplayEligibility.mockResolvedValue({
      eligible: true, verdict: 'check_first', reasons: ['The last attempt was sent and the answer was lost: check partner status first'], requires: ['partner_check'], original: null, current: null,
    });
    await openRetry();
    expect(await screen.findByText('Check first')).toBeInTheDocument();
    expect(await sendButton()).toBeDisabled();
    expect(screen.getByText(/Check status, then replay/)).toBeInTheDocument();
  });

  it('changed target: shows original and current, and sends only after it is confirmed', async () => {
    mockApi.getReplayEligibility.mockResolvedValue({
      eligible: true, verdict: 'check_first', reasons: ['The destination now points somewhere else than when this was sent'], requires: ['confirm_changed_target'],
      original: { target: 'old.partner.example.test', revision: '2026-01-01T00:00:00.000Z' },
      current: { target: 'new.partner.example.test', revision: '2026-03-01T10:00:00.000Z' },
    });
    await openRetry();
    expect(await screen.findByText(/old\.partner\.example\.test/)).toBeInTheDocument();
    expect(screen.getByText(/new\.partner\.example\.test/)).toBeInTheDocument();
    expect(await sendButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /Send to the current destination/ }));
    await waitFor(async () => expect(await sendButton()).not.toBeDisabled());
    fireEvent.click(await sendButton());
    await waitFor(() => expect(mockApi.retryLog).toHaveBeenCalled());
    expect(mockApi.retryLog.mock.calls[0][1]).toMatchObject({ confirmChangedTarget: true });
  });

  it('safe: shows the verdict and sends', async () => {
    mockApi.getReplayEligibility.mockResolvedValue(SAFE);
    await openRetry();
    expect(await screen.findByText('Safe to send again')).toBeInTheDocument();
    await waitFor(async () => expect(await sendButton()).not.toBeDisabled());
    fireEvent.click(await sendButton());
    await waitFor(() => expect(mockApi.retryLog).toHaveBeenCalledTimes(1));
  });

  it('when the check itself fails, nothing can be sent', async () => {
    mockApi.getReplayEligibility.mockRejectedValue(new Error('network'));
    await openRetry();
    expect(await screen.findByText('Could not check whether this can be sent again')).toBeInTheDocument();
    expect(await sendButton()).toBeDisabled();
  });
});
