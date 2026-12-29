import React from 'react';
import { App } from '@/components/common/controls';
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
  restoreBackup: vi.fn(),
  removeRestorePreview: vi.fn(),
  getLogCleanupPreview: vi.fn(),
  runLogCleanup: vi.fn(),
}));
const auth = vi.hoisted(() => ({ role: 'ORG_USER' }));

vi.mock('../services/api', () => api);
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: auth.role } }) }));

const overview = {
  settings: { enabled: false, timeOfDay: '02:30', destination: { type: 'local', path: '/backups' }, keepStateCopies: 14, keepLogDays: 35, restoreCheck: true, logRetentionDays: null },
  destinationTypes: ['local'],
  restorePoints: [{ name: 'baseline-1.icpbackup.gz', bytes: 900_000_000, modifiedAt: '2026-12-01T00:00:00Z' }, { name: 'state-1.icpbackup.gz', bytes: 72_000_000, modifiedAt: '2026-12-15T00:00:00Z' }],
  restores: [],
  cleanups: [],
  running: false,
  serverUtcOffsetMinutes: undefined,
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

async function choosePlace(name: RegExp) {
  await userEvent.click(screen.getByRole('combobox', { name: /Where to keep backups/ }));
  await userEvent.click(await screen.findByRole('option', { name }));
}

describe('Backups screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.role = 'SUPER_ADMIN';
    api.getBackups.mockResolvedValue(overview);
  });

  it('says in one place that backups work, when the last and next ones are, and where they are kept', async () => {
    const destination = { type: 's3', bucket: 'my-backups', region: 'ap-south-1', prefix: 'gateway', endpoint: null, accessKeyId: 'AKIA', hasSecretKey: true };
    api.getBackups.mockResolvedValue({ ...overview, settings: { ...overview.settings, enabled: true, destination }, alertOrgId: 33 });
    await renderRoute();
    expect(await screen.findByText('Backups are working')).toBeInTheDocument();
    expect(screen.getByText(/Amazon S3, bucket my-backups, folder gateway/)).toBeInTheDocument();
    expect(screen.queryByText('Your backups are only on this server')).not.toBeInTheDocument();
    expect(screen.queryByText('No one would be alerted if a backup fails')).not.toBeInTheDocument();
  });

  it('warns when the backups would be lost together with the server', async () => {
    api.getBackups.mockResolvedValue({ ...overview, settings: { ...overview.settings, enabled: true }, alertOrgId: 33 });
    await renderRoute();
    expect(await screen.findByText('Your backups are only on this server')).toBeInTheDocument();
  });

  it('sets up Amazon S3: tests it first, then saves', async () => {
    api.testBackupDestination.mockResolvedValue({ ok: true, message: 'Wrote, read and removed a test file' });
    api.updateBackupSettings.mockResolvedValue({ settings: overview.settings });
    await renderRoute();
    await screen.findByText('Done');
    await choosePlace(/^Amazon S3$/);
    await userEvent.type(screen.getByLabelText(/Bucket name/), 'my-backups');
    await userEvent.type(screen.getByLabelText(/^Region/), 'ap-south-1');
    await userEvent.type(screen.getByLabelText(/Access key ID/), 'AKIA');
    await userEvent.type(screen.getByLabelText(/Secret access key/), 'secret');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const destination = { type: 's3', bucket: 'my-backups', region: 'ap-south-1', prefix: '', endpoint: null, accessKeyId: 'AKIA', secretAccessKey: 'secret' };
    await waitFor(() => expect(api.updateBackupSettings).toHaveBeenCalledWith(expect.objectContaining({ destination })));
    expect(api.testBackupDestination).toHaveBeenCalledWith(destination);
  });

  it('sets up Azure Blob Storage with its own words, and keeps a saved key', async () => {
    api.testBackupDestination.mockResolvedValue({ ok: true, message: 'Wrote, read and removed a test file' });
    api.updateBackupSettings.mockResolvedValue({ settings: overview.settings });
    await renderRoute();
    await screen.findByText('Done');
    await choosePlace(/^Azure Blob Storage$/);
    expect(screen.queryByLabelText(/Bucket name/)).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Storage account name/), 'mybackups');
    await userEvent.type(screen.getByLabelText(/Container name/), 'gateway');
    await userEvent.type(screen.getByLabelText(/^Access key/), 'a2V5');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const destination = { type: 'azure', account: 'mybackups', container: 'gateway', prefix: '', endpoint: null, accountKey: 'a2V5' };
    await waitFor(() => expect(api.updateBackupSettings).toHaveBeenCalledWith(expect.objectContaining({ destination })));
    expect(api.testBackupDestination).toHaveBeenCalledWith(destination);
  });

  it('shows where Azure backups are kept and that a key is saved', async () => {
    const destination = { type: 'azure', account: 'mybackups', container: 'gateway', prefix: 'icp', endpoint: null, hasSecretKey: true };
    api.getBackups.mockResolvedValue({ ...overview, settings: { ...overview.settings, enabled: true, destination }, alertOrgId: 33 });
    await renderRoute();
    expect(await screen.findByText(/Azure Blob Storage, account mybackups, container gateway, folder icp/)).toBeInTheDocument();
    expect(screen.getByText('A key is saved. Leave this empty to keep it.')).toBeInTheDocument();
  });

  it('does not save a place that does not work', async () => {
    api.testBackupDestination.mockResolvedValue({ ok: false, message: 'There is no bucket with this name.' });
    await renderRoute();
    await screen.findByText('Done');
    await choosePlace(/^Amazon S3$/);
    await userEvent.type(screen.getByLabelText(/Bucket name/), 'missing');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Connection does not work')).toBeInTheDocument();
    expect(api.updateBackupSettings).not.toHaveBeenCalled();
  });

  it('says when the storage cannot be read', async () => {
    api.getBackups.mockResolvedValue({ ...overview, restorePoints: [], destinationError: 'The storage did not answer in time.' });
    await renderRoute();
    expect(await screen.findByText('The backup storage cannot be read')).toBeInTheDocument();
  });

  it('warns when there is nobody to alert', async () => {
    api.getBackups.mockResolvedValue({ ...overview, settings: { ...overview.settings, enabled: true }, alertOrgId: null });
    await renderRoute();
    expect(await screen.findByText('No one would be alerted if a backup fails')).toBeInTheDocument();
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
    await userEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('Connection does not work')).toBeInTheDocument();
    expect(screen.getByText('Cannot write to this folder: EACCES')).toBeInTheDocument();
  });

  it('starts a backup by hand', async () => {
    api.runBackupNow.mockResolvedValue({ started: true, message: 'Backup started' });
    await renderRoute();
    await screen.findByText('Done');
    await userEvent.click(screen.getByRole('button', { name: 'Back up now' }));
    await waitFor(() => expect(api.runBackupNow).toHaveBeenCalledTimes(1));
  });

  it('restores into a separate copy without asking', async () => {
    api.restoreBackup.mockResolvedValue({ started: true, message: 'Restore started' });
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Restore options' }));
    await userEvent.click(screen.getByRole('button', { name: 'Make a separate copy' }));
    await waitFor(() => expect(api.restoreBackup).toHaveBeenCalledWith({ live: false }));
  });

  it('asks before adding records back into live data, and says nothing existing is changed', async () => {
    api.restoreBackup.mockResolvedValue({ started: true, message: 'Restore started' });
    await renderRoute();
    await screen.findByText('Done');
    await userEvent.click(screen.getByRole('button', { name: 'Restore options' }));
    await userEvent.click(screen.getByRole('button', { name: 'Bring back missing records' }));
    expect(await screen.findByText(/left exactly as they are/)).toBeInTheDocument();
    expect(api.restoreBackup).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Add them back' }));
    await waitFor(() => expect(api.restoreBackup).toHaveBeenCalledWith({ live: true }));
  });

  it('shows how many old log rows would go, and removes them only after a confirmation', async () => {
    api.getBackups.mockResolvedValue({ ...overview, settings: { ...overview.settings, logRetentionDays: 90 } });
    api.getLogCleanupPreview.mockResolvedValue({ preview: { days: 90, olderThan: '2026-09-16T00:00:00Z', counts: { execution_logs: 1200 }, total: 1200 } });
    api.runLogCleanup.mockResolvedValue({ cleanup: { deleted: { execution_logs: 1200 } } });
    await renderRoute();
    await screen.findByText(/Logs older than 90 days are removed/);
    await userEvent.click(screen.getByRole('button', { name: 'See what would be removed' }));
    expect(await screen.findByText('1,200 log rows are older than 90 days')).toBeInTheDocument();
    expect(api.runLogCleanup).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Remove them now' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.runLogCleanup).toHaveBeenCalledTimes(1));
  });

  it('saves "never remove old logs" as null', async () => {
    api.updateBackupSettings.mockResolvedValue({ settings: overview.settings });
    await renderRoute();
    await screen.findByText('Done');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateBackupSettings).toHaveBeenCalledWith(expect.objectContaining({ logRetentionDays: null })));
  });
});
