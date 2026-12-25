import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { LoginModal } from '../features/landing/LoginModal';
import { DemoViewerBanner } from '../components/common/DemoViewerBanner';

const { loginWithToken, demoLogin, getDemoLoginEnabled, authState } = vi.hoisted(() => ({
  loginWithToken: vi.fn(),
  demoLogin: vi.fn(),
  getDemoLoginEnabled: vi.fn(),
  authState: { user: null as null | { role: string; isDemo?: boolean } },
}));

vi.mock('../app/auth-context', () => ({
  useAuth: () => ({ user: authState.user, login: vi.fn(), loginWithToken }),
}));
vi.mock('../services/auth-api', () => ({
  demoLogin,
  getDemoLoginEnabled,
  getSsoConfig: () => Promise.resolve({ providers: [] }),
  getSsoStartUrl: () => '',
}));

function Location() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}

describe('demo viewer entry', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    loginWithToken.mockReset();
    demoLogin.mockReset();
    getDemoLoginEnabled.mockReset();
    authState.user = null;
  });
  afterEach(cleanup);

  it('shows Explore the demo only when the public endpoint enables it', async () => {
    getDemoLoginEnabled.mockResolvedValue(false);
    render(<MemoryRouter><LoginModal open onClose={vi.fn()} /></MemoryRouter>);
    await waitFor(() => expect(getDemoLoginEnabled).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Explore the demo' })).toBeNull();
  });

  it('stores the demo response and navigates to dashboard', async () => {
    getDemoLoginEnabled.mockResolvedValue(true);
    const response = { accessToken: 'demo-token', user: { id: 'u1', email: 'demo@example.com', role: 'VIEWER', orgId: 1, isDemo: true } };
    demoLogin.mockResolvedValue(response);
    render(<MemoryRouter initialEntries={['/']}><LoginModal open onClose={vi.fn()} /><Location /></MemoryRouter>);
    const button = await screen.findByRole('button', { name: 'Explore the demo' });
    fireEvent.click(button);
    await waitFor(() => expect(loginWithToken).toHaveBeenCalledWith(response));
    // Navigation is a separate React update, so it can land just after the login call.
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/dashboard'));
  });

  it('shows a demo login error in the popup', async () => {
    getDemoLoginEnabled.mockResolvedValue(true);
    demoLogin.mockRejectedValue(new Error('Demo access is not available'));
    render(<MemoryRouter><LoginModal open onClose={vi.fn()} /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Explore the demo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Demo access is not available');
  });

  it('shows the install banner only for the marked demo viewer', () => {
    const { rerender } = render(<DemoViewerBanner />);
    expect(screen.queryByText("You're exploring a read-only demo.")).toBeNull();
    authState.user = { role: 'VIEWER', isDemo: true };
    rerender(<DemoViewerBanner />);
    expect(screen.getByText("You're exploring a read-only demo.")).toBeTruthy();
    expect(screen.getByRole('link', { name: /Install your own in 10 minutes/ })).toHaveAttribute('href', '/#quickstart');
    authState.user = { role: 'VIEWER' };
    rerender(<DemoViewerBanner />);
    expect(screen.queryByText("You're exploring a read-only demo.")).toBeNull();
  });
});
