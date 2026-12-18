import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({
  getScheduledIntegrations: vi.fn(),
  getScheduledIntegrationStats: vi.fn(),
  getIntegrations: vi.fn(),
  deleteScheduledIntegration: vi.fn(),
  bulkDeleteScheduledIntegrations: vi.fn(),
  updateScheduledIntegration: vi.fn(),
  retryScheduledIntegration: vi.fn(),
  exportScheduledIntegrationsToCsv: vi.fn(),
}));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));

import { ScheduledIntegrationsRoute, parseScheduleTime, visibleDeliveries } from '../features/scheduled/routes/ScheduledIntegrationsRoute';

const row = (over: any) => ({ id: 'r1', integrationName: 'Reminder', integrationConfigId: 'c1', eventType: 'APPOINTMENT', targetUrl: 'https://x.example.test', status: 'PENDING', scheduledFor: '2030-01-01T10:00:00Z', createdAt: '2029-12-01T10:00:00Z', ...over });

describe('delayed delivery rules', () => {
  it('reads only a complete typed time', () => {
    expect(parseScheduleTime('2030-01-01 10:30')?.format('HH:mm')).toBe('10:30');
    expect(parseScheduleTime('2030-01-01')).toBeNull();
    expect(parseScheduleTime('2030-13-45 10:30')).toBeNull();
  });

  it('hides cancelled rows unless asked for, and narrows the failures view and search', () => {
    const rows = [row({ id: 'a' }), row({ id: 'b', status: 'CANCELLED' }), row({ id: 'c', status: 'FAILED', errorMessage: 'timeout' }), row({ id: 'd', status: 'OVERDUE' })] as any;
    expect(visibleDeliveries(rows, 'all', undefined, '').map((r) => r.id)).toEqual(['a', 'c', 'd']);
    expect(visibleDeliveries(rows, 'all', 'CANCELLED', '').map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(visibleDeliveries(rows, 'failures', undefined, '').map((r) => r.id)).toEqual(['c', 'd']);
    expect(visibleDeliveries(rows, 'all', undefined, 'TIMEOUT').map((r) => r.id)).toEqual(['c']);
  });
});

describe('delayed deliveries screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
    api.getScheduledIntegrationStats.mockResolvedValue({ total: 2, pending: 1, overdue: 0, sent: 0, failed: 1, cancelled: 0 });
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
    await waitFor(() => expect(api.retryScheduledIntegration).toHaveBeenCalledWith('f1', 'Upstream recovered'));
  });

  it('confirms before bulk cancelling the selected deliveries', async () => {
    api.getScheduledIntegrations.mockResolvedValue([row({ id: 'p1' }), row({ id: 'p2' })]);
    api.bulkDeleteScheduledIntegrations.mockResolvedValue({ deletedCount: 2, failedIds: [] });
    renderRoute();
    fireEvent.click(await screen.findByLabelText(/Select all 2 shown/));
    fireEvent.click(await screen.findByRole('button', { name: 'Bulk cancel' }));
    expect(await screen.findByText(/Cancel 2 scheduled event\(s\)\? This cannot be undone\./)).toBeInTheDocument();
    expect(api.bulkDeleteScheduledIntegrations).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel events' }));
    await waitFor(() => expect(api.bulkDeleteScheduledIntegrations).toHaveBeenCalledWith(['p1', 'p2']));
  });
});
