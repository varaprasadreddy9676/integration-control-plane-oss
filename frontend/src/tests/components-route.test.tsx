import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Modal } from '@/components/common/controls';
import { MemoryRouter } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ThemeProvider } from '../app/theme-provider';
import { ComponentsRoute } from '../features/admin/ComponentsRoute';

import { getComponentsAvailability } from '../services/api';

const api = vi.hoisted(() => ({
  availability: { enabled: true, backupsEnabled: false, clickhouseEnabled: true },
  run: vi.fn(), download: vi.fn(),
}));
const health = vi.hoisted(() => ({
  data: { checks: { clickhouse: { status: 'warning' }, logCopyLag: { status: 'warning', seconds: 180 }, stageRunner: { status: 'critical' } }, logShipper: { lagSeconds: 180 } },
}));

vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'SUPER_ADMIN' } }) }));
vi.mock('../features/system-status/useGatewayHealth', () => ({ useGatewayHealth: () => ({ data: health.data }) }));
vi.mock('../services/api', () => ({
  getComponentsAvailability: vi.fn(async () => api.availability),
  runComponentAction: (...args: unknown[]) => api.run(...args),
  downloadComponentBackup: (...args: unknown[]) => api.download(...args),
}));

describe('ComponentsRoute', () => {
  beforeEach(() => {
    api.availability = { enabled: true, backupsEnabled: false, clickhouseEnabled: true };
    api.run.mockImplementation(async (action: string) => action === 'status'
      ? { result: { services: [{ Service: 'backend', Health: 'healthy' }, { Service: 'stage-runner', State: 'running' }, { Service: 'mongodb', Health: 'healthy' }] } }
      : action === 'backups.list' ? { result: { backups: [{ name: 'mongo-20261201T000000Z.archive.gz', sizeBytes: 2048, modifiedAt: '2026-12-01T00:00:00Z' }] } }
        : { result: { output: 'operation completed' } });
  });

  afterEach(() => { Modal.destroyAll(); cleanup(); vi.clearAllMocks(); });

  const open = () => render(<ThemeProvider><MemoryRouter><ComponentsRoute /></MemoryRouter></ThemeProvider>);

  it('shows the services and leaves updates and backups to their own pages', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'Services' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Restart Script runner' })).toBeInTheDocument();
    expect(screen.getByText(/so logs are read from MongoDB for now/)).toHaveTextContent('The copy is 3 min behind.');
    expect(screen.getByRole('button', { name: 'Open Updates and restart' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Check for updates|Apply update/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Go to Backups' })).toBeInTheDocument();
    expect(screen.getByText('Extra database copies on this server')).toBeInTheDocument();
    expect(screen.getByText(/mongo-20261201T000000Z\.archive\.gz · 2 KiB/)).toBeInTheDocument();
  });

  it('shows a command next to its own button when actions are off', async () => {
    api.availability = { enabled: false, backupsEnabled: true, clickhouseEnabled: false };
    open();
    expect(await screen.findByText('This console cannot restart services on this server')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on ClickHouse' })).toBeNull();
    expect(document.body.textContent).not.toMatch(/up -d clickhouse/);
    fireEvent.click(screen.getByRole('button', { name: 'Show command: Turn on ClickHouse' }));
    expect(document.body.textContent).toMatch(/docker compose --env-file \.env .*docker-compose\.demo\.yml up -d clickhouse/);
    expect(document.body.textContent).not.toMatch(/\/opt\/icp/);
    expect(api.run).not.toHaveBeenCalled();
  });

  it('offers Try again when the page cannot load', async () => {
    vi.mocked(getComponentsAvailability).mockRejectedValueOnce(new Error('offline'));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Restart MongoDB' })).toBeInTheDocument();
  });

  it('confirms an action and says in a sentence that it finished', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off ClickHouse' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Logs are read from MongoDB again');
    expect(api.run).not.toHaveBeenCalledWith('clickhouse.disable', undefined);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off ClickHouse' }));
    await waitFor(() => expect(api.run).toHaveBeenCalledWith('clickhouse.disable', undefined));
    expect(await screen.findByText('ClickHouse is off. Logs are read from MongoDB.')).toBeInTheDocument();
    expect(screen.queryByText('operation completed')).toBeNull();
  });

  it('requires typing RESET before resetting demo data', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Reset demo data' }));
    const dialog = await screen.findByRole('alertdialog');
    const reset = within(dialog).getByRole('button', { name: 'Reset' });
    expect(reset).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Type RESET to continue'), { target: { value: 'reset' } });
    expect(reset).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Type RESET to continue'), { target: { value: 'RESET' } });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Reset' })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(api.run).toHaveBeenCalledWith('reset-demo-data', 'RESET'));
  });

  it('says what failed, and does not call it a failure when the restart cut the connection', async () => {
    let failure = new Error('ClickHouse could not be restarted.');
    api.run.mockImplementation(async (action: string) => {
      if (action === 'clickhouse.disable') throw failure;
      return action === 'status' ? { result: { services: [] } } : { result: { backups: [] } };
    });
    open();
    const turnOff = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Turn off ClickHouse' }));
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn off ClickHouse' }));
    };
    await turnOff();
    expect(await screen.findByText('“Turn off ClickHouse” did not finish')).toBeInTheDocument();
    expect(screen.getByText(/ClickHouse could not be restarted\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    failure = Object.assign(new Error('Network error'), { name: 'NetworkError' });
    await turnOff();
    expect(await screen.findByText('The result of “Turn off ClickHouse” is not known yet')).toBeInTheDocument();
  });
});
