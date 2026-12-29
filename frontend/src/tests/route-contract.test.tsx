import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import app from '../app/App.tsx?raw';
import { ThemeProvider } from '../app/theme-provider';

vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'SUPER_ADMIN' }, isAuthenticated: true }) }));
vi.mock('../app/tenant-context', () => ({
  useTenant: () => ({ orgId: 7, tenant: { name: 'Sample', region: 'West', timezone: 'UTC' } }),
}));

// Follow the actual router declarations, including feature-gated paths and redirects.
const routes = [
  ...Array.from(app.matchAll(/<Route path="([^"]+)" element=\{<(\w+)([^>]*)/g), ([, path, name, props]) => ({
  path,
  name,
  props,
  pattern: path,
  })),
  // The dashboard declaration selects DashboardRoute or PortalStart with a ternary,
  // so the simple component-name matcher above cannot identify its normal page.
  { path: '/dashboard', name: 'DashboardRoute', props: '', pattern: '/dashboard' },
];
const modules = import.meta.glob<Record<string, ComponentType<{ mode?: string }>>>('../features/**/*{Route,Page}.tsx');
it('accounts for every route declaration', () => {
  expect(routes).toHaveLength(57);
  expect(routes.length).toBe(app.match(/<Route path=/g)?.length);
});

it('accounts for the removed versions screen through its History redirect', () => {
  expect(routes).toContainEqual(expect.objectContaining({ path: '/versions/:integrationName/*', name: 'LegacyVersionsRedirect' }));
  expect(app).toContain('`/integrations/${encodeURIComponent(integration.id)}?history=1`');
  expect(app).toContain('return <Navigate to="/integrations" replace />');
});

const creationRoutes = routes
  .filter(({ path }) => ['/integrations/:id', '/inbound-integrations/:id'].includes(path))
  .map((route) => ({ ...route, path: route.path.replace(':id', 'new') }));

it.each([...routes.filter(({ name }) => name !== 'LegacyVersionsRedirect' && name !== 'Navigate'), ...creationRoutes])('$path renders one page header with the declared slots', async (entry) => {
  const target = entry.props.match(/to="([^"]+)"/)?.[1];
  const route = target ? routes.find((r) => r.path === target.split('?')[0])! : entry;
  const files = Object.keys(modules).filter((file) => file.endsWith('/' + route.name + '.tsx'));
  expect(files).toHaveLength(1);
  const mod = await modules[files[0]]();
  const Page = mod[route.name] ?? mod.default;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  for (const key of ['integration', 'inbound-integration', 'scheduled-job', 'template', 'log']) {
    client.setQueryData([key, 'sample'], { id: 'sample', name: 'Sample delivery', status: 'SUCCESS', attempts: [] });
  }
  const url = target ?? route.path.replace(/:\w+\??/g, 'sample');
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(
    <MemoryRouter initialEntries={[url]}>
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <Routes>
            <Route path={route.pattern} element={<Page mode={route.props.match(/mode="([^"]+)"/)?.[1]} />} />
          </Routes>
        </ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
  client.clear();
  const headers = root.querySelectorAll('.page-template > .page-header');
  expect(headers).toHaveLength(1);
  const header = headers[0];
  expect(header.querySelectorAll('h1')).toHaveLength(1);
  expect(header.querySelector('h1')?.textContent?.trim()).toBeTruthy();
  expect(header.querySelectorAll('[data-variant="primary"]').length).toBeLessThanOrEqual(1);
  // A breadcrumb leads back to a list, so only pages below one have it.
  const breadcrumb = header.querySelector('.page-header-breadcrumb');
  const belowList = /\/(:\w+|new|stats|lookup-guide)$/.test(route.path);
  if (belowList) expect(breadcrumb?.querySelector('a')?.textContent?.trim()).toBeTruthy();
  else expect(breadcrumb).toBeNull();
  if (['/settings', '/integrations/:id'].includes(route.path)) {
    expect(header.querySelector('.page-header-summary')?.textContent?.trim()).toBeTruthy();
  }
});
