import React from 'react';
import { App } from '@/components/common/controls';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({
  getGatewayHealth: vi.fn(),
  getInstanceSettings: vi.fn(),
  updateInstanceSetting: vi.fn(),
  getUpdates: vi.fn(),
  restartGateway: vi.fn(),
}));
const auth = vi.hoisted(() => ({ role: 'ORG_USER' }));

vi.mock('../services/api', () => api);
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: auth.role } }) }));
vi.mock('../utils/auth-storage', () => ({ getAuthToken: () => 'token' }));

const setting = (value: boolean | null) => ({ settings: [{ key: 'sendingPaused', label: 'Pause sending', type: 'boolean', applies: 'restart', value, isSecret: false }] });
const health = (paused: boolean) => ({ sending: { paused } });
const updaterInstalled = { installed: true, busy: false, stalled: false };

async function renderRoute() {
  const { SendingRoute } = await import('../features/settings/SendingRoute');
  render(
    <ThemeProvider>
      <App>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter>
            <SendingRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </App>
    </ThemeProvider>
  );
}
const confirmButton = (name: string) => {
  const buttons = screen.getAllByRole('button', { name });
  return buttons[buttons.length - 1]; // the popup's confirm button
};

describe('Sending screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.role = 'SUPER_ADMIN';
    api.getGatewayHealth.mockResolvedValue(health(false));
    api.getInstanceSettings.mockResolvedValue(setting(false));
    api.getUpdates.mockResolvedValue(updaterInstalled);
    api.updateInstanceSetting.mockResolvedValue({ setting: {} });
    api.restartGateway.mockResolvedValue({ requested: true, id: 'x' });
  });

  it('is restricted to platform administrators and asks for nothing', async () => {
    auth.role = 'ADMIN';
    await renderRoute();
    expect(await screen.findByText('Access restricted')).toBeInTheDocument();
    expect(api.getInstanceSettings).not.toHaveBeenCalled();
    expect(api.getUpdates).not.toHaveBeenCalled();
  });

  it('shows that sending is on and offers to pause it', async () => {
    await renderRoute();
    expect(await screen.findByText('Sending', { selector: 'span' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Pause sending' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume sending' })).not.toBeInTheDocument();
  });

  it('asks first, then saves the pause and restarts the gateway', async () => {
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Pause sending' }));
    expect(await screen.findByText(/comes back paused/)).toBeInTheDocument();
    expect(api.updateInstanceSetting).not.toHaveBeenCalled();
    await userEvent.click(confirmButton('Pause sending'));
    await waitFor(() => expect(api.updateInstanceSetting).toHaveBeenCalledWith('sendingPaused', true));
    await waitFor(() => expect(api.restartGateway).toHaveBeenCalledTimes(1));
  });

  it('shows paused in plain words and resumes after a warning about other gateways', async () => {
    api.getGatewayHealth.mockResolvedValue(health(true));
    api.getInstanceSettings.mockResolvedValue(setting(true));
    await renderRoute();
    expect(await screen.findByText('Paused')).toBeInTheDocument();
    expect(screen.getByText(/wait and are picked up when you resume/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Resume sending' }));
    expect(await screen.findByText(/no other gateway is reading the same sources/)).toBeInTheDocument();
    await userEvent.click(confirmButton('Resume sending'));
    await waitFor(() => expect(api.updateInstanceSetting).toHaveBeenCalledWith('sendingPaused', false));
    await waitFor(() => expect(api.restartGateway).toHaveBeenCalledTimes(1));
  });

  it('without the host updater it saves the choice and says a restart is needed', async () => {
    api.getUpdates.mockResolvedValue({ installed: false, busy: false, stalled: false });
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Pause sending' }));
    // Said before saving: nothing stops until someone restarts the server.
    expect(await screen.findByText(/keeps sending until a server administrator restarts it manually/)).toBeInTheDocument();
    expect(screen.queryByText(/The gateway restarts for about a minute/)).not.toBeInTheDocument();
    api.getInstanceSettings.mockResolvedValue(setting(true));
    await userEvent.click(confirmButton('Pause sending'));
    await waitFor(() => expect(api.updateInstanceSetting).toHaveBeenCalledWith('sendingPaused', true));
    expect(api.restartGateway).not.toHaveBeenCalled();
    expect(await screen.findByText(/Saved, but nothing has changed yet/)).toBeInTheDocument();
    expect(await screen.findByText('Pausing is saved but not in effect yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'How to restart' })).toBeInTheDocument();
  });

  it('does not claim that the gateway is sending when its state cannot be read', async () => {
    api.getGatewayHealth.mockRejectedValue(new Error('offline'));
    await renderRoute();
    expect(await screen.findByText('Could not check whether the gateway is sending')).toBeInTheDocument();
    expect(screen.queryByText(/The gateway is delivering/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause sending' })).not.toBeInTheDocument();
    api.getGatewayHealth.mockResolvedValue(health(false));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/The gateway is delivering/)).toBeInTheDocument();
  });

  it('shows a saved but not applied pause, can restart now, and can undo without restarting', async () => {
    api.getInstanceSettings.mockResolvedValue(setting(true)); // saved: paused, running: sending
    await renderRoute();
    expect(await screen.findByText('Pausing is saved but not in effect yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause sending' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Undo the saved change' }));
    await userEvent.click(confirmButton('Cancel it'));
    await waitFor(() => expect(api.updateInstanceSetting).toHaveBeenCalledWith('sendingPaused', false));
    expect(api.restartGateway).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Restart now to apply' }));
    await waitFor(() => expect(api.restartGateway).toHaveBeenCalledTimes(1));
  });

  it('cannot be changed while the gateway is restarting', async () => {
    api.getUpdates.mockResolvedValue({ installed: true, busy: true, stalled: false, state: 'restarting' });
    await renderRoute();
    expect(await screen.findByText('The gateway is restarting')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause sending' })).toHaveAttribute('aria-disabled', 'true');
  });
});
