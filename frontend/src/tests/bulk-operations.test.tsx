import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '@/components/common/controls';
import { normalizeImportPayload, BulkOperationsRoute } from '../features/bulk/routes/BulkOperationsRoute';

const mockAuthUser = vi.hoisted(() => ({ role: 'ORG_ADMIN' as string, isPortalSession: false }));
vi.mock('../utils/auth-storage', () => ({ getAuthUser: () => mockAuthUser }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 1 }) }));
vi.mock('../design-system/delight', () => ({ celebrateActivation: vi.fn() }));

const mockApi = vi.hoisted(() => ({
  getIntegrations: vi.fn(),
  bulkDeleteIntegrations: vi.fn(),
  bulkDisableIntegrations: vi.fn(),
  bulkEnableIntegrations: vi.fn(),
  downloadIntegrationExport: vi.fn(),
  importIntegrations: vi.fn(),
  validateBulkImport: vi.fn(),
}));
vi.mock('../services/api', () => mockApi);

function renderBulk() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <App>
        <MemoryRouter>
          <BulkOperationsRoute />
        </MemoryRouter>
      </App>
    </QueryClientProvider>
  );
}

describe('BulkOperationsRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthUser.role = 'ORG_ADMIN';
    mockAuthUser.isPortalSession = false;
    mockApi.getIntegrations.mockResolvedValue([
      { id: '1', name: 'Lab sync', type: 'LAB_RESULT', targetUrl: 'https://lab.example.test', httpMethod: 'POST', isActive: false },
    ]);
    mockApi.validateBulkImport.mockResolvedValue({ valid: true, errors: [] });
  });

  it('accepts bulk exports, bare arrays, and single integration JSON exports', () => {
    expect(normalizeImportPayload({ integrations: [{ name: 'A' }] })?.integrations).toHaveLength(1);
    expect(normalizeImportPayload([{ name: 'B' }])?.integrations).toHaveLength(1);
    expect(normalizeImportPayload({ name: 'Single', targetUrl: 'https://x.example.test' })?.integrations).toEqual([
      { name: 'Single', targetUrl: 'https://x.example.test' },
    ]);
  });

  it('shows failed integration names and reasons and keeps the file loaded', async () => {
    mockApi.importIntegrations.mockResolvedValue({
      results: {
        successful: [],
        failed: [{ index: 0, name: 'Broken script flow', error: 'Script is missing.' }],
      },
    });
    const { container } = renderBulk();
    fireEvent.click(await screen.findByRole('tab', { name: 'Import / export' }));
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(
      [JSON.stringify({ name: 'Broken script flow', targetUrl: 'https://x.example.test' })],
      'single.json',
      { type: 'application/json' }
    );
    Object.defineProperty(file, 'text', {
      value: async () => JSON.stringify({ name: 'Broken script flow', targetUrl: 'https://x.example.test' }),
    });
    fireEvent.change(fileInput, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Import configurations' }));
    await waitFor(() => expect(mockApi.importIntegrations).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/1 integration could not be imported/)).toBeInTheDocument();
    expect(screen.getByText(/Script is missing\./)).toBeInTheDocument();
    // File stays loaded on the review screen instead of jumping back to upload.
    expect(screen.getByRole('button', { name: 'Choose another file' })).toBeInTheDocument();
  });

  it('shows an error state with Try again when integrations fail to load', async () => {
    mockApi.getIntegrations.mockRejectedValueOnce(new Error('Network error'));
    renderBulk();
    expect(await screen.findByText('Could not load integrations')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('hides Delete from integration editors and uses Turn on / Turn off labels', async () => {
    mockAuthUser.role = 'INTEGRATION_EDITOR';
    renderBulk();
    expect(await screen.findByRole('button', { name: /Turn on/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Turn off/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete/ })).not.toBeInTheDocument();
  });
});
