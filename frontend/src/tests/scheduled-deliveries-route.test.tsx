import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

const auth = vi.hoisted(() => ({ user: { role: 'ORG_ADMIN', orgId: 1 } }));
vi.mock('../app/auth-context', () => ({ useAuth: () => auth }));

const api = vi.hoisted(() => ({
  getScheduledIntegrations: vi.fn(),
  getScheduledIntegrationStats: vi.fn(),
  getIntegrations: vi.fn(),
  deleteScheduledIntegration: vi.fn(),
  bulkDeleteScheduledIntegrations: vi.fn(),
  updateScheduledIntegration: vi.fn(),
  retryScheduledIntegration: vi.fn(),
  getScheduledRetryEligibility: vi.fn(),
  exportScheduledIntegrationsToCsv: vi.fn(),
}));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));

import { ScheduledIntegrationsRoute, cancelSummary, parseScheduleTime, visibleDeliveries } from '../features/scheduled/routes/ScheduledIntegrationsRoute';

const row = (over: any) => ({ id: 'r1', integrationName: 'Reminder', integrationConfigId: 'c1', eventType: 'APPOINTMENT', targetUrl: 'https://x.example.test', status: 'PENDING', scheduledFor: '2030-01-01T10:00:00Z', createdAt: '2029-12-01T10:00:00Z', ...over });

describe('delayed delivery rules', () => {
  it('reads only a complete typed time', () => {
    expect(parseScheduleTime('2030-01-01 10:30')?.format('HH:mm')).toBe('10:30');
    expect(parseScheduleTime('2030-01-01')).toBeNull();
    expect(parseScheduleTime('2030-13-45 10:30')).toBeNull();
  });

  it('hides cancelled rows unless asked for, and narrows the failures view and search', () => {
    const rows = [row({ id: 'a' }), row({ id: 'b', status: 'CANCELLED' }), row({ id: 'c', status: 'FAILED', errorMessage: 'timeout' }), row({ id: 'd', status: 'OVERDUE' })] as any;
    // "All deliveries" means all of them: hiding cancelled ones showed an empty page under a count of 16.
    expect(visibleDeliveries(rows, 'all', '').map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(visibleDeliveries(rows, 'failures', '').map((r) => r.id)).toEqual(['c', 'd']);
    expect(visibleDeliveries(rows, 'all', 'TIMEOUT').map((r) => r.id)).toEqual(['c']);
  });
});

describe('delayed deliveries screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = { role: 'ORG_ADMIN', orgId: 1 };
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
    api.getScheduledIntegrationStats.mockResolvedValue({ total: 2, pending: 1, overdue: 0, sent: 0, failed: 1, cancelled: 0 });
    api.getScheduledRetryEligibility.mockResolvedValue({ eligible: true, verdict: 'safe', reasons: [], requires: [], original: null, current: null, deliveryLogId: null });
    api.getIntegrations.mockResolvedValue([]);
  });

  const renderRoute = () =>
    render(
      <ThemeProvider>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter><ScheduledIntegrationsRoute /></MemoryRouter>
        </QueryClientProvider>
      </ThemeProvider>
    );

  it('says so when nothing is scheduled', async () => {
    api.getScheduledIntegrations.mockResolvedValue([]);
    renderRoute();
    expect(await screen.findByText('No scheduled deliveries match')).toBeInTheDocument();
  });

  it('asks for a reason of at least three characters before retrying a failed delivery', async () => {
    api.getScheduledIntegrations.mockResolvedValue([row({ id: 'f1', status: 'FAILED', errorMessage: 'timeout' })]);
    api.retryScheduledIntegration.mockResolvedValue({});
    renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    const send = await screen.findByRole('button', { name: 'Retry now' });
    expect(send).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'ab' } });
    expect(await screen.findByText('At least 3 characters required')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Upstream recovered' } });
    fireEvent.click(screen.getByRole('button', { name: 'Retry now' }));
    await waitFor(() => expect(api.retryScheduledIntegration).toHaveBeenCalledWith('f1', 'Upstream recovered', { confirmChangedTarget: false }));
  });

  it('shows an error panel with Try again when the list fails to load', async () => {
    api.getScheduledIntegrations.mockRejectedValue(new Error('Database unavailable'));
    renderRoute();
    expect(await screen.findByText('The delayed deliveries could not be loaded')).toBeInTheDocument();
    expect(screen.getByText(/Database unavailable/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByText(/all clear/i)).toBeNull();
  });

  it('blocks retry when the partner may already have the message', async () => {
    api.getScheduledIntegrations.mockResolvedValue([row({ id: 'f1', status: 'FAILED', errorMessage: 'timeout' })]);
    api.getScheduledRetryEligibility.mockResolvedValue({
      eligible: true,
      verdict: 'check_first',
      reasons: ['Previous attempt timed out'],
      requires: ['partner_check'],
      original: null,
      current: null,
      deliveryLogId: 'log-9',
    });
    renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Check first/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Upstream recovered' } });
    expect(screen.getByRole('button', { name: 'Retry now' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('warns that cancelling a repeating delivery ends the series and names the rows', () => {
    const text = cancelSummary([row({ id: 'p1', recurringConfig: { intervalMs: 3600000 } }), row({ id: 'p2' })] as any);
    expect(text).toContain('One of them repeats: its later deliveries are not sent either.');
    expect(text).toContain('Reminder (APPOINTMENT)');
  });

  it('confirms before bulk cancelling the selected deliveries and names them', async () => {
    api.getScheduledIntegrations.mockResolvedValue([row({ id: 'p1' }), row({ id: 'p2' })]);
    api.bulkDeleteScheduledIntegrations.mockResolvedValue({ deletedCount: 2, failedIds: [] });
    renderRoute();
    fireEvent.click(await screen.findByLabelText(/Select all 2 waiting on this page/));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel 2 deliveries' }));
    expect(await screen.findByText('Cancel 2 deliveries?')).toBeInTheDocument();
    expect(api.bulkDeleteScheduledIntegrations).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel deliveries' }));
    await waitFor(() => expect(api.bulkDeleteScheduledIntegrations).toHaveBeenCalledWith(['p1', 'p2']));
  });

  it('clears ticked rows when the search changes and hides write actions for viewers', async () => {
    api.getScheduledIntegrations.mockResolvedValue([row({ id: 'p1' }), row({ id: 'p2', status: 'FAILED' })]);
    const { unmount } = renderRoute();
    fireEvent.click(await screen.findByLabelText(/Select all 1 waiting on this page/));
    expect(await screen.findByRole('button', { name: 'Cancel 1 delivery' })).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/Search name/), { target: { value: 'Reminder' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel 1 delivery' })).toBeNull());
    unmount();

    auth.user = { role: 'VIEWER', orgId: 1 };
    renderRoute();
    await screen.findAllByText('Reminder');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Reschedule/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});
