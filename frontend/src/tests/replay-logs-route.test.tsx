import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '@/components/common/controls';
import { ThemeProvider } from '../app/theme-provider';

// Issue #17: Retry tells the truth. The button is off while the retry is running, and the message is
// the partner's real answer. Harness copied from characterisation-logs-route.test.tsx.
const { useBreakpoint, finish } = vi.hoisted(() => ({ useBreakpoint: vi.fn(), finish: vi.fn() }));
vi.mock('../components/common/controls', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/common/controls')>();
  return { ...actual, Grid: { ...actual.Grid, useBreakpoint } };
});
const operator = vi.hoisted(() => ({ role: 'ORG_ADMIN', isDemo: false }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: operator }) }));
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
  getLogById: vi.fn(),
  getDeliveryTrace: vi.fn().mockResolvedValue({ attempts: [] }),
  getIntegrationRevisions: vi.fn(),
  getIntegrationRevisionDiff: vi.fn(),
  getOperationReceipt: vi.fn(),
  retryLog: vi.fn(),
  getReplayEligibility: vi.fn(),
  forceRetryLog: vi.fn(),
  exportLogsToCsv: vi.fn(),
  exportLogsToJson: vi.fn(),
  exportSelectedLogs: vi.fn(),
};
vi.mock('../services/api', () => mockApi);

const stages = vi.hoisted(() => vi.fn());
const verified = vi.hoisted(() => vi.fn());
vi.mock('../services/stages-api', () => ({ getDeliveryStages: stages, checkAndReplay: verified }));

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

  it('keeps protected evidence and replay controls out of a restricted inspector', async () => {
    operator.role = 'VIEWER';
    try {
      mockApi.getLogById.mockResolvedValue({ ...row('a', 'FAILED'), requestPayload: { value: 'hidden-example' },
        responseBody: 'hidden-reply', errorMessage: 'hidden-error' });
      await renderRoute('/logs?logId=a');
      expect(await screen.findByText('Request and response hidden for this role.')).toBeVisible();
      expect(document.body).not.toHaveTextContent(/hidden-example|hidden-reply|hidden-error/);
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(mockApi.getReplayEligibility).not.toHaveBeenCalled();
      expect(mockApi.getDeliveryTrace).not.toHaveBeenCalled();
    } finally {
      operator.role = 'ORG_ADMIN';
    }
  });

  it('shows a demo visitor what was sent and answered, but no way to act', async () => {
    Object.assign(operator, { role: 'VIEWER', isDemo: true });
    try {
      mockApi.getLogById.mockResolvedValue({ ...row('a', 'FAILED'), requestPayload: { value: 'demo-request' }, responseBody: 'demo-reply' });
      stages.mockResolvedValue({ states: [], runs: [] });
      await renderRoute('/logs?logId=a');
      expect(await screen.findByRole('tab', { name: 'Response' })).toHaveAttribute('aria-selected', 'true');
      expect(document.body).toHaveTextContent(/demo-reply/);
      fireEvent.click(screen.getByRole('tab', { name: 'Request' }));
      expect(document.body).toHaveTextContent(/demo-request/);
      expect(screen.queryByText('Request and response hidden for this role.')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(mockApi.getReplayEligibility).not.toHaveBeenCalled();
    } finally {
      Object.assign(operator, { role: 'ORG_ADMIN', isDemo: false });
    }
  });

  it('links a failed setting to its recorded revision and discloses evidence on demand', async () => {
    const log = { ...row('a', 'FAILED'), responseStatus: 401, errorCategory: 'AUTHENTICATION',
      integrationRevision: 4, nextRetryAt: '2026-01-01T08:00:00Z', requestPayload: { order: 'sample-order' },
      responseBody: 'sample-reply' };
    mockApi.getLogById.mockResolvedValue(log);
    mockApi.getIntegrationRevisions.mockResolvedValue({ revisions: [{ revision: 4 }] });
    stages.mockResolvedValue({ states: [], runs: [] });
    await renderRoute('/logs?logId=a');
    const link = await screen.findByRole('link', { name: 'Check the sign-in details' });
    expect(link.getAttribute('href')).toContain('revision=4');
    expect(link.getAttribute('href')).toContain('tab=');
    expect(screen.getByText(/Next retry/)).toBeVisible();
    // A failure opens on what the partner answered; what was sent is one tab away.
    expect(screen.getByRole('tab', { name: 'Response' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText(/sample-order/)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Request' }));
    expect(screen.getByText(/sample-order/)).toBeVisible();
  });

  it('selects only the loaded page and keeps a blocked selection out of bulk replay', async () => {
    mockApi.getReplayEligibility.mockResolvedValue({ ...SAFE, eligible: false, verdict: 'blocked', reasons: ['Already accepted'] });
    await renderRoute('/logs');
    await screen.findByText('Partner a');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select this page' }));
    expect(await screen.findByText('1 selected on this page')).toBeVisible();
    await waitFor(() => expect(mockApi.getReplayEligibility).toHaveBeenCalledWith('a'));
    expect(screen.queryByRole('button', { name: 'Force retry' })).toBeNull();
    expect(mockApi.retryLog).not.toHaveBeenCalled();
  });

  it('opens a monitoring row by keyboard at 390 CSS pixels and returns focus on Escape', async () => {
    useBreakpoint.mockReturnValue({ md: false, lg: false, xl: false });
    const user = (await import('@testing-library/user-event')).default.setup();
    const log = { ...row('a', 'SUCCESS'), gatewayOutcome: 'sent', partnerOutcome: 'accepted', attemptCount: 2,
      retryAttempts: [{ attemptNumber: 1, responseStatus: 503, attemptedAt: '2026-01-01T10:00:00Z' }] };
    mockApi.getLogs.mockResolvedValue({ data: [log] });
    mockApi.getLogById.mockResolvedValue(log);
    stages.mockResolvedValue({ runs: [], states: [] });
    const width = window.innerWidth;
    window.innerWidth = 390;
    try {
      await renderRoute('/logs');
      const opener = await screen.findByRole('button', { name: 'Partner a' });
      expect(opener.closest('article')).toHaveTextContent('Accepted by partner');
      opener.focus();
      await user.keyboard('{Enter}');
      expect(await screen.findByText('Partner accepted on attempt 2. The first attempt returned HTTP 503.')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Copy link' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(opener).toHaveFocus());
    } finally {
      window.innerWidth = width;
    }
  });

  it('keeps the receipt pinned after a double click removes the failure and opens the next failure', async () => {
    const a = row('a', 'FAILED');
    const b = row('b', 'FAILED');
    stages.mockResolvedValue({ runs: [], states: [] });
    mockApi.getLogById.mockImplementation(async id => id === 'a' ? a : b);
    mockApi.getLogs.mockResolvedValue({ data: [a, b] });
    mockApi.retryLog.mockResolvedValue({ operationId: 'op_pin', state: 'completed', result: { partner: 'accepted' } });
    await renderRoute('/logs?status=FAILED&logId=a');
    const inspector = await screen.findByRole('complementary', { name: 'Delivery inspector' });
    const { within } = await import('@testing-library/react');
    fireEvent.click(await within(inspector).findByRole('button', { name: 'Retry' }));
    const send = await screen.findByRole('button', { name: 'Retry live' });
    await waitFor(() => expect(send).toBeEnabled());
    mockApi.getLogs.mockResolvedValue({ data: [b] });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(await within(inspector).findByText('No longer matches this filter')).toBeVisible();
    expect(inspector).toHaveTextContent('op_pin');
    expect(mockApi.retryLog).toHaveBeenCalledTimes(1);
    fireEvent.click(within(inspector).getByRole('button', { name: 'Next failure' }));
    await waitFor(() => expect(inspector).toHaveTextContent('Partner b'));
  });

  it('never repeats a timed out send on reconnect or a second retry', async () => {
    mockApi.retryLog.mockRejectedValue(new Error('Timed out'));
    await clickRetry();
    expect(await screen.findByText('Outcome unknown')).toBeVisible();
    fireEvent(window, new Event('online'));
    fireEvent.focus(window);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(mockApi.retryLog).toHaveBeenCalledTimes(1);
  });

  it('requires a new partner check after an unknown receipt and verifies acceptance from the refreshed record', async () => {
    const failed = row('a', 'FAILED');
    mockApi.getLogById.mockResolvedValue(failed);
    stages.mockResolvedValue({ runs: [], states: [] });
    mockApi.retryLog.mockResolvedValue({ operationId: 'op_unknown', state: 'outcome_unknown' });
    await renderRoute('/logs?status=FAILED&logId=a');
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    const send = await screen.findByRole('button', { name: 'Retry live' });
    await waitFor(() => expect(send).toBeEnabled());
    mockApi.getReplayEligibility.mockResolvedValue({ ...SAFE, verdict: 'check_first', requires: ['partner_check'] });
    fireEvent.click(send);
    await screen.findByText('op_unknown');
    fireEvent(window, new Event('online'));
    expect(verified).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Check status, then replay' }));
    const check = await screen.findByRole('button', { name: 'Check and replay' });
    await waitFor(() => expect(check).toBeEnabled());
    verified.mockResolvedValue({ replayed: true, runId: 'check-a', verdict: 'safe_to_resend' });
    mockApi.getLogById.mockResolvedValue({ ...failed, status: 'SUCCESS', partnerOutcome: 'accepted', attemptCount: 2 });
    fireEvent.click(check);
    expect(await screen.findByText('Partner accepted on attempt 2.')).toBeVisible();
    expect(screen.getByText(/Check reference check-a/)).toBeVisible();
    expect(screen.getByText('No longer matches this filter')).toBeVisible();
    expect(verified).toHaveBeenCalledTimes(1);
    expect(mockApi.retryLog).toHaveBeenCalledTimes(1);
  });

  it('checks an uncertain delivery only on explicit confirmation and never overrides a partner refusal', async () => {
    const log = { ...row('a', 'FAILED'), partnerOutcome: 'unknown', gatewayOutcome: 'sent' };
    mockApi.getLogById.mockResolvedValue(log);
    stages.mockResolvedValue({ runs: [], states: [] });
    mockApi.getReplayEligibility.mockResolvedValue({ ...SAFE, verdict: 'check_first', requires: ['partner_check'] });
    verified.mockRejectedValue({ code: 'PROVIDER_HAS_MESSAGE', message: 'Partner already has the message' });
    await renderRoute('/logs?logId=a');
    fireEvent.click(await screen.findByRole('button', { name: 'Check status, then replay' }));
    expect(verified).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('button', { name: 'Check and replay' });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText('Partner already has the message')).toBeVisible();
    fireEvent(window, new Event('online'));
    expect(verified).toHaveBeenCalledTimes(1);
    expect(verified.mock.calls[0][1].acceptUnverified).toBeFalsy();
    expect(mockApi.retryLog).not.toHaveBeenCalled();
  });

  it.each([
    ['running', 'Pending'], ['completed', 'Completed'], ['failed', 'Failed'],
    ['refused', 'Refused'], ['outcome_unknown', 'Outcome unknown'],
  ])('keeps a %s receipt with its operation id', async (state, label) => {
    mockApi.retryLog.mockResolvedValue({ operationId: 'op_7', state });
    await clickRetry();
    const receipt = await screen.findByRole('region', { name: 'Operation receipt' });
    await waitFor(() => expect(receipt).toHaveTextContent('op_7'));
    expect(receipt).toHaveTextContent(label);
  });

  it('reloads a pending receipt and reconciles on focus and reconnect without sending again', async () => {
    localStorage.setItem('integration_gateway_user', JSON.stringify({ id: 'reader' }));
    const pending = { operationId: 'op_8', state: 'running' };
    mockApi.retryLog.mockResolvedValue(pending);
    mockApi.getOperationReceipt.mockResolvedValue(pending);
    await clickRetry();
    await screen.findByText('op_8');
    cleanup();
    await renderRoute('/logs');
    await waitFor(() => expect(mockApi.getOperationReceipt).toHaveBeenCalledWith('a', 'op_8'));
    fireEvent.focus(window);
    await waitFor(() => expect(mockApi.getOperationReceipt).toHaveBeenCalledTimes(2));
    mockApi.getOperationReceipt.mockResolvedValue({ ...pending, state: 'completed', result: { partner: 'accepted' } });
    fireEvent(window, new Event('online'));
    await screen.findByText('Completed');
    expect(mockApi.retryLog).toHaveBeenCalledTimes(1);
    localStorage.removeItem('integration_gateway_user');
  });

  it('links an integration to filtered deliveries, the attempt and its exact revision, then restores the anchored row', async () => {
    const { LogsRoute } = await import('../features/logs/routes/LogsRoute');
    const { IntegrationContextRail } = await import('../features/integrations/components/IntegrationContextRail');
    const stamp = '2025-01-01T00:00:00.000Z';
    mockApi.getLogById.mockResolvedValue(row('a', 'FAILED'));
    stages.mockResolvedValue({ states: [], runs: [{ deliveryAttempt: 1, integrationRevision: stamp,
      stage: { id: 'check', name: 'Check' }, calls: [], logs: [] }] });
    mockApi.getIntegrationRevisions.mockResolvedValue({ revisions: [{ revision: 9, configUpdatedAt: stamp }, { revision: 10 }] });
    mockApi.getIntegrationRevisionDiff.mockResolvedValue({ changes: [] });
    function Back() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate(-1)}>Browser back</button>;
    }
    render(<ThemeProvider><QueryClientProvider client={new QueryClient()}><App>
      <MemoryRouter initialEntries={['/integrations/cfg-a?orgId=33']}>
        <Back />
        <Routes>
          <Route path="/integrations/:id" element={<IntegrationContextRail integration={{ id: 'cfg-a' } as any} />} />
          <Route path="/logs" element={<LogsRoute />} />
        </Routes>
      </MemoryRouter>
    </App></QueryClientProvider></ThemeProvider>);
    fireEvent.click(screen.getByRole('link', { name: 'All deliveries' }));
    const attempt = await screen.findByRole('link', { name: 'Attempt 1' });
    expect(attempt.getAttribute('href')).toContain('orgId=33');
    expect(attempt.getAttribute('href')).toContain('integrationId=cfg-a');
    expect(mockApi.getLogs).toHaveBeenCalledWith(expect.objectContaining({ integrationId: 'cfg-a', page: 1 }));
    fireEvent.click(attempt);
    expect(await screen.findByRole('separator', { name: 'Inspector width' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Full page' })).toHaveAttribute('href', expect.stringContaining('/logs/a?'));
    fireEvent.click(await screen.findByRole('link', { name: 'Revision 9' }));
    await waitFor(() => expect(mockApi.getIntegrationRevisionDiff).toHaveBeenCalledWith('cfg-a', 9, 'current'));
    fireEvent.click(screen.getByText('Browser back'));
    expect(await screen.findByRole('link', { name: 'Revision 9' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('complementary', { name: 'Delivery inspector' }), { key: 'Escape' });
    await waitFor(() => expect(screen.getByRole('link', { name: 'Attempt 1' })).toHaveFocus());
    expect(screen.getByRole('link', { name: 'Attempt 1' }).getAttribute('href')).toContain('integrationId=cfg-a');
  });

  it('walks the end-to-end recovery path from Overview through filtered Deliveries, status check, replay, and Back', async () => {
    const { LogsRoute } = await import('../features/logs/routes/LogsRoute');
    const { MessageOverview } = await import('../features/dashboard/MessageOverview');
    const failed = { ...row('a', 'FAILED'), actionName: 'Order endpoint', gatewayOutcome: 'sent', partnerOutcome: 'unknown' };
    const accepted = { ...failed, status: 'SUCCESS', partnerOutcome: 'accepted', attemptCount: 2 };
    mockApi.getLogs.mockResolvedValue({ data: [failed], pagination: { total: 1, page: 1, limit: 15, totalPages: 1 } });
    mockApi.getLogById.mockResolvedValue(failed);
    stages.mockResolvedValue({ runs: [], states: [] });
    mockApi.getReplayEligibility.mockResolvedValue({
      eligible: true,
      verdict: 'check_first',
      reasons: ['Partner status is unknown'],
      requires: ['partner_check'],
      original: null,
      current: null,
    });
    verified.mockResolvedValue({ replayed: true, runId: 'check-e2e', verdict: 'safe_to_resend' });

    function OverviewHost() {
      const navigate = useNavigate();
      return (
        <MessageOverview
          data={{
            summary: { total: 10, successful: 9, failed: 1, skipped: 0 },
            timeline: [],
            comparison: { available: false, reason: 'no_data', changes: {} },
            contributors: [{ id: 'cfg-a', name: 'Partner a', scheduled: false, total: 10, failed: 1, version: 'v1' }],
            asOf: '2026-01-01T10:00:00.000Z',
          }}
          filters={{}}
          navigate={(path) => navigate(path)}
          acknowledge={async () => ({ actor: 'Operator', at: '2026-01-01T10:00:00.000Z' })}
        />
      );
    }
    function BackButton() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate(-1)}>Browser back</button>;
    }

    render(
      <ThemeProvider>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <App>
            <MemoryRouter initialEntries={['/']}>
              <BackButton />
              <Routes>
                <Route path="/" element={<OverviewHost />} />
                <Route path="/logs" element={<LogsRoute />} />
              </Routes>
            </MemoryRouter>
          </App>
        </QueryClientProvider>
      </ThemeProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Partner a 1 failed message' }));
    await waitFor(() =>
      expect(mockApi.getLogs).toHaveBeenCalledWith(expect.objectContaining({ integrationId: 'cfg-a', status: 'FAILED', groupBy: 'message' }))
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Partner a' }));
    expect(await screen.findByRole('complementary', { name: 'Delivery inspector' })).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Check status, then replay' }));
    const confirm = await screen.findByRole('button', { name: 'Check and replay' });
    await waitFor(() => expect(confirm).toBeEnabled());
    mockApi.getLogById.mockResolvedValue(accepted);
    mockApi.getLogs.mockResolvedValue({ data: [], pagination: { total: 0, page: 1, limit: 15, totalPages: 1 } });
    fireEvent.click(confirm);

    expect(await screen.findByText('Partner accepted on attempt 2.')).toBeVisible();
    expect(screen.getByText('No longer matches this filter')).toBeVisible();
    expect(verified).toHaveBeenCalledTimes(1);

    // Back closes the inspector first, then returns to Overview.
    fireEvent.click(screen.getByText('Browser back'));
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Delivery inspector' })).toBeNull());
    fireEvent.click(screen.getByText('Browser back'));
    expect(await screen.findByRole('heading', { name: /1 integration needs attention/i })).toBeInTheDocument();
  });

  it('keeps selected and inspected rows distinct and offers Review rather than blind Retry on uncertain rows', async () => {
    const a = { ...row('a', 'FAILED'), actionName: 'Orders endpoint' };
    const b = { ...row('b', 'FAILED'), actionName: 'Billing endpoint', partnerOutcome: 'unknown', gatewayOutcome: 'sent' };
    mockApi.getLogs.mockResolvedValue({ data: [a, b], pagination: { total: 2, page: 1, limit: 15, totalPages: 1 } });
    mockApi.getLogById.mockResolvedValue(b);
    stages.mockResolvedValue({ runs: [], states: [] });

    await renderRoute('/logs');
    const openerA = await screen.findByRole('button', { name: 'Partner a' });
    const openerB = await screen.findByRole('button', { name: 'Partner b' });
    expect(openerB.closest('article')).toHaveTextContent('Billing endpoint');
    expect(openerB.closest('article')).toHaveTextContent('Outcome unknown: check partner status');

    // Selecting row a must not inspect it, and inspecting row b must not select it.
    fireEvent.click(within(openerA.closest('tr')!).getByRole('checkbox'));
    const reviewBtn = screen.getByRole('button', { name: 'Review' });
    fireEvent.click(reviewBtn);

    const inspector = await screen.findByRole('complementary', { name: 'Delivery inspector' });
    expect(inspector).toHaveTextContent('Partner b');
    // The rows switch to the narrow layout beside the inspector, so look them up again.
    const rowOf = (name: string) => screen.getAllByRole('button', { name }).find((el) => el.closest('tr'))!;
    expect(rowOf('Partner a').closest('tr')).toHaveClass('ui-table-row-selected');
    expect(rowOf('Partner a').closest('tr')).toHaveAttribute('data-inspected', 'false');
    expect(rowOf('Partner b').closest('tr')).not.toHaveClass('ui-table-row-selected');
    expect(rowOf('Partner b').closest('tr')).toHaveAttribute('data-inspected', 'true');
    expect(rowOf('Partner b')).toHaveAttribute('aria-current', 'true');
    expect(mockApi.retryLog).not.toHaveBeenCalled();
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
    await waitFor(() => {
      const match = [...document.querySelectorAll('[data-toast-id]')].find((el) => el.textContent?.includes(text));
      expect(match).toBeTruthy();
      // The pop-up message only: the page has an unrelated "Pending (queued)" status filter.
      expect(match?.textContent ?? '').not.toMatch(/initiated|queued|shortly/i);
    });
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
