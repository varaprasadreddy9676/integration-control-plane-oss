import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';
import { describeOperation, type OperationRecord } from '../features/activity/activityState';

const { listMock, cancelMock } = vi.hoisted(() => ({ listMock: vi.fn(), cancelMock: vi.fn() }));
vi.mock('../services/api', () => ({ listOperations: listMock, cancelOperation: cancelMock }));
vi.mock('../services/realtime-events', () => ({ subscribeRealtimeEvents: () => () => undefined }));

import { ActivityCentre } from '../features/activity/ActivityCentre';

const op = (patch: Partial<OperationRecord> = {}): OperationRecord => ({
  id: 'op_1', kind: 'export', scope: { label: 'Export log (CSV)' }, requestedBy: 'u1', state: 'running',
  progress: { done: 12, total: 40 }, message: null, resultLink: null, cancellable: false,
  createdAt: '2026-12-18T10:00:00Z', startedAt: '2026-12-18T10:00:01Z', finishedAt: null, expiresAt: null, ...patch,
});

const mount = (open = true) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter>
          <ActivityCentre open={open} onOpenChange={() => undefined} />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe('describeOperation', () => {
  it('says what each state means, in plain words', () => {
    expect(describeOperation(op({ state: 'requested' })).label).toBe('Waiting to start');
    expect(describeOperation(op({ state: 'running' })).label).toBe('Running');
    expect(describeOperation(op({ state: 'completed' })).label).toBe('Completed');
    expect(describeOperation(op({ state: 'partially_completed' })).label).toBe('Partly completed');
    expect(describeOperation(op({ state: 'failed' })).label).toBe('Failed');
    expect(describeOperation(op({ state: 'cancelled' })).label).toBe('Cancelled');
    expect(describeOperation(op({ state: 'not_started' })).label).toBe('Did not start');
    expect(describeOperation(op({ state: 'outcome_unknown' })).label).toBe('Outcome unknown');
  });
  it('shows progress as counts, and never a percentage it cannot know', () => {
    expect(describeOperation(op()).progress).toBe('12 of 40');
    expect(describeOperation(op({ progress: { done: 12, total: null } })).progress).toBe('12 done');
    expect(describeOperation(op({ progress: { done: null, total: null } })).progress).toBe('');
  });
  it('only offers a result link when the operation finished and has one', () => {
    expect(describeOperation(op({ state: 'running', resultLink: '/x' })).showLink).toBe(false);
    expect(describeOperation(op({ state: 'completed', resultLink: '/x' })).showLink).toBe(true);
    expect(describeOperation(op({ state: 'completed', resultLink: null })).showLink).toBe(false);
    expect(describeOperation(op({ state: 'failed', resultLink: '/x' })).showLink).toBe(false);
  });
  it('treats an unknown outcome as needing a look, not as success', () => {
    expect(describeOperation(op({ state: 'outcome_unknown' })).tone).toBe('warning');
  });
});

describe('ActivityCentre', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
  });
  afterEach(cleanup);

  it('lists what is running, then what finished recently, with scope and progress', async () => {
    listMock.mockResolvedValue({
      running: [op()],
      recent: [op({ id: 'op_2', scope: { label: 'Bulk: Create integrations' }, kind: 'bulk', state: 'partially_completed', progress: { done: 2, total: 3 }, message: '1 failed' })],
    });
    mount();
    expect(await screen.findByText('Export log (CSV)')).toBeTruthy();
    expect(screen.getByText('12 of 40')).toBeTruthy();
    expect(screen.getByText('Bulk: Create integrations')).toBeTruthy();
    expect(screen.getByText('Partly completed')).toBeTruthy();
    expect(screen.getByText('1 failed')).toBeTruthy();
  });

  it('shows the operation id so it can be quoted', async () => {
    listMock.mockResolvedValue({ running: [op({ id: 'op_abc123' })], recent: [] });
    mount();
    expect(await screen.findByText(/op_abc123/)).toBeTruthy();
  });

  it('says plainly when nothing is happening', async () => {
    listMock.mockResolvedValue({ running: [], recent: [] });
    mount();
    expect(await screen.findByText('Nothing is running and nothing has finished recently.')).toBeTruthy();
  });

  it('survives a reload: a new mount reads the same records from the server', async () => {
    listMock.mockResolvedValue({ running: [op()], recent: [] });
    const first = mount();
    await screen.findByText('Export log (CSV)');
    first.unmount();
    mount();
    expect(await screen.findByText('Export log (CSV)')).toBeTruthy();
    expect(listMock).toHaveBeenCalledTimes(2);
  });

  it('links a finished export to its result, and a downloadable result as a plain link', async () => {
    listMock.mockResolvedValue({ running: [], recent: [op({ state: 'completed', resultLink: '/scheduled-jobs/j1', scope: { label: 'Run: Nightly sync' }, kind: 'job_run' })] });
    mount();
    const link = await screen.findByRole('link', { name: /open result/i });
    expect(link.getAttribute('href')).toBe('/scheduled-jobs/j1');
  });

  it('cancel is only offered where it is possible, asks first, and says nothing already done is undone', async () => {
    listMock.mockResolvedValue({ running: [op({ kind: 'held_release', cancellable: true, scope: { label: 'Release held events: Orders' } }), op({ id: 'op_9', scope: { label: 'Bulk: Update integrations' }, kind: 'bulk' })], recent: [] });
    cancelMock.mockResolvedValue({ cancelled: true, done: 12, total: 40 });
    mount();
    await screen.findByText('Release held events: Orders');
    expect(screen.getAllByRole('button', { name: /^cancel/i })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /^cancel/i }));
    expect(screen.getByText(/already done is not undone/i)).toBeTruthy();
    expect(cancelMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /yes, cancel/i }));
    await waitFor(() => expect(cancelMock).toHaveBeenCalledWith('op_1'));
  });

  it('says so when the list cannot be read, and does not pretend it is empty', async () => {
    listMock.mockRejectedValue(new Error('offline'));
    mount();
    expect(await screen.findByText(/could not load background activity/i)).toBeTruthy();
    expect(screen.queryByText('Nothing is running and nothing has finished recently.')).toBeNull();
  });
});
