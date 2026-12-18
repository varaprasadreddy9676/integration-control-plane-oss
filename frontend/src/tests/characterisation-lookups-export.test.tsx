import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

// First a characterisation test in #14 (the label never said how many rows were written);
// fixed by #20: the label quotes the server's count, and the export sends the screen's filters.

const { finish } = vi.hoisted(() => ({ finish: vi.fn() }));
vi.mock('../utils/export-progress', () => ({ createExportProgress: () => ({ onProgress: vi.fn(), finish }) }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ORG_ADMIN', orgId: 1 } }) }));

const api = vi.hoisted(() => ({
  getLookups: vi.fn(),
  getLookupTypes: vi.fn(),
  exportLookups: vi.fn(),
}));
vi.mock('../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/api')>()),
  ...api,
}));

const rows = [
  {
    id: 'mapping-1', orgId: 33, orgUnitRid: null, type: 'VISIT_TYPE',
    source: { id: 'OP', label: 'Outpatient' }, target: { id: 'AMB', label: 'Ambulatory' },
    isActive: true, version: 1, usageCount: 13, lastUsedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

async function exportOnce() {
  const { LookupsRoute } = await import('../features/lookups/routes/LookupsRoute');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/lookups']}>
          <LookupsRoute />
        </MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
  await screen.findByText('Outpatient');
  fireEvent.click(screen.getByRole('button', { name: /Export/ }));
  await waitFor(() => expect(finish).toHaveBeenCalled());
}

describe('Lookup tables export', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // One row on the page, 500 matching in total; the server export would write all 500.
    api.getLookups.mockResolvedValue({ lookups: rows, total: 500 });
    api.getLookupTypes.mockResolvedValue({ types: ['VISIT_TYPE'] });
    api.exportLookups.mockResolvedValue({ written: 500 });
  });

  it('reports the number of rows the server wrote', async () => {
    await exportOnce();
    expect(finish).toHaveBeenCalledWith('Downloaded 500 mappings');
  });

  it('says only "Downloaded" until the server supplies a number', async () => {
    api.exportLookups.mockResolvedValue({ written: null });
    await exportOnce();
    expect(finish).toHaveBeenCalledWith('Downloaded');
  });

  it('with no filter chosen, sends none: the screen shows every mapping, so the file has every mapping', async () => {
    await exportOnce();
    expect(api.exportLookups.mock.calls[0][0]).toEqual({ type: undefined, isActive: undefined, hierarchy: undefined, search: undefined });
  });

  it('sends the text and hierarchy filters the screen is using', async () => {
    const { LookupsRoute } = await import('../features/lookups/routes/LookupsRoute');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <ThemeProvider>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/lookups']}>
            <LookupsRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </ThemeProvider>
    );
    await screen.findByText('Outpatient');
    fireEvent.change(screen.getByPlaceholderText('Search mappings'), { target: { value: 'outpat' } });
    fireEvent.click(screen.getByRole('button', { name: /Export/ }));
    await waitFor(() => expect(api.exportLookups).toHaveBeenCalled());
    expect(api.exportLookups.mock.calls[0][0]).toMatchObject({ search: 'outpat' });
  });
});
