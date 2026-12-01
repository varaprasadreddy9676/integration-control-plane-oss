import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '../app/auth-context';
import { LoginSsoRoute } from '../features/auth/LoginSsoRoute';

const { exchangeMock } = vi.hoisted(() => ({ exchangeMock: vi.fn() }));
vi.mock('../services/auth-api', () => ({
  exchangeSsoCode: exchangeMock,
  login: vi.fn(),
  impersonate: vi.fn(),
}));

function renderSsoRoute(initialEntry: string) {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/login/sso" element={<LoginSsoRoute />} />
          <Route path="/dashboard" element={<div>Dashboard loaded</div>} />
          <Route path="/logs" element={<div>Logs loaded</div>} />
          <Route path="/login" element={<div>Sign-in page</div>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>
  );
}

describe('LoginSsoRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('exchanges the code, stores the token and user, and navigates to the redirect', async () => {
    exchangeMock.mockResolvedValue({
      accessToken: 'access-token',
      user: { id: 'user-1', email: 'member@example.com', role: 'ORG_USER', orgId: 21 },
    });
    renderSsoRoute('/login/sso?code=one-time&redirect=%2Flogs');

    expect(await screen.findByText('Logs loaded')).toBeInTheDocument();
    expect(exchangeMock).toHaveBeenCalledWith('one-time');
    expect(localStorage.getItem('integration_gateway_token')).toBe('access-token');
    expect(JSON.parse(localStorage.getItem('integration_gateway_user') || 'null')).toMatchObject({
      id: 'user-1', email: 'member@example.com', role: 'ORG_USER', orgId: 21,
    });
  });

  it('shows a plain error and a link back when code exchange fails', async () => {
    exchangeMock.mockRejectedValue(new Error('private provider details'));
    renderSsoRoute('/login/sso?code=expired');
    expect(await screen.findByText('Sign-in could not be completed')).toBeInTheDocument();
    expect(screen.getByText('The sign-in code may have expired or already been used. Please try again.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return to sign in' })).toHaveAttribute('href', '/login');
    await waitFor(() => expect(exchangeMock).toHaveBeenCalledOnce());
  });
});
