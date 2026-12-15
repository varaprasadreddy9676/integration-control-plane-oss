import React from 'react';
import { App } from 'antd';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({
  getBackups: vi.fn(),
  updateBackupSettings: vi.fn(),
  testBackupDestination: vi.fn(),
  runBackupNow: vi.fn(),
}));
const auth = vi.hoisted(() => ({ role: 'ORG_USER' }));

vi.mock('../services/api', () => api);
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: auth.role } }) }));

const overview = {
  settings: { enabled: false, timeOfDay: '02:30', destination: { type: 'local', path: '/backups' }, keepStateCopies: 14, keepLogDays: 35, restoreCheck: true },
  destinationTypes: ['local'],
  running: false,
  nextRunAt: null,
  lastResult: null,
  runs: [
    { _id: 'r1', startedAt: '2026-12-15T21:00:00.000Z', trigger: 'manual', status: 'ok', items: [{ kind: 'state', name: 's', bytes: 72_000_000, check: { ok: true, message: 'ok' } }] },
    { _id: 'r2', startedAt: '2026-12-14T21:00:00.000Z', trigger: 'schedule', status: 'warning', items: [{ kind: 'state', name: 's', bytes: 1000, check: { ok: false, message: 'integrations: saved 3, restored 2' } }] },
  ],
};

async function renderRoute() {
  const { BackupsRoute } = await import('../features/settings/BackupsRoute');
  render(
    <ThemeProvider>
      <App>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter>
            <BackupsRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </App>
    </ThemeProvider>
  );
}

describe('Backups screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.role = 'SUPER_ADMIN';
    api.getBackups.mockResolvedValue(overview);
  });

  it('is restricted to platform administrators and asks for nothing', async () => {
    auth.role = 'ADMIN';
    await renderRoute();
    expect(await screen.findByText('Access restricted')).toBeInTheDocument();
    expect(api.getBackups).not.toHaveBeenCalled();
  });

  it('says backups are off and shows recent backups in plain words', async () => {
    await renderRoute();
    expect(await screen.findByText('Backups are off')).toBeInTheDocument();
    expect(await screen.findByText('Done')).toBeInTheDocument();
    expect(screen.getByText('Needs attention')).toBeInTheDocument();
    expect(screen.getByText('Restored and matched')).toBeInTheDocument();
    expect(screen.getByText('Failed: integrations: saved 3, restored 2')).toBeInTheDocument();
    expect(screen.getByText('72 MB')).toBeInTheDocument();
  });

  it('saves the settings as entered', async () => {
    api.updateBackupSettings.mockResolvedValue({ settings: overview.settings });
    await renderRoute();
    await screen.findByText('Done');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateBackupSettings).toHaveBeenCalledTimes(1));
    expect(api.updateBackupSettings).toHaveBeenCalledWith(expect.objectContaining({
      timeOfDay: '02:30', keepStateCopies: 14, keepLogDays: 35, restoreCheck: true, destination: { type: 'local', path: '/backups' },
    }));
  });

  it('tests the place and shows why it fails', async () => {
    api.testBackupDestination.mockResolvedValue({ ok: false, message: 'Cannot write to this folder: EACCES' });
    await renderRoute();
    await screen.findByText('Done');
    await userEvent.click(screen.getByRole('button', { name: 'Test this place' }));
    expect(await screen.findByText('This place does not work')).toBeInTheDocument();
    expect(screen.getByText('Cannot write to this folder: EACCES')).toBeInTheDocument();
  });

  it('starts a backup by hand', async () => {
    api.runBackupNow.mockResolvedValue({ started: true, message: 'Backup started' });
    await renderRoute();
    await screen.findByText('Done');
    await userEvent.click(screen.getByRole('button', { name: 'Back up now' }));
    await waitFor(() => expect(api.runBackupNow).toHaveBeenCalledTimes(1));
  });
});
