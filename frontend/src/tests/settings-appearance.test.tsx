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

async function renderRoute() {
  const { AppearanceRoute } = await import('../features/settings/AppearanceRoute');
  render(<ThemeProvider><MemoryRouter><AppearanceRoute /></MemoryRouter></ThemeProvider>);
}

describe('Appearance (Astryx)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('separates your own theme from the organization branding', async () => {
    await renderRoute();
    expect(await screen.findByText('Your theme')).toBeInTheDocument();
    expect(screen.getByText('Organization branding')).toBeInTheDocument();
    expect(screen.getByText(/applies to everyone in the organization and only administrators can change it/i)).toBeInTheDocument();
  });

  it('saves branding and says so', async () => {
    branding.updateBranding.mockResolvedValue(undefined);
    await renderRoute();
    const input = await screen.findByLabelText(/^Product name/);
    await userEvent.clear(input);
    await userEvent.type(input, 'Example Hub');
    await userEvent.click(screen.getByRole('button', { name: 'Save branding' }));
    await waitFor(() => expect(branding.updateBranding).toHaveBeenCalledWith(expect.objectContaining({ productName: 'Example Hub' })));
    expect(await screen.findByText('Branding saved')).toBeInTheDocument();
  });

  it('says it was refused when someone who is not an administrator tries', async () => {
    branding.updateBranding.mockRejectedValue(new Error('forbidden'));
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Save branding' }));
    expect(await screen.findByText('Could not save branding. Administrators only.')).toBeInTheDocument();
  });
});
