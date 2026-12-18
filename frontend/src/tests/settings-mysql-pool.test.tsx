import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({ getAdminMysqlPool: vi.fn(), updateAdminMysqlPool: vi.fn(), testAdminMysqlPool: vi.fn() }));
vi.mock('../services/api', () => api);
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'SUPER_ADMIN' } }) }));

async function renderRoute() {
  const { MysqlPoolSettingsRoute } = await import('../features/settings/MysqlPoolSettingsRoute');
  render(<ThemeProvider><MemoryRouter><MysqlPoolSettingsRoute /></MemoryRouter></ThemeProvider>);
}

describe('MySQL shared pool settings (Astryx)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('asks for what is missing and sends nothing', async () => {
    api.getAdminMysqlPool.mockResolvedValue({ isConfigured: false, config: null });
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: /Test connection/ }));
    expect(await screen.findByText('Host is required')).toBeInTheDocument();
    expect(screen.getByText('Username is required')).toBeInTheDocument();
    expect(screen.getByText('Password is required')).toBeInTheDocument();
    expect(screen.getByText('Database name is required')).toBeInTheDocument();
    expect(api.testAdminMysqlPool).not.toHaveBeenCalled();
    expect(api.updateAdminMysqlPool).not.toHaveBeenCalled();
  });

  it('shows saved details but never the saved password', async () => {
    api.getAdminMysqlPool.mockResolvedValue({ isConfigured: true, config: { host: 'db.example.com', port: 3307, user: 'svc', database: 'orders_test', password: 'x' } });
    await renderRoute();
    expect(await screen.findByText('db.example.com:3307')).toBeInTheDocument();
    expect(screen.getByText('****')).toBeInTheDocument();
    expect((screen.getByLabelText(/^Password/) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/^Host/) as HTMLInputElement).value).toBe('db.example.com');
  });

  it('saves the typed values and says it worked', async () => {
    api.getAdminMysqlPool.mockResolvedValue({ isConfigured: false, config: null });
    api.updateAdminMysqlPool.mockResolvedValue({ success: true, message: 'MySQL pool configuration saved.' });
    await renderRoute();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(/^Host/), 'db.example.com');
    await user.type(screen.getByLabelText(/^Username/), 'svc');
    await user.type(screen.getByLabelText(/^Password/), 'fixture-only');
    await user.type(screen.getByLabelText(/^Database/), 'orders_test');
    await user.click(screen.getByRole('button', { name: /Save and apply/ }));
    await waitFor(() => expect(api.updateAdminMysqlPool).toHaveBeenCalledWith(expect.objectContaining({ host: 'db.example.com', user: 'svc', database: 'orders_test', port: 3306 })));
    expect(await screen.findByText('MySQL pool configuration saved.')).toBeInTheDocument();
  });

  it('says so when settings cannot be loaded, and offers a retry', async () => {
    api.getAdminMysqlPool.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ isConfigured: false, config: null });
    await renderRoute();
    expect(await screen.findByText('Could not load shared pool settings')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByLabelText(/^Host/)).toBeInTheDocument();
  });
});
