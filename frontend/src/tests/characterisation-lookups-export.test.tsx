import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

// Characterisation (issue #14): what the Lookup tables export says when it finishes.
// KNOWN BUG: #20 — the label never reports how many rows the export wrote.
// See docs/design/known-delivery-bugs.md.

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

describe('characterisation: Lookup tables export', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // One row on the page, 500 matching in total; the server export would write all 500.
    api.getLookups.mockResolvedValue({ lookups: rows, total: 500 });
    api.getLookupTypes.mockResolvedValue({ types: ['VISIT_TYPE'] });
    api.exportLookups.mockResolvedValue(undefined);
  });

  it('current: completion says only "Export complete", with no count', async () => {
    await exportOnce();
    expect(finish).toHaveBeenCalledWith('Export complete');
  });

  // KNOWN BUG: #20. The label should say how many rows were written.
  it.fails('should report the number of rows the export wrote', async () => {
    await exportOnce();
    expect(finish.mock.calls[0][0]).toMatch(/\d/);
  });
});
