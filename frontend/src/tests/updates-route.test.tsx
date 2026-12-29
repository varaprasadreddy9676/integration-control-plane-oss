import React from 'react';
import { App } from '@/components/common/controls';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({
  getUpdates: vi.fn(),
  checkForUpdates: vi.fn(),
  applyUpdate: vi.fn(),
  getUpdateLog: vi.fn(),
  restartGateway: vi.fn(),
  getComponentsAvailability: vi.fn(),
  getInstanceVersion: vi.fn(),
  runComponentAction: vi.fn(),
}));
const auth = vi.hoisted(() => ({ role: 'ORG_USER' }));

vi.mock('../services/api', () => api);
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: auth.role } }) }));

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const behind = {
  installed: true, busy: false, stalled: false, state: 'idle', behind: 2,
  current: { sha: A, subject: 'old thing', date: '2026-12-10T00:00:00Z' },
  latest: { sha: B, subject: 'new thing', date: '2026-12-17T00:00:00Z' },
  commits: [{ sha: B, subject: 'Fix the org gate', date: '2026-12-17T00:00:00Z' }, { sha: 'c'.repeat(40), subject: 'Add updates screen', date: '2026-12-16T00:00:00Z' }],
  checkedAt: '2026-12-17T10:00:00Z',
};

async function renderRoute() {
  const { UpdatesRoute } = await import('../features/settings/UpdatesRoute');
  render(
    <ThemeProvider>
      <App>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter>
            <UpdatesRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </App>
    </ThemeProvider>
  );
}

describe('Updates screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.role = 'SUPER_ADMIN';
    api.getUpdates.mockResolvedValue(behind);
    api.getComponentsAvailability.mockResolvedValue({ enabled: false });
    api.getInstanceVersion.mockResolvedValue({ version: '2.1.0', latest: null, updateAvailable: null, updateCheck: 'unavailable' });
  });

  it('is restricted to platform administrators and asks for nothing', async () => {
    auth.role = 'ADMIN';
    await renderRoute();
    expect(await screen.findByText('Access restricted')).toBeInTheDocument();
    expect(api.getUpdates).not.toHaveBeenCalled();
  });

  it('says so plainly when the updater is not installed', async () => {
    api.getUpdates.mockResolvedValue({ installed: false, busy: false, stalled: false });
    await renderRoute();
    expect(await screen.findByText('Updates are not set up on this server')).toBeInTheDocument();
    expect(await screen.findByText('Running now: 2.1.0')).toBeInTheDocument();
    expect(screen.getByText('Could not look up the latest release.')).toBeInTheDocument();
    expect(screen.getByText('For server administrators')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restart the gateway' })).not.toBeInTheDocument();
  });

  it('without the updater, still updates where the server allows it, after asking', async () => {
    api.getUpdates.mockResolvedValue({ installed: false, busy: false, stalled: false });
    api.getComponentsAvailability.mockResolvedValue({ enabled: true });
    api.runComponentAction.mockResolvedValue({ ok: true, result: { installed: A, latest: B, updateAvailable: true } });
    await renderRoute();
    expect(screen.queryByRole('button', { name: 'Update now' })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Check for updates' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Update now' }));
    expect(await screen.findByText(/aaaaaaaa is replaced by bbbbbbbb/)).toBeInTheDocument();
    expect(api.runComponentAction).toHaveBeenCalledTimes(1);
    const buttons = screen.getAllByRole('button', { name: 'Update now' });
    await userEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(api.runComponentAction).toHaveBeenLastCalledWith('update.apply'));
  });

  it('shows what is running, what is new and how many changes', async () => {
    await renderRoute();
    expect(await screen.findByText(/Running now: aaaaaaaa: old thing/)).toBeInTheDocument();
    expect(screen.getByText(/Latest: bbbbbbbb: new thing/)).toBeInTheDocument();
    expect(screen.getByText('2 new changes')).toBeInTheDocument();
    expect(screen.getByText('Fix the org gate')).toBeInTheDocument();
    expect(screen.getByText('Add updates screen')).toBeInTheDocument();
  });

  it('asks before updating and sends the version that was shown', async () => {
    api.applyUpdate.mockResolvedValue({ requested: true, id: 'x' });
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Update now' }));
    expect(await screen.findByText(/restarts for about a minute/)).toBeInTheDocument();
    expect(api.applyUpdate).not.toHaveBeenCalled();
    const buttons = screen.getAllByRole('button', { name: 'Update now' });
    await userEvent.click(buttons[buttons.length - 1]); // the confirm button in the popup
    await waitFor(() => expect(api.applyUpdate).toHaveBeenCalledWith(B));
  });

  it('shows up to date and offers no update button', async () => {
    api.getUpdates.mockResolvedValue({ ...behind, behind: 0, latest: behind.current, commits: [] });
    await renderRoute();
    expect(await screen.findByText('Up to date')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update now' })).not.toBeInTheDocument();
  });

  it('checks for updates on request', async () => {
    api.checkForUpdates.mockResolvedValue({ requested: true, id: 'x' });
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Check for updates' }));
    await waitFor(() => expect(api.checkForUpdates).toHaveBeenCalledTimes(1));
  });

  it('shows progress while updating and blocks starting another run', async () => {
    api.getUpdates.mockResolvedValue({
      ...behind, busy: true, state: 'applying', message: 'Update started',
      steps: [{ name: 'fetch', status: 'done', at: 'x' }, { name: 'backup', status: 'done', at: 'x' }, { name: 'files', status: 'running', at: 'x' }],
    });
    await renderRoute();
    expect(await screen.findByText('Install the new files')).toBeInTheDocument();
    expect(screen.getAllByText('Done')).toHaveLength(2);
    expect(screen.getByText('Working')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update now' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Check for updates' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('asks before restarting the gateway, then requests the restart', async () => {
    api.restartGateway.mockResolvedValue({ requested: true, id: 'x' });
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Restart the gateway' }));
    expect(await screen.findByText(/picks up where it left off/)).toBeInTheDocument();
    expect(api.restartGateway).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(api.restartGateway).toHaveBeenCalledTimes(1));
  });

  it('cannot restart while an update or restart is running', async () => {
    api.getUpdates.mockResolvedValue({ ...behind, busy: true, state: 'restarting', action: 'restart', steps: [{ name: 'restart', status: 'running', at: 'x' }] });
    await renderRoute();
    expect(await screen.findByText('A restart is running')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restart the gateway' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Check it is healthy')).toBeInTheDocument(); // the restart's own steps
    expect(screen.queryByText('Download the new version')).not.toBeInTheDocument(); // not the update's steps
  });

  it('says restarted (not updated) after a restart finished', async () => {
    api.getUpdates.mockResolvedValue({ ...behind, state: 'succeeded', action: 'restart', message: 'Restarted and healthy' });
    await renderRoute();
    expect(await screen.findByText('Restarted')).toBeInTheDocument();
    expect(screen.queryByText('Update installed')).not.toBeInTheDocument();
  });

  it('refreshes on request and never polls by itself', async () => {
    api.getUpdates.mockResolvedValue({ ...behind, busy: true, state: 'applying' });
    await renderRoute();
    expect(await screen.findByText('An update is running')).toBeInTheDocument();
    expect(api.getUpdates).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(api.getUpdates).toHaveBeenCalledTimes(2));
  });

  it('refreshes by itself when the console reconnects after the gateway restarted', async () => {
    const { publishRealtimeEvent } = await import('../services/realtime-events');
    await renderRoute();
    await screen.findByText('2 new changes');
    publishRealtimeEvent({ view: 'all', connected: true });
    await waitFor(() => expect(api.getUpdates).toHaveBeenCalledTimes(2));
  });

  it('says plainly when an update failed and the old version came back', async () => {
    api.getUpdates.mockResolvedValue({ ...behind, state: 'rolled_back', error: 'The stack was not healthy after 240 seconds: backend is restarting', steps: [{ name: 'health', status: 'failed', at: 'x' }] });
    await renderRoute();
    expect(await screen.findByText('The update failed, so the previous version is running again')).toBeInTheDocument();
    expect(screen.getByText(/backend is restarting/)).toBeInTheDocument();
  });

  it('warns when the updater stopped reporting', async () => {
    api.getUpdates.mockResolvedValue({ ...behind, stalled: true, state: 'applying' });
    await renderRoute();
    expect(await screen.findByText('The updater stopped reporting')).toBeInTheDocument();
  });

  it('shows the log on request', async () => {
    api.getUpdateLog.mockResolvedValue({ lines: ['2026-12-17T10:00:00Z $ git fetch', '2026-12-17T10:00:05Z done'] });
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Show the update log' }));
    expect(await screen.findByText('2026-12-17T10:00:05Z done')).toBeInTheDocument();
  });
});
