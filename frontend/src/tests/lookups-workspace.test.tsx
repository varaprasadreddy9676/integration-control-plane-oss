import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

const user = vi.hoisted(() => ({ role: 'ORG_ADMIN', orgId: 1 }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user }) }));

const api = vi.hoisted(() => ({
  getLookups: vi.fn(),
  getLookupTypes: vi.fn(),
  deleteLookup: vi.fn(),
  bulkDeleteLookups: vi.fn(),
  exportLookups: vi.fn(),
  importLookups: vi.fn(),
  downloadLookupTemplate: vi.fn(),
  updateLookup: vi.fn(),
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
  {
    id: 'mapping-2', orgId: 33, orgUnitRid: 4, type: 'PAYMENT_MODE',
    source: { id: 'CASH', label: 'Cash payment' }, target: { id: 'CSH', label: 'Cash' },
    isActive: false, version: 1, usageCount: 0, lastUsedAt: null,
    createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
  },
];

async function renderRoute() {
  const { LookupsRoute } = await import('../features/lookups/routes/LookupsRoute');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/lookups']}>
          <LookupsRoute />
        </MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

describe('Lookup tables workspace', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
    vi.clearAllMocks();
    user.role = 'ORG_ADMIN';
    // Answers like the server: it does the searching, over every mapping.
    api.getLookups.mockImplementation(async ({ search }: { search?: string } = {}) => {
      const found = rows.filter((row) => !search || JSON.stringify([row.source, row.target, row.type]).toLowerCase().includes(search.toLowerCase()));
      return { lookups: found, total: found.length, summary: { total: rows.length, active: 1 } };
    });
    api.getLookupTypes.mockResolvedValue({ types: ['VISIT_TYPE', 'PAYMENT_MODE'] });
  });

  it('uses the shared workspace and searches source/target labels', async () => {
    await renderRoute();
    expect(await screen.findByText('Lookup tables')).toBeInTheDocument();
    expect(screen.getByText('Outpatient')).toBeInTheDocument();
    expect(screen.getByText('Cash payment')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search lookup mappings' }), {
      target: { value: 'ambulatory' },
    });

    expect(await screen.findByText('1 of 2 mappings match')).toBeInTheDocument();
    expect(screen.getByText('AMB')).toBeInTheDocument();
    expect(screen.queryByText('CASH')).not.toBeInTheDocument();
    expect(api.getLookups).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'ambulatory', page: 1 }));
  });

  it('shows an explicit no-match state with a clear-filter action', async () => {
    await renderRoute();
    await screen.findByText('Outpatient');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search lookup mappings' }), {
      target: { value: 'not-a-code' },
    });

    expect(await screen.findByText('No mappings match these filters')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('Outpatient')).toBeInTheDocument();
  });

  it('exposes a retry when lookup data fails to load', async () => {
    api.getLookups.mockRejectedValueOnce(new Error('Lookup service unavailable'));
    api.getLookups.mockResolvedValueOnce({ lookups: rows, total: rows.length });
    await renderRoute();

    expect(await screen.findByText('Lookup tables could not be loaded')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(api.getLookups).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Outpatient')).toBeInTheDocument();
  });

  it('asks before deleting a mapping and deletes it on confirm', async () => {
    api.deleteLookup.mockResolvedValue(undefined);
    await renderRoute();
    await screen.findByText('Outpatient');
    fireEvent.click(screen.getByRole('button', { name: 'Delete mapping OP' }));
    expect(await screen.findByText('Delete this mapping?')).toBeInTheDocument();
    expect(api.deleteLookup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteLookup).toHaveBeenCalledWith('mapping-1'));
  });

  it('selects rows and deletes them together after a confirm', async () => {
    api.bulkDeleteLookups.mockResolvedValue({ deletedCount: 2 });
    await renderRoute();
    await screen.findByText('Outpatient');
    fireEvent.click(screen.getByRole('checkbox', { name: /Select all 2 shown/ }));
    expect(await screen.findByText('2 mappings selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    expect(await screen.findByText('Delete 2 mappings?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.bulkDeleteLookups).toHaveBeenCalledWith(['mapping-1', 'mapping-2']));
  });

  it('pages through every mapping on the server, and a new search starts at page 1', async () => {
    api.getLookups.mockResolvedValue({ lookups: rows, total: 2500, summary: { total: 2500, active: 2400 } });
    await renderRoute();
    expect(await screen.findByText('1-2 of 2,500 mappings')).toBeInTheDocument();
    expect(screen.getByText('2,400')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(api.getLookups).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, limit: 50 })));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search lookup mappings' }), { target: { value: 'op' } });
    await waitFor(() => expect(api.getLookups).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'op', page: 1 })));
    expect(api.getLookups).not.toHaveBeenCalledWith(expect.objectContaining({ search: 'op', page: 2 }));
  });

  it('goes back a page when the last page has become empty', async () => {
    let total = 51;
    api.getLookups.mockImplementation(async ({ page }: { page: number }) => ({ lookups: page === 1 || total > 50 ? rows : [], total }));
    await renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await waitFor(() => expect(api.getLookups).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
    total = 50;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh lookup tables' }));
    expect(await screen.findByText('1-2 of 50 mappings')).toBeInTheDocument();
  });

  it('hides delete and selection from someone who may not delete', async () => {
    user.role = 'INTEGRATION_EDITOR';
    await renderRoute();
    expect(await screen.findByRole('button', { name: 'Edit mapping OP' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete mapping/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Select/ })).toBeNull();
  });

  it('links to the guide', async () => {
    await renderRoute();
    expect(await screen.findByRole('link', { name: 'View guide' })).toHaveAttribute('href', expect.stringContaining('/help/lookup-guide'));
  });

  const importFile = async () => {
    await renderRoute();
    await screen.findByText('Outpatient');
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    const dialog = await screen.findByRole('dialog', { name: 'Import lookup mappings' });
    fireEvent.change(dialog.querySelector('input[type="file"]')!, { target: { files: [new File(['a'], 'codes.csv', { type: 'text/csv' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Import file' }));
  };

  it('shows what an import added and which rows it left out', async () => {
    api.importLookups.mockResolvedValue({ imported: 3, updated: 1, skipped: 2, errors: [{ row: 4, error: 'No target code' }, { sourceId: 'X9', error: 'Too long' }] });
    await importFile();
    expect(await screen.findByText('Import finished, some rows were left out')).toBeInTheDocument();
    expect(screen.getByText('Row 4: No target code')).toBeInTheDocument();
    expect(screen.getByText('Source code X9: Too long')).toBeInTheDocument();
  });

  it('says nothing was imported, and why, when the file is refused', async () => {
    api.importLookups.mockRejectedValue(Object.assign(new Error('No valid lookups found in file'), { details: { errors: [{ row: 2, error: 'No source code' }] } }));
    await importFile();
    expect(await screen.findByText('Nothing was imported')).toBeInTheDocument();
    expect(screen.getByText('Row 2: No source code')).toBeInTheDocument();
  });

  it('explains an empty table and offers a first mapping', async () => {
    api.getLookups.mockResolvedValue({ lookups: [], total: 0 });
    await renderRoute();
    expect(await screen.findByText('No lookup mappings yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'New mapping' }).length).toBeGreaterThan(0);
  });
});
