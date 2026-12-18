import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { createAppQueryClient } from '../app/query-client';
import { TenantProvider, useTenant } from '../app/tenant-context';

vi.mock('../app/auth-context', () => ({
  useAuth: () => ({ user: { id: 'user-alpha', role: 'SUPER_ADMIN' }, isAuthenticated: true }),
}));

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  let currentOrg: number | null = null;
  return {
    ...actual,
    setCurrentOrgId: (orgId: number | null) => {
      currentOrg = orgId;
      actual.setCurrentOrgId(orgId);
    },
    getCurrentOrgId: () => currentOrg,
    getTenantInfo: vi.fn(async () => ({ orgId: currentOrg, tenantName: `Org ${currentOrg}` })),
  };
});

const OrgSwitchHarness = () => {
  const { orgId, setManualOrgId } = useTenant();
  return (
    <div>
      <div data-testid="org">{orgId}</div>
      <button onClick={() => setManualOrgId(84)}>Switch org</button>
    </div>
  );
};

describe('switching organization from a record lands on its parent list in the new scope', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it.each<[string, string, string | undefined]>([
    ['/integrations/507f1f77bcf86cd799439011?orgId=4101', '/integrations', undefined],
    ['/inbound-integrations/507f1f77bcf86cd799439011?orgId=4101', '/integrations', 'tab=inbound'],
    ['/scheduled-jobs/507f1f77bcf86cd799439011?orgId=4101', '/scheduled-jobs', undefined],
    ['/lookups/507f1f77bcf86cd799439011?orgId=4101', '/lookups', undefined],
    ['/templates/507f1f77bcf86cd799439011?orgId=4101', '/templates', undefined],
    ['/logs/507f1f77bcf86cd799439011?orgId=4101', '/logs', undefined],
    ['/versions/orders-webhook?orgId=4101', '/integrations', undefined],
    ['/flow-builder/507f1f77bcf86cd799439011?orgId=4101', '/flow-builder', undefined],
  ])('calling setManualOrgId from %s moves to %s in the new organization', async (initialUrl, expectedPath, expectedParam) => {
    window.history.replaceState({}, '', initialUrl);
    const queryClient = createAppQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });

    render(
      <BrowserRouter>
        <QueryClientProvider client={queryClient}>
          <TenantProvider>
            <OrgSwitchHarness />
          </TenantProvider>
        </QueryClientProvider>
      </BrowserRouter>
    );

    await screen.findByText('4101');
    fireEvent.click(screen.getByRole('button', { name: 'Switch org' }));

    await waitFor(() => {
      expect(screen.getByTestId('org')).toHaveTextContent('84');
      expect(window.location.pathname).toBe(expectedPath);
      expect(window.location.search).toContain('orgId=84');
      if (expectedParam) {
        expect(window.location.search).toContain(expectedParam);
      }
    });
  });

  it('clears old ID filters, selections, previews, and sensitive search terms while keeping compatible filters on org switch', async () => {
    window.history.replaceState(
      {},
      '',
      '/logs?orgId=4101&status=FAILED&direction=OUTBOUND&integrationId=507f1f77bcf86cd799439011&logId=log-99&selected=row-1&preview=true&search=patient%40example.com&page=4'
    );
    const queryClient = createAppQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });

    render(
      <BrowserRouter>
        <QueryClientProvider client={queryClient}>
          <TenantProvider>
            <OrgSwitchHarness />
          </TenantProvider>
        </QueryClientProvider>
      </BrowserRouter>
    );

    await screen.findByText('4101');
    fireEvent.click(screen.getByRole('button', { name: 'Switch org' }));

    await waitFor(() => {
      expect(screen.getByTestId('org')).toHaveTextContent('84');
      const params = new URLSearchParams(window.location.search);
      expect(params.get('orgId')).toBe('84');
      expect(params.get('status')).toBe('FAILED');
      expect(params.get('direction')).toBe('OUTBOUND');
      expect(params.get('integrationId')).toBeNull();
      expect(params.get('logId')).toBeNull();
      expect(params.get('selected')).toBeNull();
      expect(params.get('preview')).toBeNull();
      expect(params.get('search')).toBeNull();
      expect(params.get('page')).toBeNull();
    });
  });
});
