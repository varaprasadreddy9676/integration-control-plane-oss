import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ComponentsRoute } from '../features/admin/ComponentsRoute';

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
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('renders each component card with live degraded and enabled states', async () => {
    render(<ComponentsRoute />);
    expect(await screen.findByRole('heading', { name: 'ClickHouse' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Backups' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Updates' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Services' })).toBeInTheDocument();
    expect(screen.getByText('Step runner')).toBeInTheDocument();
    expect(screen.getByText(/Degraded · MongoDB is serving log reads/)).toBeInTheDocument();
    expect(screen.getByText(/log copy lag 3 min/)).toBeInTheDocument();
    expect(screen.getByText(/mongo-20261201T000000Z\.archive\.gz · 2 KiB/)).toBeInTheDocument();
  });

  it('shows manual commands when the agent is off', async () => {
    api.availability = { enabled: false, backupsEnabled: true, clickhouseEnabled: false };
    render(<ComponentsRoute />);
    expect(await screen.findByText('Actions are turned off on this install. Each action has a command you can run on the server instead.')).toBeInTheDocument();
    expect(screen.queryByText(/docker compose --env-file \.env .*docker-compose\.demo\.yml up -d clickhouse/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show the manual commands' }));
    expect(screen.getByText(/docker compose --env-file \.env .*docker-compose\.demo\.yml up -d clickhouse/)).toBeInTheDocument();
  });

  it('confirms an action and shows the real action result', async () => {
    render(<ComponentsRoute />);
    fireEvent.click(await screen.findByRole('button', { name: 'Disable ClickHouse' }));
    await waitFor(() => expect(api.run).toHaveBeenCalledWith('clickhouse.disable', undefined, undefined));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Switch log reads to MongoDB'));
    expect(await screen.findByText('operation completed')).toBeInTheDocument();
  });

  it('requires typing RESET before resetting demo data', async () => {
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('RESET');
    render(<ComponentsRoute />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reset demo data' }));
    await waitFor(() => expect(api.run).toHaveBeenCalledWith('reset-demo-data', 'RESET', undefined));
    expect(prompt).toHaveBeenCalledWith(expect.stringContaining('Type RESET to continue.'));
  });

  it('shows the operation error and a concrete repair command', async () => {
    api.run.mockImplementation(async (action: string) => {
      if (action === 'clickhouse.disable') throw new Error('ClickHouse could not be restarted.');
      return action === 'status' ? { result: { services: [] } } : { result: { backups: [] } };
    });
    render(<ComponentsRoute />);
    fireEvent.click(await screen.findByRole('button', { name: 'Disable ClickHouse' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('ClickHouse could not be restarted. Check the suggested command or run sudo /opt/icp/deploy/demo/doctor.sh.');
  });
});
