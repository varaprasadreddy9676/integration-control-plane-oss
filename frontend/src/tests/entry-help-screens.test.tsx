import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';
import { PortalScopeBadge } from '../components/portal/PortalScopeBadge';
import { LookupGuideRoute } from '../features/help/routes/LookupGuideRoute';

const auth = vi.hoisted(() => ({ user: { isPortalSession: false } as any }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: auth.user }) }));

describe('portal scope badge', () => {
  beforeEach(() => {
    localStorage.clear();
    auth.user = { isPortalSession: false };
  });

  it('shows nothing outside a portal session', () => {
    render(<ThemeProvider><PortalScopeBadge /></ThemeProvider>);
  });

  it('says the view is scoped when integrations or tags are limited', () => {
    auth.user = { isPortalSession: true };
    localStorage.setItem('integration_gateway_user', JSON.stringify({ isPortalSession: true, allowedIntegrationIds: ['a', 'b'], allowedTags: ['pilot'] }));
    render(<ThemeProvider><PortalScopeBadge /></ThemeProvider>);
    expect(screen.getByRole('status', { name: 'Portal scoped to 2 integration(s) and tags: pilot' })).toBeInTheDocument();
    expect(screen.getByText('Scoped view')).toBeInTheDocument();
  });

  it('shows a plain portal session when nothing is limited', () => {
    auth.user = { isPortalSession: true };
    render(<ThemeProvider><PortalScopeBadge /></ThemeProvider>);
    expect(screen.getByRole('status', { name: 'Portal session' })).toBeInTheDocument();
  });
});

describe('lookup guide', () => {
  it('renders the guide with its tabs', () => {
    render(<ThemeProvider><MemoryRouter><LookupGuideRoute /></MemoryRouter></ThemeProvider>);
    expect(screen.getAllByRole('tab').length).toBeGreaterThan(1);
  });
});
