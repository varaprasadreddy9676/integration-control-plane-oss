import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';

// Issue #18: the log detail, the canvas failure panel and the dead letters each ask the one server
// policy before offering the replay, and a blocked verdict turns the send button off. The log list is
// covered in replay-logs-route.test.tsx.

vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ORG_ADMIN', orgId: 33 } }) }));
vi.mock('../utils/auth-storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/auth-storage')>()),
  getAuthUser: () => ({ role: 'ORG_ADMIN', orgId: 33 }),
}));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 33 }) }));
vi.mock('../components/common/PageHeader', () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <div><h1>{title}</h1>{actions}</div>
  ),
}));

const mockApi = vi.hoisted(() => ({
  getLogById: vi.fn(),
  retryLog: vi.fn(),
  getApiBaseUrl: vi.fn(() => 'https://gateway.test'),
  getReplayEligibility: vi.fn(),
  getDlqReplayEligibility: vi.fn(),
  listDLQEntries: vi.fn(),
  getDLQEntry: vi.fn(),
  getDLQStats: vi.fn(),
  retryDLQEntry: vi.fn(),
  abandonDLQEntry: vi.fn(),
  deleteDLQEntry: vi.fn(),
  bulkRetryDLQ: vi.fn(),
  bulkAbandonDLQ: vi.fn(),
  bulkDeleteDLQ: vi.fn(),
}));
vi.mock('../services/api', () => mockApi);

const stagesApi = vi.hoisted(() => ({ checkAndReplay: vi.fn(), getSimilarFailures: vi.fn() }));
vi.mock('../services/stages-api', () => stagesApi);

const SAFE = { eligible: true, verdict: 'safe', reasons: [], requires: [], original: null, current: null };
const BLOCKED = { eligible: false, verdict: 'blocked', reasons: ['The partner already accepted this delivery'], requires: [], original: null, current: null };
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('log detail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getLogById.mockResolvedValue({
      id: 'record-1', integrationConfigId: 'integration-1', integrationName: 'Appointment feed', eventType: 'APPOINTMENT_CREATED',
      direction: 'OUTBOUND', status: 'FAILED', responseStatus: 503, responseTimeMs: 184, attemptCount: 3,
      createdAt: '2026-11-22T10:00:00.000Z', requestPayload: { appointmentId: 'apt-1' },
    });
  });

  const open = async () => {
    const { LogDetailRoute } = await import('../features/logs/routes/LogDetailRoute');
    render(
      <ThemeProvider>
        <QueryClientProvider client={client()}>
          <MemoryRouter initialEntries={['/logs/record-1?orgId=33']}>
            <Routes><Route path="/logs/:id" element={<LogDetailRoute />} /></Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </ThemeProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    return screen.findByRole('dialog');
  };

  it('asks the policy for this log before offering the replay, and a blocked verdict turns it off', async () => {
    mockApi.getReplayEligibility.mockResolvedValue(BLOCKED);
    const dialog = await open();
    await waitFor(() => expect(mockApi.getReplayEligibility).toHaveBeenCalledWith('record-1'));
    expect(await within(dialog).findByText('Cannot be sent again')).toBeInTheDocument();
    const send = within(dialog).getByRole('button', { name: 'Retry' });
    expect(send).toBeDisabled();
    fireEvent.click(send);
    expect(mockApi.retryLog).not.toHaveBeenCalled();
  });

  it('a safe verdict lets it through', async () => {
    mockApi.getReplayEligibility.mockResolvedValue(SAFE);
    mockApi.retryLog.mockResolvedValue({ operationId: 'op_1', state: 'completed', result: { partner: 'accepted' } });
    const dialog = await open();
    await within(dialog).findByText('Safe to send again');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Retry' })).not.toBeDisabled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mockApi.retryLog).toHaveBeenCalledTimes(1));
  });
});

describe('canvas failure panel', () => {
  const log = { id: 'log-9', status: 'FAILED', attemptCount: 2, responseStatus: 503, errorMessage: 'Service unavailable', integrationConfigId: 'integration-1' };

  const open = async () => {
    stagesApi.getSimilarFailures.mockResolvedValue({ matchedOn: null, windowMinutes: 60, count: 0, capped: false, sample: [] });
    const { FailurePanel } = await import('../features/stages/canvas/FailurePanel');
    render(
      <ThemeProvider>
        <QueryClientProvider client={client()}>
          <MemoryRouter><FailurePanel log={log as never} integrationId="integration-1" onChanged={() => undefined} /></MemoryRouter>
        </QueryClientProvider>
      </ThemeProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: /Check status, then replay/ }));
    return screen.findByRole('dialog');
  };

  beforeEach(() => vi.clearAllMocks());

  it('asks the policy, and a blocked verdict turns the replay off even with a reason typed', async () => {
    mockApi.getReplayEligibility.mockResolvedValue(BLOCKED);
    const dialog = await open();
    await waitFor(() => expect(mockApi.getReplayEligibility).toHaveBeenCalledWith('log-9'));
    expect(await within(dialog).findByText('Cannot be sent again')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Why send it again'), { target: { value: 'Partner is back' } });
    expect(within(dialog).getByRole('button', { name: 'Check and replay' })).toBeDisabled();
    expect(stagesApi.checkAndReplay).not.toHaveBeenCalled();
  });

  it('the partner check it asks for is this dialog, so it does not block the replay', async () => {
    mockApi.getReplayEligibility.mockResolvedValue({
      eligible: true, verdict: 'check_first', reasons: ['The last attempt was sent and the answer was lost: check partner status first'], requires: ['partner_check'], original: null, current: null,
    });
    stagesApi.checkAndReplay.mockResolvedValue({ verdict: 'safe_to_resend', status: 'not_found', replayed: true });
    const dialog = await open();
    await within(dialog).findByText('Check first');
    fireEvent.change(within(dialog).getByLabelText('Why send it again'), { target: { value: 'Partner is back' } });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Check and replay' })).not.toBeDisabled());
  });
});

describe('dead letters', () => {
  const timestamp = new Date().toISOString();
  const entry = {
    dlqId: 'dlq-1', traceId: 't-1', integrationConfigId: 'integration-1', integrationName: 'Appointment feed', orgId: 33, direction: 'OUTBOUND', payload: {},
    error: { message: 'Unavailable', code: 'REMOTE_503', category: 'REMOTE_5XX', statusCode: 503 },
    status: 'pending', retryCount: 2, maxRetries: 5, retryStrategy: 'exponential', failedAt: timestamp, createdAt: timestamp, updatedAt: timestamp,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.listDLQEntries.mockResolvedValue({ data: [entry], pagination: { total: 1, limit: 50, offset: 0, hasMore: false } });
    mockApi.getDLQStats.mockResolvedValue({ statusBreakdown: { pending: 1, retrying: 0, resolved: 0, abandoned: 0 } });
  });

  const open = async () => {
    const user = userEvent.setup();
    const { DLQManagement } = await import('../features/integrations/components/DLQManagement');
    render(<ThemeProvider><MemoryRouter><DLQManagement /></MemoryRouter></ThemeProvider>);
    await user.click(await screen.findByRole('button', { name: /^Retry Appointment feed/ }));
    return screen.findByRole('dialog');
  };

  it('asks the policy for this entry, and a blocked verdict turns the retry off', async () => {
    mockApi.getDlqReplayEligibility.mockResolvedValue({ ...BLOCKED, reasons: ['Destination changed since this delivery: review before sending'] });
    const dialog = await open();
    await waitFor(() => expect(mockApi.getDlqReplayEligibility).toHaveBeenCalledWith('dlq-1'));
    expect(await within(dialog).findByText(/Destination changed since this delivery/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Retry' })).toBeDisabled();
    expect(mockApi.retryDLQEntry).not.toHaveBeenCalled();
  });

  it('a safe verdict retries', async () => {
    mockApi.getDlqReplayEligibility.mockResolvedValue(SAFE);
    mockApi.retryDLQEntry.mockResolvedValue(undefined);
    const dialog = await open();
    await within(dialog).findByText('Safe to send again');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Retry' })).not.toBeDisabled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mockApi.retryDLQEntry).toHaveBeenCalledWith('dlq-1', { confirmChangedTarget: false }));
  });

  it('bulk retry says why entries were not retried', async () => {
    mockApi.bulkRetryDLQ.mockResolvedValue({ success: [], failed: [{ dlqId: 'dlq-1', error: 'x', reasons: ['The partner already accepted this delivery'] }] });
    const user = userEvent.setup();
    const { DLQManagement } = await import('../features/integrations/components/DLQManagement');
    render(<ThemeProvider><MemoryRouter><DLQManagement /></MemoryRouter></ThemeProvider>);
    await screen.findByRole('button', { name: /^Retry Appointment feed/ });
    await user.click(screen.getByRole('checkbox', { name: /^Select Appointment feed/ }));
    await user.click(await screen.findByRole('button', { name: /^Retry \(/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Retry 1 dead letter?');
    await user.click(within(dialog).getByRole('button', { name: 'Send 1 dead letter' }));
    expect(await screen.findByText(/not retried: The partner already accepted this delivery/)).toBeInTheDocument();
  });
});
