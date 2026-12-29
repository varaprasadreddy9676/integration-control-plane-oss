import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import { IntegrationDetailRoute } from '../features/integrations/routes/IntegrationDetailRoute';
import * as api from '../services/api';

const saved = vi.hoisted(() => ({
  id: 'saved',
  name: 'Orders',
  eventType: 'order.created',
  targetUrl: 'https://example.test/orders',
  httpMethod: 'POST',
  isActive: false,
  updatedAt: '2026-01-01T00:00:00Z',
  liveRevision: 1,
}));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ tenant: { name: 'Test' } }) }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ADMIN' } }) }));
vi.mock('../utils/auth-storage', () => ({ getAuthUser: () => ({ role: 'ORG_ADMIN' }) }));
vi.mock('../services/api', async (original) => ({
  ...(await original<typeof api>()),
  getIntegrationById: vi.fn(async () => saved),
  getIntegrations: async () => [
    { ...saved, id: 'source', isActive: true, recipients: ['private'], outgoingAuthConfig: { token: 'masked' } },
  ],
  getAllEventTypes: async () => [{ eventType: saved.eventType, label: 'Order created' }],
  getEventAudit: async () => ({ events: [] }),
  getEventType: async () => ({ fields: [] }),
  getGalleryExamples: async () => ({ examples: [] }),
  getTemplates: async () => [
    {
      id: 'orders',
      name: 'Order template',
      eventType: saved.eventType,
      targetUrl: 'https://example.test/orders?token=********',
    },
  ],
  saveIntegrationDraft: vi.fn(),
  getIntegrationDraft: vi.fn(async () => ({ draft: null, liveRevision: 1 })),
  publishIntegrationDraft: vi.fn(),
  getIntegrationHealth: async () => [],
  getLogs: async () => ({ items: [] }),
  listProviders: async () => [],
  createIntegration: vi.fn(async () => saved),
  duplicateIntegration: vi.fn(async () => saved),
  simulateIntegrationDraft: vi.fn(),
  enableIntegration: vi.fn(async () => ({ isActive: true })),
}));

function Location() {
  const location = useLocation();
  return <output>{location.pathname + location.search}</output>;
}
function openPage(path = '/integrations/new') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[path]}>
          <Location />
          <Routes>
            <Route path="/integrations/:id" element={<IntegrationDetailRoute />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
beforeEach(() => vi.clearAllMocks());

it('starts on the editable event tabs and links directly to the other forms', async () => {
  openPage();
  expect(screen.getByText('What starts this?')).toBeVisible();
  expect(screen.queryByText('Ready to activate')).not.toBeInTheDocument();
  expect(screen.getByRole('tab', { name: /Basic Info/i })).toBeVisible();
  expect(screen.getByRole('button', { name: 'An event' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'A request from another system' })).toHaveAttribute(
    'href',
    '/inbound-integrations/new?fullForm=1'
  );
  expect(screen.getByRole('link', { name: 'A schedule' })).toHaveAttribute('href', '/scheduled-jobs/new?fullForm=1');
  fireEvent.click(screen.getByRole('tab', { name: /Authentication/ }));
  expect(screen.getByRole('tab', { name: /Authentication/ })).toHaveAttribute('aria-selected', 'true');
});

it('opens guided setup and the template picker from the form', async () => {
  openPage();
  fireEvent.click(screen.getByRole('link', { name: 'Start from a template' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Order template' }));
  expect(screen.getByText('/integrations/new?guided=1&template=orders')).toBeVisible();
  expect(await screen.findByPlaceholderText('order.created integration')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(await screen.findByText(/Replace masked credentials/)).toBeVisible();
  expect(api.createIntegration).not.toHaveBeenCalled();
  expect(api.saveIntegrationDraft).not.toHaveBeenCalled();
});
it('keeps the four steps reachable', async () => {
  openPage();
  fireEvent.click(screen.getByRole('link', { name: 'Guided setup' }));
  expect(await screen.findByRole('button', { name: '4. Review & create' })).toBeVisible();
});
it('duplicates by id only, without submitting credentials, recipients or state', async () => {
  openPage();
  fireEvent.click(screen.getByRole('link', { name: 'Duplicate an existing one' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Duplicate Orders' }));
  expect(await screen.findByText('/integrations/saved?created=1&duplicated=1')).toBeVisible();
  expect(api.duplicateIntegration).toHaveBeenCalledWith('source');
  expect(api.createIntegration).not.toHaveBeenCalled();
});
it('creates inactive and opens the saved integration', async () => {
  openPage('/integrations/new?eventType=order.created');
  fireEvent.change(screen.getByPlaceholderText(/New order to CRM/), { target: { value: saved.name } });
  fireEvent.change(screen.getByPlaceholderText(/service.example.test/), { target: { value: saved.targetUrl } });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  await waitFor(() =>
    expect(api.createIntegration).toHaveBeenCalledWith(
      expect.objectContaining({
        name: saved.name,
        eventType: saved.eventType,
        targetUrl: saved.targetUrl,
        isActive: false,
      })
    )
  );
  expect(await screen.findByText('/integrations/saved?created=1')).toBeVisible();
  expect(api.enableIntegration).not.toHaveBeenCalled();
});
it.each([
  [true, 'v1', true],
  [false, 'v1', false],
  [true, 'draft:v1', false],
  [true, 'v2', false],
] as const)('tests before activating (passed %s, target %s)', async (passed, target, allowed) => {
  vi.mocked(api.simulateIntegrationDraft).mockResolvedValueOnce({
    passed,
    declaration: { kind: 'simulation', target, networkEffects: 'none' },
  } as api.IntegrationDraftSimulateResponse);
  openPage('/integrations/saved?created=1');
  fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
  await waitFor(() => expect(api.simulateIntegrationDraft).toHaveBeenCalledWith('saved', {}, 'outbound'));
  if (allowed) {
    await waitFor(() => expect(api.enableIntegration).toHaveBeenCalledWith('saved', saved.updatedAt));
    expect(api.simulateIntegrationDraft).toHaveBeenCalledBefore(vi.mocked(api.enableIntegration));
  } else {
    expect(await screen.findByText(/could not activate/i)).toBeVisible();
    expect(api.enableIntegration).not.toHaveBeenCalled();
  }
});

it.each([true, false])('checks the guided draft and respects publish conflicts (conflict %s)', async (conflict) => {
  vi.mocked(api.getIntegrationDraft).mockResolvedValueOnce({
    liveRevision: 1,
    draft: { version: 2, baseRevision: 1, patch: {} },
  } as Awaited<ReturnType<typeof api.getIntegrationDraft>>);
  vi.mocked(api.simulateIntegrationDraft).mockResolvedValueOnce({
    passed: true,
    declaration: { kind: 'simulation', target: 'draft:v1', networkEffects: 'none' },
  } as api.IntegrationDraftSimulateResponse);
  vi.mocked(api.publishIntegrationDraft).mockResolvedValueOnce({
    conflict,
    published: !conflict,
    revision: 2,
    integration: { ...saved, updatedAt: '2026-01-02T00:00:00Z' },
  } as Awaited<ReturnType<typeof api.publishIntegrationDraft>>);
  openPage('/integrations/saved?created=1&guidedDraft=2');
  fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
  await waitFor(() =>
    expect(api.publishIntegrationDraft).toHaveBeenCalledWith(
      'saved',
      {
        expectedRevision: 1,
        expectedDraftVersion: 2,
        expectedUpdatedAt: saved.updatedAt,
      },
      'outbound'
    )
  );
  expect(api.simulateIntegrationDraft).toHaveBeenCalledBefore(vi.mocked(api.publishIntegrationDraft));
  if (conflict) {
    expect(await screen.findByText(/could not activate/i)).toBeVisible();
    expect(api.enableIntegration).not.toHaveBeenCalled();
  } else {
    await waitFor(() => expect(api.enableIntegration).toHaveBeenCalledWith('saved', '2026-01-02T00:00:00Z'));
  }
});

it('does not submit a destination with a masked credential', async () => {
  openPage('/integrations/new?eventType=order.created');
  fireEvent.change(screen.getByPlaceholderText(/New order to CRM/), { target: { value: saved.name } });
  fireEvent.change(screen.getByPlaceholderText(/service.example.test/), {
    target: { value: 'https://example.test/orders?token=********' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByText(/Replace masked credentials/)).toBeVisible();
  expect(api.createIntegration).not.toHaveBeenCalled();
});

it('does not offer activation before creation or through the new record edit footer', async () => {
  openPage('/integrations/saved?created=1');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  expect(await screen.findByRole('button', { name: 'Save' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Turn on' })).not.toBeInTheDocument();
});
