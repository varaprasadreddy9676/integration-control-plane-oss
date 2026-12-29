import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';

vi.mock('../app/auth-context', () => ({ useAuth: () => auth }));
const auth = vi.hoisted(() => ({ user: { role: 'ORG_ADMIN', orgId: 1 } }));

const mockApi = vi.hoisted(() => ({
  listDLQEntries: vi.fn(),
  getDLQEntry: vi.fn(),
  getDLQStats: vi.fn(),
  getDlqReplayEligibility: vi.fn(),
  retryDLQEntry: vi.fn(),
  abandonDLQEntry: vi.fn(),
  deleteDLQEntry: vi.fn(),
  bulkRetryDLQ: vi.fn(),
  bulkAbandonDLQ: vi.fn(),
  bulkDeleteDLQ: vi.fn(),
}));

vi.mock('../services/api', () => mockApi);

const openEntry = {
  dlqId: 'dlq-a', traceId: 'trace-a', integrationConfigId: 'integration-1', integrationName: 'Orders to billing', direction: 'OUTBOUND', payload: {},
  error: { category: 'SERVER_ERROR', code: 'E_503', message: 'Service unavailable', statusCode: 503 },
  status: 'pending', retryCount: 1, maxRetries: 3, retryStrategy: 'exponential', failedAt: '2026-01-01T00:00:00Z',
};

describe('Dead letter queue workspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = { role: 'ORG_ADMIN', orgId: 1 };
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
        <MemoryRouter><DLQManagement /></MemoryRouter>
      </ThemeProvider>
    );
  };

  it('exposes and applies the server-side error-category filter', async () => {
    const user = userEvent.setup();
    await renderManagement();
    await waitFor(() => expect(mockApi.listDLQEntries).toHaveBeenCalled());

    await user.click(screen.getByRole('combobox', { name: 'Reason' }));
    await user.click(await screen.findByRole('option', { name: 'No answer in time' }));

    await waitFor(() => {
      expect(mockApi.listDLQEntries.mock.calls.at(-1)?.[0]).toEqual(
        expect.objectContaining({
          errorCategory: 'TIMEOUT',
          offset: 0,
        })
      );
    });
    expect(screen.getByText('No dead letters match these filters')).toBeInTheDocument();
  });

  it('keeps a failed load visible and offers an inline retry', async () => {
    mockApi.listDLQEntries.mockRejectedValueOnce(new Error('Service unavailable'));
    await renderManagement();

    expect(await screen.findByText('The dead letters could not be loaded')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  });

  it('confirms before bulk retrying and hides bulk retry without dlq:bulk_retry', async () => {
    const user = userEvent.setup();
    mockApi.listDLQEntries.mockResolvedValue({ data: [openEntry], pagination: { total: 1, limit: 50, offset: 0, hasMore: false } });
    mockApi.bulkRetryDLQ.mockResolvedValue({ success: ['dlq-a'], failed: [] });
    const { unmount } = await renderManagement();
    await user.click(await screen.findByRole('checkbox', { name: /^Select Orders to billing/ }));
    await user.click(await screen.findByRole('button', { name: 'Retry (1)' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Retry 1 dead letter?');
    expect(dialog).toHaveTextContent('real message');
    expect(mockApi.bulkRetryDLQ).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Send 1 dead letter' }));
    await waitFor(() => expect(mockApi.bulkRetryDLQ).toHaveBeenCalledWith(['dlq-a']));
    unmount();

    auth.user = { role: 'INTEGRATION_EDITOR', orgId: 1 };
    await renderManagement();
    await screen.findByRole('table', { name: 'Dead letters' });
    expect(screen.queryByRole('button', { name: /^Retry \(/ })).toBeNull();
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
          integrationName: 'Visits to analytics',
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

    await user.click(await screen.findByRole('button', { name: /^More actions for Visits to analytics/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText('Delete this dead letter?', { exact: true })).toBeInTheDocument();
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mockApi.deleteDLQEntry).toHaveBeenCalledWith('review-dlq-1'));
  });

  it('shows the integration, what happened, when, and what comes next, without the internal id', async () => {
    const entry = { ...openEntry, nextRetryAt: '2099-12-26T08:40:00' };
    mockApi.listDLQEntries.mockResolvedValue({ data: [entry], pagination: { total: 1, limit: 50, offset: 0, hasMore: false } });
    await renderManagement();
    const table = await screen.findByRole('table', { name: 'Dead letters' });
    expect(within(table).getByRole('link', { name: 'Orders to billing' })).toHaveAttribute('href', expect.stringContaining('/integrations/integration-1'));
    expect(within(table).getByText("The partner's server had an error (503)")).toBeInTheDocument();
    expect(within(table).getByText('Tries again Dec 26 at 08:40 · 2 tries left')).toBeInTheDocument();
    expect(table).not.toHaveTextContent('dlq-a');
  });

  it('counts with the list filters, and a count filters the list', async () => {
    const user = userEvent.setup();
    mockApi.getDLQStats.mockResolvedValue({ statusBreakdown: { pending: 2, abandoned: 1 } });
    await renderManagement();
    expect(await screen.findByRole('button', { name: 'All 3, filter' })).toHaveAttribute('aria-pressed', 'true');
    expect(mockApi.listDLQEntries.mock.calls[0][0].direction).toBeUndefined();
    await user.click(screen.getByRole('button', { name: 'Stopped 1, filter' }));
    await waitFor(() => expect(mockApi.listDLQEntries.mock.calls.at(-1)?.[0]).toMatchObject({ status: 'abandoned' }));
    await user.click(screen.getByRole('combobox', { name: 'Direction' }));
    await user.click(await screen.findByRole('option', { name: 'Inbound' }));
    await waitFor(() => expect(mockApi.getDLQStats.mock.calls.at(-1)?.[0]).toMatchObject({ direction: 'INBOUND' }));
  });

  it.each(['list', 'details'])('retry from the %s asks the same question, reports the same result and shows the row as queued', async (from) => {
    const user = userEvent.setup();
    mockApi.listDLQEntries.mockResolvedValue({ data: [openEntry], pagination: { total: 1, limit: 50, offset: 0, hasMore: false } });
    mockApi.getDLQEntry.mockResolvedValue(openEntry);
    mockApi.getDlqReplayEligibility.mockResolvedValue({ eligible: true, verdict: 'safe', reasons: [], requires: [], original: null, current: null });
    mockApi.retryDLQEntry.mockResolvedValue(undefined);
    await renderManagement();
    if (from === 'details') {
      await user.click(await screen.findByRole('button', { name: /^Details of Orders to billing/ }));
      await user.click(within(await screen.findByRole('dialog', { name: 'Dead letter details' })).getByRole('button', { name: 'Retry' }));
    } else {
      await user.click(await screen.findByRole('button', { name: /^Retry Orders to billing/ }));
    }
    const question = (await screen.findByText('Retry this dead letter?')).closest('[role="dialog"], dialog') as HTMLElement;
    await within(question).findByText('Safe to send again');
    await user.click(within(question).getByRole('button', { name: 'Retry' }));
    expect((await screen.findAllByText('Queued: it is sent next')).length).toBeGreaterThan(0);
    const table = screen.getByRole('table', { name: 'Dead letters', hidden: true });
    expect(await within(table).findByText('Queued')).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: /^Retry Orders to billing/, hidden: true })).toHaveAttribute('aria-disabled', 'true');
  });

  it('asks before stopping, then sends the reason with the selected entries', async () => {
    const user = userEvent.setup();
    mockApi.listDLQEntries.mockResolvedValue({
      data: [{ dlqId: 'dlq-a', status: 'pending', direction: 'OUTBOUND', error: { category: 'TIMEOUT', code: 'E', message: 'slow' }, retryCount: 1, maxRetries: 3, failedAt: '2026-01-01T00:00:00Z', payload: {} }],
      pagination: { total: 1, limit: 50, offset: 0, hasMore: false },
    });
    mockApi.bulkAbandonDLQ.mockResolvedValue({ success: ['dlq-a'], failed: [] });
    await renderManagement();
    await user.click(await screen.findByRole('checkbox', { name: /^Select deleted integration/ }));
    await user.click(await screen.findByRole('button', { name: 'Stop trying (1)' }));
    expect(mockApi.bulkAbandonDLQ).not.toHaveBeenCalled();
    fireEvent.change(await screen.findByLabelText(/^Why are you stopping/), { target: { value: 'Duplicate' } });
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop trying' }));
    await waitFor(() => expect(mockApi.bulkAbandonDLQ).toHaveBeenCalledWith(['dlq-a'], 'Duplicate'));
  });

  it('lists the details as labels with their values', async () => {
    const user = userEvent.setup();
    const entry = { dlqId: 'dlq-a', traceId: 'trace-a', status: 'pending', direction: 'OUTBOUND', retryStrategy: 'exponential', error: { category: 'TIMEOUT', code: 'E_SLOW', message: 'slow' }, retryCount: 1, maxRetries: 3, failedAt: '2026-01-01T00:00:00Z', payload: {} };
    mockApi.listDLQEntries.mockResolvedValue({ data: [entry], pagination: { total: 1, limit: 50, offset: 0, hasMore: false } });
    mockApi.getDLQEntry.mockResolvedValue(entry);
    await renderManagement();
    await user.click(await screen.findByRole('button', { name: /^Details of/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Dead letter details' });
    const valueFor = (label: string) => within(drawer).getByText(label, { selector: 'dt, dt *' }).closest('dt')?.nextElementSibling;
    expect(valueFor('Tries used')).toHaveTextContent('1 of 3');
    expect(valueFor('Error code')).toHaveTextContent('E_SLOW');
    expect(within(drawer).getByRole('button', { name: 'Copy Dead letter ID' })).toBeInTheDocument();
  });
});
