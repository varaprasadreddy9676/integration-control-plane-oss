import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';
import { ForgotPasswordRoute } from '../features/auth/ForgotPasswordRoute';
import { PASSWORD_RULE_TEXT, SetPasswordRoute } from '../features/auth/SetPasswordRoute';

const apiMocks = vi.hoisted(() => ({
  requestForgotPassword: vi.fn(),
  setPasswordWithToken: vi.fn(),
}));

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    requestForgotPassword: apiMocks.requestForgotPassword,
    setPasswordWithToken: apiMocks.setPasswordWithToken,
  };
});

function renderWithRouter(initialEntry: string) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/forgot-password" element={<ForgotPasswordRoute />} />
          <Route path="/set-password" element={<SetPasswordRoute />} />
          <Route path="/login" element={<div>Sign-in screen</div>} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>
  );
}

describe('ForgotPasswordRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/');
  });

  it('submits the email and displays the server message with a link back to sign in', async () => {
    apiMocks.requestForgotPassword.mockResolvedValue({
      message: 'If an account exists for that address, we have emailed a link.',
    });
    const user = userEvent.setup();
    renderWithRouter('/forgot-password');

    await user.type(screen.getByLabelText('Email'), 'person@example.test');
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));

    await waitFor(() =>
      expect(apiMocks.requestForgotPassword).toHaveBeenCalledWith('person@example.test')
    );
    expect(
      await screen.findByText('If an account exists for that address, we have emailed a link.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
  });
});

describe('SetPasswordRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/set-password#token=abc-token-123');
  });

  it('removes the token from the address bar and blocks submission when passwords do not match', async () => {
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');
    const user = userEvent.setup();
    renderWithRouter('/set-password#token=abc-token-123');

    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(replaceStateSpy).toHaveBeenCalled();
    expect(screen.getByText(PASSWORD_RULE_TEXT)).toBeInTheDocument();

    await user.type(screen.getByLabelText('New password'), 'StrongPass1!abc');
    await user.type(screen.getByLabelText('New password again'), 'DifferentPass1!abc');
    await user.click(screen.getByRole('button', { name: 'Set password' }));

    expect(
      await screen.findByText('The two passwords are not the same. Type the new password again.')
    ).toBeInTheDocument();
    expect(apiMocks.setPasswordWithToken).not.toHaveBeenCalled();
    replaceStateSpy.mockRestore();
  });

  it('offers Ask for a new link when the server responds with LINK_INVALID', async () => {
    const { APIError } = await import('../services/api');
    apiMocks.setPasswordWithToken.mockRejectedValue(
      new APIError('This link has expired.', 400, 'LINK_INVALID')
    );
    const user = userEvent.setup();
    renderWithRouter('/set-password#token=abc-token-123');

    await user.type(screen.getByLabelText('New password'), 'StrongPass1!abc');
    await user.type(screen.getByLabelText('New password again'), 'StrongPass1!abc');
    await user.click(screen.getByRole('button', { name: 'Set password' }));

    await waitFor(() =>
      expect(apiMocks.setPasswordWithToken).toHaveBeenCalledWith('abc-token-123', 'StrongPass1!abc')
    );
    expect(await screen.findByText('This link has expired.')).toBeInTheDocument();
    const askLink = screen.getByRole('link', { name: 'Ask for a new link' });
    expect(askLink).toHaveAttribute('href', '/forgot-password');
  });

  it('keeps the form usable when the server rejects a weak password', async () => {
    const { APIError } = await import('../services/api');
    apiMocks.setPasswordWithToken.mockRejectedValueOnce(new APIError(PASSWORD_RULE_TEXT, 400));
    apiMocks.setPasswordWithToken.mockResolvedValueOnce({
      message: 'Password set. You can sign in now.',
    });
    const user = userEvent.setup();
    renderWithRouter('/set-password#token=abc-token-123');

    await user.type(screen.getByLabelText('New password'), 'weak');
    await user.type(screen.getByLabelText('New password again'), 'weak');
    await user.click(screen.getByRole('button', { name: 'Set password' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(PASSWORD_RULE_TEXT);
    expect(screen.getByLabelText('New password')).toBeInTheDocument();

    await user.clear(screen.getByLabelText('New password'));
    await user.clear(screen.getByLabelText('New password again'));
    await user.type(screen.getByLabelText('New password'), 'StrongPass1!abc');
    await user.type(screen.getByLabelText('New password again'), 'StrongPass1!abc');
    await user.click(screen.getByRole('button', { name: 'Set password' }));

    expect(await screen.findByText('Password set. You can sign in now.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  });
});
