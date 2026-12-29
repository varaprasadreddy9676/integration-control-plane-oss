import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_BRANDING } from '../app/branding';
import { BrandingProvider, useBranding } from '../app/branding-provider';
import { getUIConfig, updateAdminUiConfig } from '../services/api';

vi.mock('../services/api', () => ({
  getUIConfig: vi.fn(),
  updateAdminUiConfig: vi.fn(),
}));

const tenant = vi.hoisted(() => ({ orgId: 1 }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => tenant }));

const Probe = () => {
  const { branding, updateBranding } = useBranding();
  return (
    <div>
      <span data-testid="product-name">{branding.productName}</span>
      <span data-testid="workspace-name">{branding.workspaceName ?? 'null'}</span>
      <button type="button" onClick={() => void updateBranding({ workspaceName: 'ACME' })}>
        Update workspace
      </button>
    </div>
  );
};

const renderBrandingProbe = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <BrandingProvider>
        <Probe />
      </BrandingProvider>
    </QueryClientProvider>
  );
};

describe('BrandingProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem('integration_gateway_token', 'test-admin-token');
    localStorage.setItem(
      'integration_gateway_user',
      JSON.stringify({ id: 'u1', email: 'admin@test.local', role: 'SUPER_ADMIN', orgId: null })
    );
    document.title = '';
  });

  it('skips getUIConfig for non-admin roles and unauthenticated sessions', () => {
    localStorage.clear();
    renderBrandingProbe();
    expect(getUIConfig).not.toHaveBeenCalled();

    localStorage.setItem('integration_gateway_token', 'test-org-admin-token');
    localStorage.setItem(
      'integration_gateway_user',
      JSON.stringify({ id: 'u2', email: 'org@test.local', role: 'ORG_ADMIN', orgId: 1 })
    );
    renderBrandingProbe();
    expect(getUIConfig).not.toHaveBeenCalled();
  });

  it('renders server branding and updates document.title', async () => {
    vi.mocked(getUIConfig).mockResolvedValue({
      branding: { productName: 'Acme Gateway', workspaceName: 'ACME', logoUrl: null },
    } as never);

    renderBrandingProbe();

    await waitFor(() => {
      expect(screen.getByTestId('product-name')).toHaveTextContent('Acme Gateway');
      expect(screen.getByTestId('workspace-name')).toHaveTextContent('ACME');
      expect(document.title).toBe('ACME · Acme Gateway');
    });
  });

  it('does not show values fetched for the previous organization', async () => {
    vi.mocked(getUIConfig).mockResolvedValue({ branding: { productName: 'First', workspaceName: null, logoUrl: null } } as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = () => <QueryClientProvider client={client}><BrandingProvider><Probe /></BrandingProvider></QueryClientProvider>;
    const { rerender } = render(tree());
    await waitFor(() => expect(screen.getByTestId('product-name')).toHaveTextContent('First'));
    vi.mocked(getUIConfig).mockResolvedValue({ branding: { productName: 'Second', workspaceName: null, logoUrl: null } } as never);
    tenant.orgId = 2;
    rerender(tree());
    await waitFor(() => expect(screen.getByTestId('product-name')).toHaveTextContent('Second'));
    tenant.orgId = 1;
  });

  it('falls back to DEFAULT_BRANDING when getUIConfig rejects', async () => {
    vi.mocked(getUIConfig).mockRejectedValue(new Error('Unauthorized'));

    renderBrandingProbe();

    await waitFor(() => {
      expect(getUIConfig).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByTestId('product-name')).toHaveTextContent(DEFAULT_BRANDING.productName);
    expect(document.title).toBe(DEFAULT_BRANDING.productName);
  });

  it('persists updated workspaceName via updateAdminUiConfig', async () => {
    vi.mocked(getUIConfig).mockResolvedValue({
      branding: { productName: 'Acme Gateway', workspaceName: null, logoUrl: null },
    } as never);
    vi.mocked(updateAdminUiConfig).mockResolvedValue({});

    renderBrandingProbe();

    await waitFor(() => {
      expect(screen.getByTestId('product-name')).toHaveTextContent('Acme Gateway');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Update workspace' }));

    await waitFor(() => {
      expect(updateAdminUiConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          branding: expect.objectContaining({
            workspaceName: 'ACME',
          }),
        })
      );
    });
  });

  it('treats an explicit empty workspaceName as null in branding and title', async () => {
    vi.mocked(getUIConfig).mockResolvedValue({
      branding: { productName: 'Acme Gateway', workspaceName: '', logoUrl: null },
    } as never);

    renderBrandingProbe();

    await waitFor(() => {
      expect(screen.getByTestId('product-name')).toHaveTextContent('Acme Gateway');
      expect(screen.getByTestId('workspace-name')).toHaveTextContent('null');
      expect(document.title).toBe('Acme Gateway');
    });
  });
});
