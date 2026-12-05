import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../app/App';
import { AuthProvider } from '../app/auth-context';
import { BrandingProvider } from '../app/branding-provider';
import { TenantProvider } from '../app/tenant-context';
import { ThemeProvider } from '../app/theme-provider';

vi.mock('../hooks/useRealtimeInvalidation', () => ({
  useRealtimeInvalidation: () => undefined,
  useRealtimeIsConnected: () => true,
  useRealtimeInterval: () => undefined,
}));
vi.mock('../hooks/useActivityTracker', () => ({ usePageViewTracking: () => undefined }));

const renderRoute = (initialEntry: string, needsSetup: boolean) => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockImplementation((input: string | URL) => {
    const url = String(input);
    if (url.endsWith('/setup/status')) {
      return Promise.resolve(new Response(JSON.stringify({ needsSetup, adminExists: !needsSetup, requiresSetupCode: false }), { status: 200 }));
    }
    if (url.endsWith('/examples')) return Promise.resolve(new Response('', { status: 404 }));
    return Promise.resolve(new Response(JSON.stringify({ success: true, data: [] }), { status: 200 }));
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ThemeProvider>
          <AuthProvider>
            <TenantProvider>
              <BrandingProvider>
                <App />
              </BrandingProvider>
            </TenantProvider>
          </AuthProvider>
        </ThemeProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('root router render', () => {
  it('shows the sign-in page at / when setup is complete', async () => {
    renderRoute('/', false);
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('shows the first-run wizard at /setup when setup is needed', async () => {
    renderRoute('/setup', true);
    expect(await screen.findByText('Create your administrator account')).toBeInTheDocument();
  });
});
