import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '../app/theme-provider';

vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ORG_ADMIN', orgId: 1 } }) }));

const mockApi = vi.hoisted(() => ({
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

describe('Dead letter queue workspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
    mockApi.listDLQEntries.mockResolvedValue({
      data: [],
      pagination: { total: 0, limit: 50, offset: 0, hasMore: false },
    });
    mockApi.getDLQStats.mockResolvedValue({
      statusBreakdown: { pending: 0, retrying: 0, resolved: 0, abandoned: 0 },
    });
  });

  const renderManagement = async () => {
    const { DLQManagement } = await import('../features/integrations/components/DLQManagement');
    return render(
      <ThemeProvider>
        <DLQManagement />
      </ThemeProvider>
    );
  };

  it('exposes and applies the server-side error-category filter', async () => {
    const user = userEvent.setup();
    await renderManagement();
    await waitFor(() => expect(mockApi.listDLQEntries).toHaveBeenCalled());

    await user.click(screen.getByRole('combobox', { name: 'Error category' }));
    await user.click(await screen.findByRole('option', { name: 'TIMEOUT' }));

    await waitFor(() => {
      expect(mockApi.listDLQEntries.mock.calls.at(-1)?.[0]).toEqual(
        expect.objectContaining({
          errorCategory: 'TIMEOUT',
          offset: 0,
        })
      );
    });
    expect(screen.getByText('No entries match these filters')).toBeInTheDocument();
  });

  it('keeps a failed load visible and offers an inline retry', async () => {
    mockApi.listDLQEntries.mockRejectedValueOnce(new Error('Service unavailable'));
    await renderManagement();

    expect(await screen.findByText('Entries are temporarily unavailable')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
  });

  it('keeps row actions reachable and confirms deletion', async () => {
    const user = userEvent.setup();
    const timestamp = new Date().toISOString();
    mockApi.listDLQEntries.mockResolvedValue({
      data: [
        {
          dlqId: 'review-dlq-1',
          traceId: 'review-trace-1',
          integrationConfigId: 'integration-1',
          orgId: 33,
          direction: 'OUTBOUND',
          payload: { eventType: 'VISIT_COMPLETED' },
          error: {
            message: 'The remote system is unavailable',
            code: 'REMOTE_503',
            category: 'REMOTE_5XX',
            statusCode: 503,
          },
          status: 'pending',
          retryCount: 2,
          maxRetries: 5,
          retryStrategy: 'exponential',
          failedAt: timestamp,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ],
      pagination: { total: 1, limit: 50, offset: 0, hasMore: false },
    });
    mockApi.deleteDLQEntry.mockResolvedValue({ success: true });
    const { container } = await renderManagement();

    await user.click(await screen.findByRole('button', { name: 'More actions for review-dlq-1' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText('Delete this entry?', { exact: true })).toBeInTheDocument();
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mockApi.deleteDLQEntry).toHaveBeenCalledWith('review-dlq-1'));
  });

  it('says how an entry ended, in one sentence', async () => {
    const { resolutionSummary } = await import('../features/integrations/components/DLQManagement');
    expect(resolutionSummary({ status: 'resolved', resolutionMethod: 'manual_retry' })).toBe('Succeeded after manual retry');
    expect(resolutionSummary({ status: 'abandoned', resolutionMethod: 'max_retries_exceeded' })).toBe('Abandoned after max retries');
    expect(resolutionSummary({ status: 'retrying' })).toBe('Retry in progress');
    expect(resolutionSummary({ status: 'pending' })).toBe('Pending retry');
  });

  it('asks before abandoning, then sends the reason with the selected entries', async () => {
    const user = userEvent.setup();
    mockApi.listDLQEntries.mockResolvedValue({
      data: [{ dlqId: 'dlq-a', status: 'pending', direction: 'OUTBOUND', error: { category: 'TIMEOUT', code: 'E', message: 'slow' }, retryCount: 1, maxRetries: 3, failedAt: '2026-01-01T00:00:00Z', payload: {} }],
      pagination: { total: 1, limit: 50, offset: 0, hasMore: false },
    });
    mockApi.bulkAbandonDLQ.mockResolvedValue({ success: ['dlq-a'], failed: [] });
    await renderManagement();
    await user.click(await screen.findByRole('checkbox', { name: 'Select dlq-a' }));
    await user.click(await screen.findByRole('button', { name: 'Abandon (1)' }));
    expect(mockApi.bulkAbandonDLQ).not.toHaveBeenCalled();
    fireEvent.change(await screen.findByLabelText(/^Reason for abandonment/), { target: { value: 'Duplicate' } });
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Abandon' }));
    await waitFor(() => expect(mockApi.bulkAbandonDLQ).toHaveBeenCalledWith(['dlq-a'], 'Duplicate'));
  });

  it('lists the details as labels with their values', async () => {
    const user = userEvent.setup();
    const entry = { dlqId: 'dlq-a', traceId: 'trace-a', status: 'pending', direction: 'OUTBOUND', retryStrategy: 'exponential', error: { category: 'TIMEOUT', code: 'E_SLOW', message: 'slow' }, retryCount: 1, maxRetries: 3, failedAt: '2026-01-01T00:00:00Z', payload: {} };
    mockApi.listDLQEntries.mockResolvedValue({ data: [entry], pagination: { total: 1, limit: 50, offset: 0, hasMore: false } });
    mockApi.getDLQEntry.mockResolvedValue(entry);
    await renderManagement();
    await user.click(await screen.findByRole('button', { name: 'View details for dlq-a' }));
    const drawer = await screen.findByRole('dialog', { name: 'Dead letter details' });
    const valueFor = (label: string) => within(drawer).getByText(label, { selector: 'dt, dt *' }).closest('dt')?.nextElementSibling;
    expect(valueFor('Retry count')).toHaveTextContent('1 / 3');
    expect(valueFor('Code')).toHaveTextContent('E_SLOW');
  });
});
