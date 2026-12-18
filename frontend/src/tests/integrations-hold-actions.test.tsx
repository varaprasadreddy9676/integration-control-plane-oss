import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from 'antd';
import { ThemeProvider } from '../app/theme-provider';

// Issue #33: pausing holds events, and the list changes state with narrow, version-checked calls.

vi.mock('../utils/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/navigation')>()),
  useNavigateWithParams: () => vi.fn(),
}));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ORG_ADMIN' } }) }));
vi.mock('../components/common/PageHeader', () => ({ PageHeader: ({ title }: { title: string }) => <div>{title}</div> }));
vi.mock('../components/common/ModernTable', async () => {
  const antd = await import('antd');
  return { ModernTable: (props: any) => <antd.Table {...props} pagination={false} /> };
});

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
    // Disabling is a named action in the row's menu (issue #28 removed the row switch).
    fireEvent.click(await screen.findByRole('button', { name: 'Open actions for Orders feed' }));
    fireEvent.click(await screen.findByText('Disable integration'));
    expect(await screen.findByText(/dropped, not held/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Disable and drop new events' }));
    await waitFor(() => expect(mockApi.disableIntegration).toHaveBeenCalledWith('out-1', UPDATED));
  });

  it('cancel held previews what is discarded before anything is cancelled', async () => {
    mockApi.getIntegrations.mockResolvedValue([row({ holdPaused: true, heldWaiting: 18 })]);
    mockApi.getHeldPreview.mockResolvedValue({
      waiting: 18, cap: 10000, ttlHours: 168, nearCap: false, full: false, byEventType: [{ eventType: 'ORDER_CREATED', count: 18 }],
    });
    await renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Open actions for Orders feed' }));
    fireEvent.click(await screen.findByText('Cancel held'));
    expect(await screen.findByText(/This discards 18 held events \(18 ORDER_CREATED\)/)).toBeInTheDocument();
    expect(mockApi.cancelHeld).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard 18 held' }));
    await waitFor(() => expect(mockApi.cancelHeld).toHaveBeenCalledWith('out-1', 18));
  });
});
