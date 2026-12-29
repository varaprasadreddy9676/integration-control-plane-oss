import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

const mockApi = vi.hoisted(() => ({
  getRoles: vi.fn(),
}));
vi.mock('../services/api', () => mockApi);

describe('Admin role management workspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getRoles.mockResolvedValue([
      {
        role: 'ORG_ADMIN',
        name: 'Organization Admin',
        description: 'Manage an organization and its integrations',
        scope: 'organization',
        isCustom: false,
        features: {},
      },
      {
        role: 'custom_support',
        name: 'Support Operator',
        description: 'Review delivery operations',
        scope: 'global',
        isCustom: true,
        features: {},
      },
    ]);
  });

  const renderPage = async () => {
    const { RoleManagementRoute } = await import('../features/admin/RoleManagementRoute');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <ThemeProvider>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/admin/roles']}>
            <RoleManagementRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </ThemeProvider>
    );
  };

  it('is read-only and says that saved custom roles are not used', async () => {
    await renderPage();
    expect(screen.getByText('Roles are built in and cannot be changed here')).toBeInTheDocument();
    expect(await screen.findByText('Support Operator')).toBeInTheDocument();
    expect(screen.getByText('The gateway does not apply these')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /create|edit|delete|save/i })).not.toBeInTheDocument();
  });

  it('still shows the built-in roles when saved roles cannot be loaded', async () => {
    mockApi.getRoles.mockRejectedValueOnce(new Error('down')).mockResolvedValue([]);
    await renderPage();
    expect(await screen.findByText('Could not check for custom roles')).toBeInTheDocument();
    expect(screen.getAllByText('Organization admin').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('Could not check for custom roles')).not.toBeInTheDocument());
  });
});
