import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

// Regression test: handleClearFilters used to reset statusFilter back to the hardcoded
// 'FAILED' default instead of actually clearing it, unlike every other filter in the same
// function (channel/type/search/dateRange all reset to undefined/empty). A user who picked
// e.g. "Sent" and clicked "Clear Filters" — expecting to see everything — got silently
// redirected back to failures-only.

const mockApi = {
  getAlertCenterLogs: vi.fn(),
  getAlertCenterStatsSummary: vi.fn(),
  getAlertCenterStatus: vi.fn(),
  getUIConfig: vi.fn(),
  getTenantInfo: vi.fn(),
  exportAlertCenterLogsToCsv: vi.fn(),
  exportAlertCenterLogsToJson: vi.fn(),
};

vi.mock('../services/api', () => mockApi);

const auth = vi.hoisted(() => ({ user: null as { role: string } | null }));
vi.mock('../utils/auth-storage', async (original) => ({ ...(await original<typeof import('../utils/auth-storage')>()), getAuthUser: () => auth.user }));

const renderRoute = async () => {
  const { AlertCenterRoute } = await import('../features/alert-center/routes/AlertCenterRoute');
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 1 } } });

  return render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/alert-center']}>
          <AlertCenterRoute />
        </MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
};

describe('Alert Center Clear Filters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = null;
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
    mockApi.getAlertCenterLogs.mockResolvedValue([]);
    mockApi.getAlertCenterStatsSummary.mockResolvedValue({ total: 0, sent: 0, failed: 0, skipped: 0 });
    mockApi.getAlertCenterStatus.mockResolvedValue({});
    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.getTenantInfo.mockResolvedValue({});
  });

  it('says so when the person may not see alerts, instead of showing an empty list', async () => {
    mockApi.getAlertCenterLogs.mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403 }));
    await renderRoute();
    expect(await screen.findByText("You don't have access to alerts")).toBeInTheDocument();
    expect(screen.queryByText(/No alerts/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(mockApi.getAlertCenterLogs).toHaveBeenCalledTimes(1);
  });

  it('says so when the alerts could not be loaded', async () => {
    mockApi.getAlertCenterLogs.mockRejectedValue(Object.assign(new Error('Broken'), { statusCode: 500 }));
    await renderRoute();
    expect(await screen.findByText('The alerts could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText(/No alerts/)).toBeNull();
  });

  it('defaults the status filter to problems on first load', async () => {
    await renderRoute();

    await waitFor(() => expect(mockApi.getAlertCenterLogs).toHaveBeenCalled());
    const firstCall = mockApi.getAlertCenterLogs.mock.calls[0][0];
    expect(firstCall.status).toBe('FAILED');
  });

  it('shows the failed alert row when the failed summary count is nonzero', async () => {
    mockApi.getAlertCenterLogs.mockResolvedValue([
      {
        id: 'alert-failure-1',
        tenantId: 33,
        type: 'DELIVERY_FAILURE_REPORT',
        channel: 'EMAIL',
        status: 'FAILED',
        subject: 'Delivery failures detected',
        recipients: ['integration-ops@example.test'],
        totalFailures: 3,
        createdAt: new Date().toISOString(),
      },
    ]);
    mockApi.getAlertCenterStatsSummary.mockResolvedValue({ total: 8, sent: 7, failed: 1, skipped: 0 });

    await renderRoute();

    expect(await screen.findByText('Delivery failures detected')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Problems 1, filter' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('No data')).not.toBeInTheDocument();
  });

  it('uses the shared counters, which filter the list, and says Sent for an email that went out', async () => {
    mockApi.getAlertCenterLogs.mockResolvedValue([
      {
        id: 'alert-sent-1',
        tenantId: 33,
        type: 'DELIVERY_FAILURE_REPORT',
        channel: 'EMAIL',
        status: 'SENT',
        subject: 'Delivery report sent',
        recipients: ['integration-ops@example.test'],
        createdAt: new Date().toISOString(),
      },
    ]);
    mockApi.getAlertCenterStatsSummary.mockResolvedValue({ total: 4, sent: 3, failed: 1, skipped: 0 });

    const { container } = await renderRoute();

    expect(await screen.findByText('Delivery report sent')).toBeInTheDocument();
    expect(screen.getAllByText('Sent').length).toBeGreaterThan(0);
    expect(screen.queryByText('SENT')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Sent 3, filter' }));
    await waitFor(() => expect(mockApi.getAlertCenterLogs.mock.calls.at(-1)?.[0].status).toBe('SENT'));
    fireEvent.click(screen.getAllByRole('combobox')[0]);
    expect(await screen.findByRole('option', { name: 'Sent' })).toBeInTheDocument();
  });

  it('clears the status filter entirely instead of re-applying the FAILED default', async () => {
    await renderRoute();

    await waitFor(() => expect(mockApi.getAlertCenterLogs).toHaveBeenCalled());
    mockApi.getAlertCenterLogs.mockClear();

    const clearButton = screen.getByRole('button', { name: /Clear Filters/i });
    fireEvent.click(clearButton);

    await waitFor(() => {
      const lastCall = mockApi.getAlertCenterLogs.mock.calls.at(-1)?.[0];
      expect(lastCall).toBeDefined();
      expect(lastCall.status).toBeUndefined();
    });
  });

  it('reads typed days as a range only when both are complete', async () => {
    const { typedRange, lastDays } = await import('../features/alert-center/routes/AlertCenterRoute');
    expect(typedRange('2026-01-01', '2026-01-31')).toEqual(['2026-01-01', '2026-01-31']);
    expect(typedRange('2026-01-01', '')).toBeNull();
    expect(typedRange('1/1/26', '2026-01-31')).toBeNull();
    expect(lastDays(7)).toHaveLength(2);
  });

  it('asks for the whole of the last day, in the time zone the list is shown in', async () => {
    const { wholeDays } = await import('../features/alert-center/routes/AlertCenterRoute');
    const range = wholeDays(['2026-01-01', '2026-01-31']);
    expect(new Date(range.startDate!)).toEqual(new Date(2026, 0, 1, 0, 0, 0, 0));
    expect(new Date(range.endDate!)).toEqual(new Date(2026, 0, 31, 23, 59, 59, 999));
    expect(wholeDays(null)).toEqual({});
  });

  it('says when only the latest alerts are shown', async () => {
    mockApi.getAlertCenterLogs.mockResolvedValue(Array.from({ length: 100 }, (_, index) => ({ id: `a${index}`, type: 'DELIVERY_FAILURE_REPORT', channel: 'EMAIL', status: 'FAILED', subject: `Alert ${index}`, recipients: [], createdAt: new Date().toISOString() })));
    mockApi.getAlertCenterStatsSummary.mockResolvedValue({ total: 900, sent: 80, failed: 812, skipped: 8 });
    await renderRoute();
    expect(await screen.findByText(/Latest 100 of 812 alerts/)).toBeInTheDocument();
  });

  it('does not say the alerts were refreshed when loading them failed', async () => {
    await renderRoute();
    await screen.findByText('No alerts match these filters');
    mockApi.getAlertCenterLogs.mockRejectedValue(Object.assign(new Error('Database unavailable'), { statusCode: 500 }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('The alerts could not be refreshed: Database unavailable', {}, { timeout: 15000 })).toBeInTheDocument();
    expect(screen.queryByText('Alerts refreshed')).toBeNull();
  }, 20000);

  it('opens an alert in a drawer with its error and a copy button', async () => {
    mockApi.getAlertCenterLogs.mockResolvedValue([
      { id: 'a1', type: 'DELIVERY_FAILURE_REPORT', channel: 'EMAIL', status: 'FAILED', subject: 'Failures detected', recipients: ['ops@example.test'], totalFailures: 2, errorMessage: 'SMTP refused', createdAt: new Date().toISOString() },
    ]);
    await renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'View Failures detected' }));
    expect(await screen.findByText('SMTP refused')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy error message' })).toBeInTheDocument();
  });

  it('says what to do when nobody gets the failure report', async () => {
    auth.user = { role: 'ADMIN' };
    await renderRoute();
    expect(await screen.findByRole('link', { name: 'Set up alert channels' })).toHaveAttribute('href', expect.stringContaining('/settings'));
  });

  it('shows a job alert in words, with a link to the job, and keeps the raw data folded', async () => {
    mockApi.getAlertCenterLogs.mockResolvedValue([
      { id: 'a2', type: 'SCHEDULED_JOB_MISSED', channel: 'SYSTEM', status: 'FAILED', subject: 'Scheduled job did not run at 07:00: Daily report', recipients: [], errorMessage: 'The gateway was not running.', payload: { jobId: 'job-1', jobName: 'Daily report', missedAt: '2026-12-26T07:00:00', missedCount: 1 }, createdAt: new Date().toISOString() },
    ]);
    await renderRoute();
    expect(await screen.findByText('Scheduled job missed a run')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^View Scheduled job did not run/ }));
    expect(await screen.findByRole('link', { name: 'Daily report' })).toHaveAttribute('href', expect.stringContaining('/scheduled-jobs/job-1'));
    expect(screen.getByText('Dec 26, 2026 07:00')).toBeInTheDocument();
    expect(screen.queryByText('SCHEDULED_JOB_MISSED')).not.toBeInTheDocument();
  });
});
