import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LoginRoute, validateLogin } from '../features/auth/LoginRoute';
import { ThemeProvider } from '../app/theme-provider';

const { loginMock, navigateMock, ssoConfigMock, ssoStartUrlMock, passwordEmailsEnabledMock } = vi.hoisted(() => ({
  loginMock: vi.fn(),
  navigateMock: vi.fn(),
  ssoConfigMock: vi.fn(),
  ssoStartUrlMock: vi.fn((provider: string, redirect: string) => `/api/v1/auth/sso/start?provider=${provider}&redirect=${encodeURIComponent(redirect)}`),
  passwordEmailsEnabledMock: vi.fn(),
}));

vi.mock('../app/auth-context', () => ({ useAuth: () => ({ login: loginMock }) }));
vi.mock('../services/auth-api', () => ({
  getSsoConfig: ssoConfigMock,
  getSsoStartUrl: ssoStartUrlMock,
  getDemoLoginEnabled: () => Promise.resolve(false),
  demoLogin: vi.fn(),
}));
vi.mock('../services/api', () => ({
  getPasswordEmailsEnabled: passwordEmailsEnabledMock,
}));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigateMock };
});

describe('LoginRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    ssoConfigMock.mockResolvedValue({ providers: [] });
    passwordEmailsEnabledMock.mockResolvedValue(false);
  });

  it('shows authentication failures in the sign-in form', async () => {
    loginMock.mockRejectedValue(new Error('Account is disabled'));
    const user = userEvent.setup();
    render(<ThemeProvider><LoginRoute /></ThemeProvider>);

    await user.type(screen.getByLabelText('Email'), 'operator@example.com');
    await user.type(screen.getByLabelText('Password'), 'incorrect-password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Account is disabled')).toBeInTheDocument();
    expect(loginMock).toHaveBeenCalledWith('operator@example.com', 'incorrect-password');
  });

  it('asks for an email and password before signing in', async () => {
    const user = userEvent.setup();
    render(<ThemeProvider><LoginRoute /></ThemeProvider>);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Enter your email address')).toBeInTheDocument();
    expect(screen.getByText('Enter your password')).toBeInTheDocument();
    expect(loginMock).not.toHaveBeenCalled();
  });

  it('checks the email format', () => {
    expect(validateLogin({ email: 'nope', password: 'x' })).toEqual({ email: 'Enter a valid email address' });
    expect(validateLogin({ email: ' a@example.test ', password: 'x' })).toEqual({});
    expect(validateLogin({ email: '', password: '' })).toEqual({ email: 'Enter your email address', password: 'Enter your password' });
  });

  it('clears stale entity scope and returns to the stored redirect after login', async () => {
    loginMock.mockResolvedValue(undefined);
    localStorage.setItem('integration_gateway_entity_rid', 'old-entity');
    sessionStorage.setItem('integration_gateway_entity_rid', 'old-entity');
    sessionStorage.setItem('auth_redirect', '/logs?orgId=33');
    const user = userEvent.setup();
    render(<ThemeProvider><LoginRoute /></ThemeProvider>);

    await user.type(screen.getByLabelText('Email'), 'operator@example.com');
    await user.type(screen.getByLabelText('Password'), 'correct-password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/logs?orgId=33', { replace: true }));
    expect(localStorage.getItem('integration_gateway_entity_rid')).toBeNull();
    expect(sessionStorage.getItem('integration_gateway_entity_rid')).toBeNull();
    expect(sessionStorage.getItem('auth_redirect')).toBeNull();
  });

  it('hides SSO buttons when the backend reports no enabled providers', async () => {
    render(<ThemeProvider><LoginRoute /></ThemeProvider>);
    await waitFor(() => expect(ssoConfigMock).toHaveBeenCalledOnce());
    expect(screen.queryByRole('button', { name: 'Continue with SSO' })).not.toBeInTheDocument();
  });

  it('shows one button per enabled provider in order', async () => {
    ssoConfigMock.mockResolvedValue({ providers: [
      { id: 'google-id', type: 'google', label: 'Continue with Google' },
      { id: 'github-id', type: 'github', label: 'Continue with GitHub' },
    ] });
    render(<ThemeProvider><LoginRoute /></ThemeProvider>);
    const buttons = await screen.findAllByRole('button', { name: /Continue with/ });
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Continue with Google', 'Continue with GitHub']);
  });

  it('shows a plain message for a known SSO failure code', async () => {
    window.history.replaceState({}, '', '/login?sso_error=user_not_found');
    render(<ThemeProvider><LoginRoute /></ThemeProvider>);
    expect(screen.getByText('No account for this email. Ask an administrator to add you.')).toBeInTheDocument();
    await waitFor(() => expect(ssoConfigMock).toHaveBeenCalledOnce());
  });

  it('opens first-run setup on a brand-new install instead of an unusable sign-in', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ needsSetup: true, adminExists: false }), { status: 200 })
    );
    render(<ThemeProvider><LoginRoute /></ThemeProvider>);
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/setup', { replace: true }));
    fetchMock.mockRestore();
  });

  it('stays on sign-in once setup is done', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ needsSetup: false, adminExists: true }), { status: 200 })
    );
    render(<ThemeProvider><LoginRoute /></ThemeProvider>);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(navigateMock).not.toHaveBeenCalledWith('/setup', expect.anything());
    fetchMock.mockRestore();
  });

  it('hides the Forgot password? link when password emails are disabled', async () => {
    passwordEmailsEnabledMock.mockResolvedValue(false);
    render(<ThemeProvider><LoginRoute /></ThemeProvider>);
    await waitFor(() => expect(passwordEmailsEnabledMock).toHaveBeenCalledOnce());
    expect(screen.queryByRole('link', { name: 'Forgot password?' })).not.toBeInTheDocument();
  });

  it('shows the Forgot password? link when password emails are enabled', async () => {
    passwordEmailsEnabledMock.mockResolvedValue(true);
    render(<ThemeProvider><LoginRoute /></ThemeProvider>);
    const link = await screen.findByRole('link', { name: 'Forgot password?' });
    expect(link).toHaveAttribute('href', '/forgot-password');
    await userEvent.setup().click(link);
    expect(navigateMock).toHaveBeenCalledWith('/forgot-password');
  });
});
