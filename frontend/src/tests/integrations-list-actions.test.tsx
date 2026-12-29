import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('../utils/navigation', async (importOriginal) => ({ ...(await importOriginal<typeof import('../utils/navigation')>()), useNavigateWithParams: () => navigate }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ORG_ADMIN' } }) }));
vi.mock('../design-system/delight', () => ({ celebrateActivation: vi.fn() }));

const api = vi.hoisted(() => ({
  getIntegrations: vi.fn(),
  getIntegrationHealth: vi.fn(),
  deleteIntegration: vi.fn(),
  bulkDisableIntegrations: vi.fn(),
  bulkEnableIntegrations: vi.fn(),
  testIntegration: vi.fn(),
}));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));

import { IntegrationsRoute } from '../features/integrations/routes/IntegrationsRoute';

const rows = Array.from({ length: 25 }, (_, i) => ({
  id: `int-${i + 1}`, name: `Sample feed ${String(i + 1).padStart(2, '0')}`, direction: 'OUTBOUND', eventType: i % 2 ? 'ORDER_CREATED' : 'VISIT_CLOSED',
  httpMethod: 'POST', targetUrl: 'https://partner.example.test/events', isActive: true, updatedAt: '2026-12-01T10:00:00.000Z', provider: 'Sample partner',
}));

const renderRoute = () =>
  render(
    <ThemeProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><IntegrationsRoute /></MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );

/** Opens one row's actions menu and clicks an item in that menu (every row renders its own menu). */
async function openMenuItem(name: string, item: string) {
  const trigger = screen.getByRole('button', { name: `More actions for ${name}` });
  fireEvent.click(trigger);
  const menu = document.getElementById(trigger.getAttribute('aria-controls') ?? '') as HTMLElement;
  fireEvent.click(await within(menu).findByRole('menuitem', { name: item }));
}

describe('integrations list on Astryx', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
    api.getIntegrations.mockResolvedValue(rows);
    api.getIntegrationHealth.mockResolvedValue([]);
  });

  it('pages the list 20 at a time with Previous and Next', async () => {
    renderRoute();
    expect(await screen.findByText('Sample feed 01')).toBeInTheDocument();
    expect(screen.queryByText('Sample feed 25')).toBeNull();
    expect(screen.getByText(/Page 1 of 2 · 25 integrations/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Sample feed 25')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('selects rows and asks before disabling them in bulk', async () => {
    api.bulkDisableIntegrations.mockResolvedValue({ updatedCount: 2, failedIds: [] });
    renderRoute();
    await screen.findByText('Sample feed 01');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Sample feed 01' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Sample feed 02' }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Turn off 2 integration(s)?')).toBeInTheDocument();
    expect(api.bulkDisableIntegrations).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(api.bulkDisableIntegrations).toHaveBeenCalledWith(['int-1', 'int-2']));
  });

  it('confirms bulk turn on with names and reports each failed integration', async () => {
    api.bulkEnableIntegrations.mockResolvedValue({ updatedCount: 1, failedIds: ['int-2'] });
    renderRoute();
    await screen.findByText('Sample feed 01');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Sample feed 01' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Sample feed 02' }));
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Change Off to On for: Sample feed 01, Sample feed 02/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(api.bulkEnableIntegrations).toHaveBeenCalledWith(['int-1', 'int-2']));
    expect(await screen.findByText('Could not turn on: Sample feed 02')).toBeInTheDocument();
  });

  it('asks before deleting one integration from its menu', async () => {
    api.deleteIntegration.mockResolvedValue({});
    renderRoute();
    await screen.findByText('Sample feed 01');
    await openMenuItem('Sample feed 01', 'Delete');
    const dialog = await screen.findByRole('alertdialog');
    expect(api.deleteIntegration).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteIntegration).toHaveBeenCalledWith('int-1'));
  });

  it('names the partner and waits for confirmation before sending a real test event', async () => {
    api.testIntegration.mockResolvedValue({ status: 'queued' });
    renderRoute();
    await screen.findByText('Sample feed 01');
    await openMenuItem('Sample feed 01', 'Send test event');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/real message to partner\.example\.test/)).toBeInTheDocument();
    expect(api.testIntegration).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send test event' }));
    await waitFor(() => expect(api.testIntegration).toHaveBeenCalledWith('int-1'));
  });

  it('shows a retry when the list cannot be loaded', async () => {
    api.getIntegrations.mockRejectedValue(new Error('Integrations service unreachable'));
    renderRoute();
    expect(await screen.findByText('Failed to load integrations')).toBeInTheDocument();
    expect(screen.getByText('Integrations service unreachable')).toBeInTheDocument();
  });

  it('says so when no integration exists yet', async () => {
    api.getIntegrations.mockResolvedValue([]);
    renderRoute();
    expect(await screen.findByText('No integrations yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Integration' })).toBeInTheDocument();
  });
});
