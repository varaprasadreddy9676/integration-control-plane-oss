import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';
import { EventAuditRoute } from '../features/events/routes/EventAuditRoute';

const api = vi.hoisted(() => ({ getEventAudit: vi.fn(), getEventAuditStats: vi.fn(), getEventTypes: vi.fn() }));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 1 }) }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ORG_ADMIN' } }) }));

beforeEach(() => {
  vi.clearAllMocks();
  api.getEventAudit.mockResolvedValue({ events: [], total: 0, pages: 0, page: 1 });
  api.getEventAuditStats.mockResolvedValue({ totalReceived: 9, delivered: 4, skipped: 3, failed: 2, stuck: 0, byEventType: {} });
  api.getEventTypes.mockResolvedValue([]);
  render(
    <ThemeProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><EventAuditRoute /></MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
});

it('keeps the counts the same when a status is chosen, and names their period', async () => {
  fireEvent.click(await screen.findByRole('button', { name: /^Failed 2/ }));
  await waitFor(() => expect(api.getEventAudit).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'FAILED' })));
  expect(screen.getByRole('button', { name: /^All 9/ })).toBeInTheDocument();
  expect(api.getEventAuditStats.mock.calls.every(([filters]) => !filters.status)).toBe(true);
  expect(screen.getByText(/Counts are for the last 24 hours/)).toBeInTheDocument();
});

it('lets a space be typed in the search', async () => {
  const box = await screen.findByRole('searchbox', { name: 'Search events' });
  fireEvent.change(box, { target: { value: 'order ' } });
  expect(box).toHaveValue('order ');
  await waitFor(() => expect(api.getEventAudit).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'order' })));
});
