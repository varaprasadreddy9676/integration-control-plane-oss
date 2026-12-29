import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';

const branding = vi.hoisted(() => ({ updateBranding: vi.fn(), value: { productName: 'Control Plane', workspaceName: '', logoUrl: '' } }));
vi.mock('../app/branding-provider', () => ({
  useBranding: () => ({ branding: branding.value, updateBranding: branding.updateBranding, isSaving: false }),
}));

const auth = vi.hoisted(() => ({ role: 'ADMIN' }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: auth.role } }) }));

async function renderRoute() {
  const { AppearanceRoute } = await import('../features/settings/AppearanceRoute');
  render(<ThemeProvider><MemoryRouter><AppearanceRoute /></MemoryRouter></ThemeProvider>);
}

describe('Appearance (Astryx)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.role = 'ADMIN';
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
  });

  it('separates your own theme from the branding every organization sees', async () => {
    await renderRoute();
    expect(await screen.findByText('Your theme')).toBeInTheDocument();
    expect(screen.getByText('Branding for all organizations')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { pressed: true }).length).toBeGreaterThan(0);
  });

  it('saves branding and says so', async () => {
    branding.updateBranding.mockResolvedValue(undefined);
    await renderRoute();
    const input = await screen.findByLabelText(/^Product name/);
    await userEvent.clear(input);
    await userEvent.type(input, 'Example Hub');
    await userEvent.click(screen.getByRole('button', { name: 'Save branding' }));
    await waitFor(() => expect(branding.updateBranding).toHaveBeenCalledWith(expect.objectContaining({ productName: 'Example Hub' })));
    expect(await screen.findByText('Branding saved for all organizations')).toBeInTheDocument();
  });

  it('does not save a logo address that cannot be loaded', async () => {
    await renderRoute();
    await userEvent.type(await screen.findByLabelText(/^Logo address/), 'a');
    expect(await screen.findByText('Enter a full address that starts with https://')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save branding' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('says why nothing changed when saving fails', async () => {
    branding.updateBranding.mockRejectedValue(new Error('No connection'));
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Save branding' }));
    expect(await screen.findByText('Branding was not changed: No connection')).toBeInTheDocument();
  });

  it('asks before resetting', async () => {
    branding.updateBranding.mockResolvedValue(undefined);
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Reset to original' }));
    expect(await screen.findByText('Reset branding for all organizations?')).toBeInTheDocument();
    expect(branding.updateBranding).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Reset branding' }));
    await waitFor(() => expect(branding.updateBranding).toHaveBeenCalledTimes(1));
  });

  it('hides branding from people who cannot save it', async () => {
    auth.role = 'ORG_ADMIN';
    await renderRoute();
    expect(await screen.findByText('Your theme')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save branding' })).not.toBeInTheDocument();
  });
});
