import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({
  getEventTypeCatalog: vi.fn(),
  deleteEventType: vi.fn(),
  importEventTemplates: vi.fn(),
  updateEventType: vi.fn(),
}));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 847 }) }));
vi.mock('../features/events/received-event-types', () => ({ fetchReceivedSample: vi.fn(), useReceivedEventTypes: () => ({ data: [] }) }));
vi.mock('../components/common/PermissionGuard', () => ({ PermissionGuard: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const custom = { eventType: 'ORDER_PLACED', orgId: 847, label: 'Order placed', description: 'An order was placed', category: 'Sales', fields: [], createdAt: '2026-04-10T00:00:00.000Z', updatedAt: '2026-04-10T00:00:00.000Z' };

async function renderRoute() {
  const { EventCatalogRoute } = await import('../features/events/routes/EventCatalogRoute');
  render(
    <ThemeProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><EventCatalogRoute /></MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

describe('Event catalog actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
    api.getEventTypeCatalog.mockResolvedValue([custom]);
    api.deleteEventType.mockResolvedValue({ success: true });
  });

  it('asks before deleting a custom event type', async () => {
    await renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Order placed' }));
    expect(await screen.findByText('Delete "Order placed"?')).toBeInTheDocument();
    expect(api.deleteEventType).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteEventType).toHaveBeenCalledWith('ORDER_PLACED'));
  });

  it('marks an event type that is off and turns it on again', async () => {
    api.getEventTypeCatalog.mockResolvedValue([{ ...custom, isActive: false }]);
    api.updateEventType.mockResolvedValue({ success: true });
    await renderRoute();
    const turnOn = await screen.findByRole('button', { name: 'Turn on Order placed' });
    expect(screen.getAllByText('Inactive').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Create integration' })).toBeNull();
    api.getEventTypeCatalog.mockResolvedValue([custom]);
    fireEvent.click(turnOn);
    await waitFor(() => expect(api.updateEventType).toHaveBeenCalledWith('ORDER_PLACED', { isActive: true }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Turn on Order placed' })).toBeNull());
  });

  it('shows a retryable error and an empty state', async () => {
    api.getEventTypeCatalog.mockRejectedValueOnce(new Error('Catalog offline'));
    await renderRoute();
    expect(await screen.findByText('Event catalog could not be loaded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('explains an empty catalog', async () => {
    api.getEventTypeCatalog.mockResolvedValue([]);
    await renderRoute();
    expect(await screen.findByText('No event types available')).toBeInTheDocument();
  });
});
