import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../components/common/controls';
import { ThemeProvider } from '../app/theme-provider';
import { ChangePasswordDialog } from '../features/auth/ChangePasswordDialog';

describe('change password dialog', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))));

  it('uses the current-user password route and closes only after it succeeds', async () => {
    const onClose = vi.fn();
    render(<ThemeProvider><App><ChangePasswordDialog userId="user-7" onClose={onClose} /></App></ThemeProvider>);
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'CurrentPassword1!' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'NewPassword2!' } });
    fireEvent.change(screen.getByLabelText('New password again'), { target: { value: 'NewPassword2!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      expect.stringContaining('/users/user-7/password'),
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ currentPassword: 'CurrentPassword1!', newPassword: 'NewPassword2!' }) })
    ));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });
});
