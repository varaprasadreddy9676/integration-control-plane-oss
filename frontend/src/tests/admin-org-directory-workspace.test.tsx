import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({ listAdminOrgSummaries: vi.fn(), deleteAdminOrg: vi.fn(), listPortalProfiles: vi.fn(), getIntegrations: vi.fn(async () => []), getInboundIntegrations: vi.fn(async () => []) }));

vi.mock('../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/api')>()),
  ...api,
}));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'SUPER_ADMIN' } }) }));

async function renderRoute() {
  const { OrgDirectoryRoute } = await import('../features/admin/OrgDirectoryRoute');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <OrgDirectoryRoute />
        </MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

describe('Admin organization directory workspace', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
  });

  beforeEach(() => {
    vi.clearAllMocks();
    api.listAdminOrgSummaries.mockResolvedValue([
      {
        orgId: 33,
        name: 'Integration Gateway Prime',
        code: 'MED',
        email: 'ops@integration.example',
        phone: '+91 98765 43210',
        region: 'ap-south',
        tags: ['production'],
      },
      {
        orgId: 145,
        name: 'North Clinic',
        code: 'NORTH',
        email: 'admin@north.example',
        region: 'ap-north',
        tags: ['validation'],
      },
    ]);
  });

  it('searches organization data and reports the filtered total', async () => {
    await renderRoute();
    expect(screen.getByTestId('page-template')).toBeInTheDocument();
    expect(await screen.findByText('Integration Gateway Prime')).toBeInTheDocument();
    expect(screen.getByText('North Clinic')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: /^Search organizations/ }), { target: { value: 'ap-north' } });

    expect(screen.queryByText('Integration Gateway Prime')).not.toBeInTheDocument();
    expect(screen.getByText('North Clinic')).toBeInTheDocument();
    expect(screen.getByText('Showing 1 of 2')).toBeInTheDocument();
  });

  it('asks for a name and code before creating an organization', async () => {
    await renderRoute();
    await screen.findByText('North Clinic');
    fireEvent.click(screen.getByRole('button', { name: 'Create organization' }));
    const buttons = await screen.findAllByRole('button', { name: 'Create organization', hidden: true });
    fireEvent.click(buttons.at(-1)!);
    expect(await screen.findByText('Name is required')).toBeInTheDocument();
    expect(screen.getByText('Code is required')).toBeInTheDocument();
  });

  it('shows a retryable error when the directory cannot be loaded', async () => {
    api.listAdminOrgSummaries.mockRejectedValue(new Error('Directory offline'));
    await renderRoute();
    expect(await screen.findByText('Could not load organizations')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('names the organization and what blocks deleting it', async () => {
    api.deleteAdminOrg.mockRejectedValue(Object.assign(new Error('delete with force=true'), { statusCode: 409, details: { details: { activeUsers: 2, integrations: 1 } } }));
    await renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete org 145' }));
    expect(await screen.findByText('Delete North Clinic (145)?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('North Clinic (145) is still in use')).toBeInTheDocument();
    expect(screen.getByText(/It still has 2 active users and 1 integration/)).toBeInTheDocument();
    expect(screen.queryByText(/force=true/)).not.toBeInTheDocument();
  });

  it('says portal profiles could not be loaded instead of showing none', async () => {
    api.listPortalProfiles.mockRejectedValueOnce(new Error('down')).mockResolvedValue([]);
    await renderRoute();
    expect(await screen.findAllByRole('button', { name: 'Units of org 33' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Portal profiles of org 33' }));
    expect(await screen.findByText('Could not load portal profiles')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No portal profiles yet')).toBeInTheDocument();
  });

  it('explains an empty directory', async () => {
    api.listAdminOrgSummaries.mockResolvedValue([]);
    await renderRoute();
    expect(await screen.findByText('No organizations yet')).toBeInTheDocument();
  });
});
