import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import { App } from '../components/common/controls';

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  loginWithToken: vi.fn(),
  navigate: vi.fn(),
  verifyMfaLogin: vi.fn(),
  getMfaStatus: vi.fn(),
  startMfaSetup: vi.fn(),
  enableMfa: vi.fn(),
  disableMfa: vi.fn(),
  regenerateMfaBackupCodes: vi.fn(),
  getPasswordEmailsEnabled: vi.fn(),
  listAdminUsers: vi.fn(),
  listAdminOrgSummaries: vi.fn(),
  resetAdminUserMfa: vi.fn(),
  copyTextToClipboard: vi.fn(),
}));

vi.mock('../app/auth-context', () => ({
  useAuth: () => ({
    user: { id: 'u-admin', email: 'admin@example.test', role: 'SUPER_ADMIN' },
    login: mocks.login,
    loginWithToken: mocks.loginWithToken,
  }),
}));

vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 1 }) }));

vi.mock('../services/auth-api', () => ({
  getSsoConfig: () => Promise.resolve({ providers: [] }),
  getSsoStartUrl: () => '/api/v1/auth/sso/start',
  getDemoLoginEnabled: () => Promise.resolve(false),
  demoLogin: vi.fn(),
}));

vi.mock('../services/api', () => ({
  APIError: class APIError extends Error {
    code?: string;
    statusCode: number;
    constructor(message: string, statusCode: number, code?: string) {
      super(message);
      this.statusCode = statusCode;
      this.code = code;
    }
  },
  getPasswordEmailsEnabled: mocks.getPasswordEmailsEnabled,
  verifyMfaLogin: mocks.verifyMfaLogin,
  getMfaStatus: mocks.getMfaStatus,
  startMfaSetup: mocks.startMfaSetup,
  enableMfa: mocks.enableMfa,
  disableMfa: mocks.disableMfa,
  regenerateMfaBackupCodes: mocks.regenerateMfaBackupCodes,
  listAdminUsers: mocks.listAdminUsers,
  listAdminOrgSummaries: mocks.listAdminOrgSummaries,
  resetAdminUserMfa: mocks.resetAdminUserMfa,
  createAdminUser: vi.fn(),
  updateAdminUser: vi.fn(),
  setAdminUserActive: vi.fn(),
  resetAdminUserPassword: vi.fn(),
  sendAdminPasswordResetLink: vi.fn(),
}));

vi.mock('../utils/clipboard', () => ({
  copyTextToClipboard: mocks.copyTextToClipboard,
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mocks.navigate };
});

import { LoginRoute } from '../features/auth/LoginRoute';
import { TwoStepSignInDialog } from '../features/auth/TwoStepSignInDialog';
import { UserManagementRoute } from '../features/settings/UserManagementRoute';

const SAMPLE_CODES = Array.from({ length: 10 }, (_, idx) => `CODE-${idx + 1}-ABCD`);
const SAMPLE_SETUP = {
  secret: 'JBSWY3DPEHPK3PXP',
  otpauthUrl: 'otpauth://totp/App:user@example.test?secret=JBSWY3DPEHPK3PXP&issuer=App',
};

function makeApiError(message: string, statusCode: number, code: string) {
  return Object.assign(new Error(message), { statusCode, code });
}

describe('two-step sign-in (MFA)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, '', '/login');
    HTMLDialogElement.prototype.showModal ??= function showModal() {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function close() {
      this.removeAttribute('open');
    };
    mocks.getPasswordEmailsEnabled.mockResolvedValue(false);
    mocks.listAdminOrgSummaries.mockResolvedValue([{ orgId: 1, name: 'Main Org' }]);
    mocks.copyTextToClipboard.mockResolvedValue(true);
    globalThis.URL.createObjectURL ??= vi.fn(() => 'blob:mock');
    globalThis.URL.revokeObjectURL ??= vi.fn();
  });

  it('completes the second sign-in step and handles invalid, expired, and locked errors', async () => {
    const user = userEvent.setup();
    mocks.login.mockResolvedValueOnce({ mfaRequired: true, mfaToken: 'challenge-token-1' });
    mocks.verifyMfaLogin
      .mockRejectedValueOnce(makeApiError('Invalid code', 401, 'MFA_CODE_INVALID'))
      .mockResolvedValueOnce({
        accessToken: 'jwt-ok',
        user: { id: 'u1', email: 'user@example.test', role: 'ADMIN' },
      });

    render(<ThemeProvider><LoginRoute /></ThemeProvider>);

    await user.type(screen.getByLabelText('Email'), 'user@example.test');
    await user.type(screen.getByLabelText('Password'), 'Password123!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    const codeInput = await screen.findByLabelText('Verification code');
    expect(codeInput).toHaveAttribute('autocomplete', 'one-time-code');
    expect(codeInput).toHaveAttribute('inputmode', 'numeric');
    expect(screen.getByText(/Use a backup code/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toBeInTheDocument();
    expect(localStorage.getItem('integration_gateway_token')).toBeNull();
    expect(window.location.href).not.toContain('challenge-token-1');

    // Invalid code stays on the step
    await user.type(codeInput, '000000');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText(/That code did not work/i)).toBeInTheDocument();

    // Valid code signs in
    await user.clear(codeInput);
    await user.type(codeInput, '123456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    await waitFor(() =>
      expect(mocks.verifyMfaLogin).toHaveBeenLastCalledWith('challenge-token-1', '123456')
    );
    await waitFor(() =>
      expect(mocks.loginWithToken).toHaveBeenCalledWith({
        accessToken: 'jwt-ok',
        user: { id: 'u1', email: 'user@example.test', role: 'ADMIN' },
      })
    );
    expect(mocks.navigate).toHaveBeenCalledWith('/admin/orgs', { replace: true });
  });

  it('returns to sign-in on MFA_EXPIRED and disables submit on MFA_LOCKED', async () => {
    const user = userEvent.setup();
    mocks.login.mockResolvedValueOnce({ mfaRequired: true, mfaToken: 'challenge-expired' });
    mocks.verifyMfaLogin.mockRejectedValueOnce(makeApiError('Expired', 401, 'MFA_EXPIRED'));

    const { unmount } = render(<ThemeProvider><LoginRoute /></ThemeProvider>);
    await user.type(screen.getByLabelText('Email'), 'user@example.test');
    await user.type(screen.getByLabelText('Password'), 'Password123!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await user.type(await screen.findByLabelText('Verification code'), '111111');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    expect(await screen.findByText(/Your sign-in timed out/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
    unmount();

    mocks.login.mockResolvedValueOnce({ mfaRequired: true, mfaToken: 'challenge-locked' });
    mocks.verifyMfaLogin.mockRejectedValueOnce(makeApiError('Locked', 429, 'MFA_LOCKED'));

    render(<ThemeProvider><LoginRoute /></ThemeProvider>);
    await user.type(screen.getByLabelText('Email'), 'user@example.test');
    await user.type(screen.getByLabelText('Password'), 'Password123!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await user.type(await screen.findByLabelText('Verification code'), '222222');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    expect(await screen.findByText(/Too many wrong codes/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verify' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('walks through forced setup with QR code and backup codes before signing in', async () => {
    const user = userEvent.setup();
    mocks.login.mockResolvedValueOnce({ mfaSetupRequired: true, mfaToken: 'setup-token-9' });
    mocks.startMfaSetup.mockResolvedValueOnce(SAMPLE_SETUP);
    mocks.enableMfa.mockResolvedValueOnce({
      backupCodes: SAMPLE_CODES,
      accessToken: 'jwt-after-setup',
      user: { id: 'u2', email: 'new@example.test', role: 'ORG_ADMIN' },
    });

    render(<ThemeProvider><LoginRoute /></ThemeProvider>);
    await user.type(screen.getByLabelText('Email'), 'new@example.test');
    await user.type(screen.getByLabelText('Password'), 'Password123!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    expect(mocks.startMfaSetup).toHaveBeenCalledWith('setup-token-9');
    expect(screen.getByAltText('QR code for your authenticator app')).toHaveAttribute(
      'src',
      expect.stringContaining('data:image/svg+xml')
    );

    await user.type(screen.getByLabelText('Verification code'), '654321');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText('CODE-1-ABCD')).toBeInTheDocument();
    expect(screen.getByText('CODE-10-ABCD')).toBeInTheDocument();
    // Must not sign in until backup codes are acknowledged.
    expect(mocks.loginWithToken).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() =>
      expect(mocks.copyTextToClipboard).toHaveBeenCalledWith(SAMPLE_CODES.join('\n'))
    );
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'I have saved them' }));
    expect(mocks.loginWithToken).toHaveBeenCalledWith({
      accessToken: 'jwt-after-setup',
      user: { id: 'u2', email: 'new@example.test', role: 'ORG_ADMIN' },
    });
    expect(mocks.navigate).toHaveBeenCalledWith('/dashboard', { replace: true });
    expect(JSON.stringify(localStorage)).not.toContain('JBSWY3DPEHPK3PXP');
    expect(JSON.stringify(localStorage)).not.toContain('CODE-1-ABCD');
  });

  it('sets up, hides turn off when required, regenerates codes, and turns off in account dialog', async () => {
    const user = userEvent.setup();
    mocks.getMfaStatus
      .mockResolvedValueOnce({ enabled: false, required: false, backupCodesLeft: 0, available: true })
      .mockResolvedValueOnce({ enabled: true, required: true, backupCodesLeft: 10, available: true });
    mocks.startMfaSetup.mockResolvedValueOnce(SAMPLE_SETUP);
    mocks.enableMfa.mockResolvedValueOnce({ backupCodes: SAMPLE_CODES });

    const { unmount } = render(
      <ThemeProvider><App><TwoStepSignInDialog onClose={vi.fn()} /></App></ThemeProvider>
    );

    expect(await screen.findByText('Off')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Verification code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByText('CODE-1-ABCD')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'I have saved them' }));

    expect(await screen.findByText('10 backup codes left')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn off' })).not.toBeInTheDocument();
    unmount();

    // Now test regenerating backup codes, policy error, and turn off when optional
    const NEW_CODES = Array.from({ length: 10 }, (_, idx) => `NEW-${idx + 1}-WXYZ`);
    mocks.getMfaStatus
      .mockResolvedValueOnce({ enabled: true, required: false, backupCodesLeft: 7, available: true })
      .mockResolvedValueOnce({ enabled: true, required: false, backupCodesLeft: 10, available: true })
      .mockResolvedValueOnce({ enabled: true, required: false, backupCodesLeft: 10, available: true })
      .mockResolvedValueOnce({ enabled: false, required: false, backupCodesLeft: 0, available: true });
    mocks.regenerateMfaBackupCodes.mockResolvedValueOnce({ backupCodes: NEW_CODES });
    mocks.disableMfa
      .mockRejectedValueOnce(makeApiError('Required by policy', 403, 'MFA_REQUIRED_BY_POLICY'))
      .mockResolvedValueOnce({ ok: true });

    render(
      <ThemeProvider><App><TwoStepSignInDialog onClose={vi.fn()} /></App></ThemeProvider>
    );

    expect(await screen.findByText('7 backup codes left')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New backup codes' }));
    await user.type(screen.getByLabelText('Verification code'), '222333');
    await user.click(screen.getByRole('button', { name: 'Get new codes' }));
    expect(await screen.findByText('NEW-1-WXYZ')).toBeInTheDocument();
    expect(mocks.regenerateMfaBackupCodes).toHaveBeenCalledWith('222333');
    await user.click(screen.getByRole('button', { name: 'I have saved them' }));
    expect(await screen.findByText('10 backup codes left')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    await user.type(screen.getByLabelText('Password'), 'CurrentPass123!');
    await user.type(screen.getByLabelText('Verification code'), '654321');
    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(await screen.findByText(/cannot be turned off/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Turn off' }));

    await waitFor(() =>
      expect(mocks.disableMfa).toHaveBeenLastCalledWith('CurrentPass123!', '654321')
    );
    expect(await screen.findByText('Off')).toBeInTheDocument();
  });

  it('shows MFA status badge and resets two-step sign-in on Users page after confirmation', async () => {
    mocks.listAdminUsers.mockResolvedValue({
      users: [
        { id: 'u1', email: 'mfa@example.test', role: 'VIEWER', orgId: 1, isActive: true, mfaEnabled: true },
        { id: 'u2', email: 'plain@example.test', role: 'VIEWER', orgId: 1, isActive: true, mfaEnabled: false },
      ],
      total: 2,
    });
    mocks.resetAdminUserMfa.mockResolvedValueOnce({ ok: true });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <ThemeProvider>
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <App><UserManagementRoute /></App>
          </MemoryRouter>
        </QueryClientProvider>
      </ThemeProvider>
    );

    expect(await screen.findByText('mfa@example.test')).toBeInTheDocument();
    expect(screen.getByText('On')).toBeInTheDocument();
    expect(screen.getByText('Off')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reset two-step sign-in for plain@example.test' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset two-step sign-in for mfa@example.test' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Reset two-step sign-in?')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset two-step sign-in' }));

    await waitFor(() => expect(mocks.resetAdminUserMfa).toHaveBeenCalledWith('u1'));
    expect(await screen.findByText('Two-step sign-in reset')).toBeInTheDocument();
  });
});
