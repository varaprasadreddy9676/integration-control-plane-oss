import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '@/components/common/controls';
import { ThemeProvider } from '../app/theme-provider';

// Issue #33: pausing holds events, and the list changes state with narrow, version-checked calls.

vi.mock('../utils/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/navigation')>()),
  useNavigateWithParams: () => vi.fn(),
}));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ORG_ADMIN' } }) }));
vi.mock('../components/common/PageHeader', () => ({ PageHeader: ({ title }: { title: string }) => <div>{title}</div> }));

const UPDATED = '2026-12-01T10:00:00.000Z';
const mockApi = {
  getIntegrations: vi.fn(),
  getIntegrationHealth: vi.fn().mockResolvedValue([]),
  deleteIntegration: vi.fn(),
  disableIntegration: vi.fn().mockResolvedValue({ isActive: false, heldWaiting: 0 }),
  enableIntegration: vi.fn().mockResolvedValue({ isActive: true }),
  holdIntegration: vi.fn(),
  sendHeldNow: vi.fn(),
  getHeldPreview: vi.fn(),
  cancelHeld: vi.fn().mockResolvedValue({ cancelled: 18 }),
};
vi.mock('../services/api', () => mockApi);
vi.mock('../design-system/delight', () => ({ celebrateActivation: vi.fn() }));

const row = (extra: Record<string, unknown>) => ({
  id: 'out-1', name: 'Orders feed', direction: 'OUTBOUND', eventType: 'ORDER_CREATED', httpMethod: 'POST', isActive: true, updatedAt: UPDATED, ...extra,
});

const renderRoute = async () => {
  const { IntegrationsRoute } = await import('../features/integrations/routes/IntegrationsRoute');
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <App>
          <MemoryRouter>
            <IntegrationsRoute />
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    </ThemeProvider>
  );
};

describe('hold, send held and cancel held on the integrations list', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows "Holding new sends · 18 waiting" for an integration that is holding', async () => {
    mockApi.getIntegrations.mockResolvedValue([row({ holdPaused: true, heldWaiting: 18 })]);
    await renderRoute();
    expect(await screen.findByText('Holding new sends · 18 waiting')).toBeInTheDocument();
  });

  it('says nothing about holding for an integration that is not', async () => {
    mockApi.getIntegrations.mockResolvedValue([row({})]);
    await renderRoute();
    await screen.findByText('Orders feed');
    expect(screen.queryByText(/Holding new sends/)).not.toBeInTheDocument();
  });

  it('disabling is explicit about dropping events and sends only the version, not the record', async () => {
    mockApi.getIntegrations.mockResolvedValue([row({})]);
    await renderRoute();
    expect(mockApi.disableIntegration).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Orders feed' }));
    fireEvent.click(await screen.findByText('Stop and discard new events'));
    expect(await screen.findByText(/dropped, not held/)).toBeInTheDocument();
    expect(mockApi.disableIntegration).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Turn off and drop new events' }));
    await waitFor(() => expect(mockApi.disableIntegration).toHaveBeenCalledWith('out-1', UPDATED));
  });

  it('cancel held previews what is discarded before anything is cancelled', async () => {
    mockApi.getIntegrations.mockResolvedValue([row({ holdPaused: true, heldWaiting: 18 })]);
    mockApi.getHeldPreview.mockResolvedValue({
      waiting: 18, cap: 10000, ttlHours: 168, nearCap: false, full: false, byEventType: [{ eventType: 'ORDER_CREATED', count: 18 }],
    });
    await renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Orders feed' }));
    fireEvent.click(await screen.findByText('Cancel held'));
    expect(await screen.findByText(/This discards 18 held events \(18 ORDER_CREATED\)/)).toBeInTheDocument();
    expect(mockApi.cancelHeld).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard 18 held' }));
    await waitFor(() => expect(mockApi.cancelHeld).toHaveBeenCalledWith('out-1', 18));
  });

  it('pauses in one click and undoes with the refreshed version when nothing is waiting', async () => {
    const updatedAt = '2026-12-01T10:01:00.000Z';
    mockApi.getIntegrations.mockResolvedValueOnce([row({})]).mockResolvedValue([row({ holdPaused: true, updatedAt })]);
    mockApi.holdIntegration.mockResolvedValue({ held: true, waiting: 0 });
    mockApi.getHeldPreview.mockResolvedValue({ holding: true, waiting: 0 });
    await renderRoute();
    fireEvent.click(await screen.findByRole('switch', { name: 'Pause Orders feed' }));
    expect(mockApi.holdIntegration).toHaveBeenCalledWith('out-1', UPDATED);
    expect(mockApi.disableIntegration).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(mockApi.sendHeldNow).toHaveBeenCalledWith('out-1', updatedAt));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('checks the live count and only releases waiting events after confirmation', async () => {
    mockApi.getIntegrations.mockResolvedValue([row({ holdPaused: true, heldWaiting: 0 })]);
    mockApi.getHeldPreview.mockResolvedValue({ holding: true, waiting: 18 });
    await renderRoute();
    const control = await screen.findByRole('switch', { name: 'Resume Orders feed' });
    expect(control).not.toBeChecked();
    fireEvent.click(control);
    expect(await screen.findByText('Send 18 held events now?')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Keep holding' }));
    expect(mockApi.sendHeldNow).not.toHaveBeenCalled();
    fireEvent.click(control);
    fireEvent.click(await screen.findByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(mockApi.sendHeldNow).toHaveBeenCalledWith('out-1', UPDATED));
    expect(mockApi.enableIntegration).not.toHaveBeenCalled();
  });

  it('keeps the preview version even if the list refreshes before confirmation', async () => {
    mockApi.getIntegrations.mockResolvedValueOnce([row({ holdPaused: true })])
      .mockResolvedValue([row({ holdPaused: true, heldWaiting: 9, updatedAt: '2026-12-01T10:05:00.000Z' })]);
    mockApi.getHeldPreview.mockResolvedValue({ holding: true, waiting: 1 });
    await renderRoute();
    const refresh = await screen.findByRole('button', { name: 'Refresh outbound integrations' });
    fireEvent.click(await screen.findByRole('switch', { name: 'Resume Orders feed' }));
    await screen.findByText('Send 1 held event now?');
    fireEvent.click(refresh);
    await screen.findByText('Holding new sends · 9 waiting');
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(mockApi.sendHeldNow).toHaveBeenCalledWith('out-1', UPDATED));
  });

  it('does not release events if the preview fails', async () => {
    mockApi.getIntegrations.mockResolvedValue([row({ holdPaused: true })]);
    mockApi.getHeldPreview.mockRejectedValue(new Error('Preview unavailable'));
    await renderRoute();
    fireEvent.click(await screen.findByRole('switch', { name: 'Resume Orders feed' }));
    await waitFor(() => expect(mockApi.getHeldPreview).toHaveBeenCalledWith('out-1'));
    expect(mockApi.sendHeldNow).not.toHaveBeenCalled();
  });

  it('keeps inherited integrations read-only and enables inactive ones by version', async () => {
    mockApi.getIntegrations.mockResolvedValue([row({ isActive: false }), row({ id: 'parent', name: 'Parent', isInherited: true })]);
    await renderRoute();
    const inherited = await screen.findByRole('switch', { name: 'Pause Parent' });
    expect(inherited).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(inherited);
    expect(mockApi.holdIntegration).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('switch', { name: 'Turn on Orders feed' }));
    await waitFor(() => expect(mockApi.enableIntegration).toHaveBeenCalledWith('out-1', UPDATED));
    expect(mockApi.sendHeldNow).not.toHaveBeenCalled();
  });
});

vi.mock('../components/common/PageTemplate', () => ({
  PageTemplate: ({ children, titleSuffix }: { children?: React.ReactNode; titleSuffix?: React.ReactNode }) => <>{children}{titleSuffix}</>,
}));

it.each([false, true])('uses the live pause control in the detail header (read-only %s)', async (isPortalSession) => {
  vi.clearAllMocks();
  const { IntegrationPageHeader } = await import('../features/integrations/routes/integrationDetail/components/IntegrationPageHeader');
  const props = {
    isPortalSession, canEdit: !isPortalSession, isCreate: false, isEditMode: false, isSaving: false, isMultiAction: false,
    existingIntegration: row({}) as unknown as import('../mocks/types').IntegrationConfig,
    spacing: {}, colors: {}, onSave: vi.fn(), onTest: vi.fn(), onCancelEdit: vi.fn(), onEnterEditMode: vi.fn(),
    onDuplicate: vi.fn(), onExport: vi.fn(), onImport: vi.fn(),
  };
  render(<ThemeProvider><QueryClientProvider client={new QueryClient()}><MemoryRouter>
    <IntegrationPageHeader {...props} />
  </MemoryRouter></QueryClientProvider></ThemeProvider>);
  const control = screen.getByRole('switch', { name: 'Pause Orders feed' });
  if (isPortalSession) {
    expect(control).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(control);
    expect(mockApi.holdIntegration).not.toHaveBeenCalled();
  } else {
    fireEvent.click(control);
    expect(mockApi.holdIntegration).toHaveBeenCalledWith('out-1', UPDATED);
    expect(props.onSave).not.toHaveBeenCalled();
  }
});
