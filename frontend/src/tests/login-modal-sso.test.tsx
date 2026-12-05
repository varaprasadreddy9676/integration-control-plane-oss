import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { LoginModal } from '../features/landing/LoginModal';

const { loginMock, navigateMock, ssoConfigMock, ssoStartUrlMock } = vi.hoisted(() => ({
  loginMock: vi.fn(),
  navigateMock: vi.fn(),
  ssoConfigMock: vi.fn(),
  ssoStartUrlMock: vi.fn((provider: string, redirect: string) => `/api/v1/auth/sso/start?provider=${provider}&redirect=${encodeURIComponent(redirect)}`),
}));

vi.mock('../app/auth-context', () => ({ useAuth: () => ({ login: loginMock }) }));
vi.mock('../services/auth-api', () => ({
  getSsoConfig: ssoConfigMock,
  getSsoStartUrl: ssoStartUrlMock,
  getDemoLoginEnabled: () => Promise.resolve(false),
  demoLogin: vi.fn(),
}));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigateMock };
});

describe('landing login modal SSO button', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    ssoConfigMock.mockResolvedValue({ providers: [] });
  });

  it('hides the SSO button when disabled', async () => {
    render(<LoginModal open onClose={vi.fn()} />);
    await waitFor(() => expect(ssoConfigMock).toHaveBeenCalledOnce());
    expect(screen.queryByRole('button', { name: 'Continue with SSO' })).not.toBeInTheDocument();
  });

  it('shows the configured SSO label when enabled', async () => {
    ssoConfigMock.mockResolvedValue({ providers: [{ id: 'work', type: 'oidc', label: 'Work account' }] });
    render(<LoginModal open onClose={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Continue with Work account' })).toBeInTheDocument();
  });
});
