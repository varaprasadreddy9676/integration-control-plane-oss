import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({
  getSystemLogs: vi.fn(),
  getSystemProcessLogTail: vi.fn(),
  clearSystemLogs: vi.fn(),
  exportSystemLogsToCsv: vi.fn(),
  exportSystemLogsToJson: vi.fn(),
}));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));

import SystemLogsRoute, { extractPollId, filterLogsByStatus, formatBytes, formatDuration } from '../features/system-logs/routes/SystemLogsRoute';

const log = (over: any) => ({ timestamp: '2026-01-01T00:00:00Z', level: 'info', message: 'ok', ...over });

describe('system log helpers', () => {
  it('reads the poll number from a message', () => {
    expect(extractPollId('[POLL #1252] started')).toBe('1252');
    expect(extractPollId('no poll here')).toBeNull();
  });
  it('says durations and sizes in plain units', () => {
    expect(formatDuration('2026-01-01T00:00:00Z', '2026-01-01T00:00:00.500Z')).toBe('500 ms');
    expect(formatDuration('2026-01-01T00:00:00Z', '2026-01-01T00:01:30Z')).toBe('1m 30s');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
  });
  it('filters by status, treating anything but error and warning as fine', () => {
    const logs = [log({ level: 'error' }), log({ level: 'warn' }), log({ level: 'info' })] as any;
    expect(filterLogsByStatus(logs, 'error')).toHaveLength(1);
    expect(filterLogsByStatus(logs, 'ok')).toHaveLength(1);
    expect(filterLogsByStatus(logs, '')).toHaveLength(3);
  });
});

describe('system logs screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
    api.getSystemLogs.mockResolvedValue({ logs: [], stats: { total: 0 }, pollStats: null });
    api.getSystemProcessLogTail.mockResolvedValue({ fileExists: false, lines: [] });
  });

  const renderRoute = () => render(<ThemeProvider><MemoryRouter><SystemLogsRoute /></MemoryRouter></ThemeProvider>);

  it('groups app logs by poll cycle and shows the steps on request', async () => {
    api.getSystemLogs.mockResolvedValue({
      logs: [log({ message: '[POLL #7] started' }), log({ message: '[POLL #7] failed', level: 'error', timestamp: '2026-01-01T00:00:02Z' })],
      stats: { total: 2, error: 1 },
      pollStats: { total: 1, withErrors: 1, withWarnings: 0, healthy: 0 },
    });
    renderRoute();
    expect(await screen.findByText('POLL #7')).toBeInTheDocument();
    expect(screen.getByText('Has errors')).toBeInTheDocument();
    expect(screen.getByText(/1 error · 0 warnings/)).toBeInTheDocument();
  });

  it('says so when there are no application logs', async () => {
    renderRoute();
    expect(await screen.findByText('No application logs found')).toBeInTheDocument();
  });

  it('asks before clearing the current log files', async () => {
    renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Clear log files' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Clear log files for the whole gateway?');
    expect(dialog).toHaveTextContent('in every organization');
    expect(api.clearSystemLogs).not.toHaveBeenCalled();
    api.clearSystemLogs.mockResolvedValue({ archived: 'app.log.archive' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear log files' }));
    await waitFor(() => expect(api.clearSystemLogs).toHaveBeenCalled());
  });

  it('exports with the status filter and reports the number the server wrote', async () => {
    api.getSystemLogs.mockResolvedValue({ logs: [log({ message: '[POLL #7] failed', level: 'error' })], stats: { total: 1, error: 1 }, pollStats: { total: 1, withErrors: 1, withWarnings: 0, healthy: 0 } });
    api.exportSystemLogsToCsv.mockResolvedValue({ written: 4210 });
    renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'With Errors 1, filter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Export filtered (CSV)' }));
    await waitFor(() => expect(api.exportSystemLogsToCsv).toHaveBeenCalledWith(expect.objectContaining({ status: 'error', source: 'app' }), expect.anything()));
    expect(await screen.findByText('Downloaded 4,210 log lines')).toBeInTheDocument();
  });
});
