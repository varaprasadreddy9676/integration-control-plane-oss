import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({ listSenderProfiles: vi.fn(), createSenderProfile: vi.fn(), updateSenderProfile: vi.fn(), deleteSenderProfile: vi.fn() }));
vi.mock('../services/api', () => api);
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 7 }) }));

const profile = (patch = {}) => ({
  id: 'p1', orgId: 7, key: 'billing', name: 'Billing mailbox', fromEmail: 'billing@example.test', aliases: ['ar@example.test'],
  channel: 'EMAIL', provider: 'SMTP', providerConfig: { host: 'smtp.example.test', port: 587, username: 'billing', password: 'fixture', secure: false },
  isDefault: true, isActive: true, updatedAt: '2026-12-01T10:00:00Z', ...patch,
});

async function renderRoute() {
  const { SenderProfilesRoute, validateProfile } = await import('../features/settings/SenderProfilesRoute');
  render(
    <ThemeProvider><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><SenderProfilesRoute /></MemoryRouter></QueryClientProvider></ThemeProvider>
  );
  return { validateProfile };
}

describe('Sender profiles (Astryx)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
  });

  it('lists profiles as configuration rows, problems first, with the default marked', async () => {
    api.listSenderProfiles.mockResolvedValue([profile(), profile({ id: 'p2', name: 'Old mailbox', isActive: false, isDefault: false })]);
    await renderRoute();
    const rows = await screen.findAllByRole('article');
    expect(within(rows[0]).getByText('Inactive')).toBeInTheDocument();
    expect(within(rows[1]).getByText('SMTP · default')).toBeInTheDocument();
  });

  it('says what to do when there are none', async () => {
    api.listSenderProfiles.mockResolvedValue([]);
    await renderRoute();
    expect(await screen.findByText('No sender profiles yet.')).toBeInTheDocument();
  });

  it('says so when they cannot be loaded, and offers a retry', async () => {
    api.listSenderProfiles.mockRejectedValueOnce(new Error('down')).mockResolvedValue([profile()]);
    await renderRoute();
    expect(await screen.findByText('Could not load sender profiles')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Billing mailbox')).toBeInTheDocument();
  });

  it('checks the form and creates nothing until it is valid', async () => {
    api.listSenderProfiles.mockResolvedValue([]);
    const { validateProfile } = await renderRoute();
    expect(validateProfile({ key: '', name: '', fromEmail: 'nope', aliasesText: '', provider: 'SMTP', isDefault: false, isActive: true, host: '', port: null, username: '', password: '', secure: false }))
      .toEqual({ key: 'Key is required', name: 'Name is required', fromEmail: 'Valid from email is required', host: 'SMTP host is required', port: 'Port is required', username: 'Username is required', password: 'Password is required' });
    await userEvent.click((await screen.findAllByRole('button', { name: 'Add sender profile' }))[0]);
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Key is required')).toBeInTheDocument();
    expect(api.createSenderProfile).not.toHaveBeenCalled();
  });

  it('asks before deleting, and says what may break', async () => {
    api.listSenderProfiles.mockResolvedValue([profile()]);
    api.deleteSenderProfile.mockResolvedValue({});
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Billing mailbox' }));
    expect(await screen.findByText(/Generic email routing that depends on this profile may fail/)).toBeInTheDocument();
    expect(api.deleteSenderProfile).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteSenderProfile).toHaveBeenCalledWith('p1'));
  });
});
