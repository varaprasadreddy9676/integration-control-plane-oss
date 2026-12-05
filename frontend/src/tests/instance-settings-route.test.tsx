import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { InstanceSettingsRoute } from '../features/admin/InstanceSettingsRoute';
import * as api from '../services/api';

vi.mock('../app/auth-context', () => ({
  useAuth: () => ({ user: { role: 'SUPER_ADMIN' } }),
}));

vi.mock('../services/api', () => ({
  getInstanceSettings: vi.fn(),
  updateInstanceSetting: vi.fn(),
  resetInstanceSetting: vi.fn(),
  getInstanceSettingHistory: vi.fn(),
  getInstanceVersion: vi.fn(),
  createInstanceBackup: vi.fn(),
  previewInstanceBackup: vi.fn(),
  restoreInstanceBackup: vi.fn(),
  getSignInProviders: vi.fn(),
  saveSignInProvider: vi.fn(),
  deleteSignInProvider: vi.fn(),
}));

describe('InstanceSettingsRoute', () => {
  beforeEach(() => {
    vi.mocked(api.getSignInProviders).mockResolvedValue({ providers: [{ id: 'google-1', type: 'google', label: 'Continue with Google', clientId: 'id', clientSecret: '********', allowedDomains: ['example.com'], enabled: true, order: 0, autoJoinRules: [] }], callbackUrl: 'https://console.example.test/api/v1/auth/sso/callback' });
    vi.mocked(api.getInstanceSettings).mockResolvedValue({
      settings: [
        { key: 'frontendUrl', label: 'Public base URL', type: 'url', applies: 'live', value: 'https://gateway.example.test', isSecret: false },
        { key: 'logLevel', label: 'Log level', type: 'enum', applies: 'live', value: 'info', isSecret: false },
        { key: 'rateLimitMaxRequests', label: 'Global requests per window', type: 'integer', applies: 'live', value: 100, isSecret: false },
      ],
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('shows only the current instance settings page controls', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/instance/general']}>
        <Routes>
          <Route path="/admin/instance/:section?" element={<InstanceSettingsRoute />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'General' })).toBeTruthy();
    expect(screen.getByLabelText('Public base URL')).toBeTruthy();
    expect(screen.getByLabelText('Log level')).toBeTruthy();
    expect(screen.queryByLabelText('Global requests per window')).toBeNull();
    expect(screen.queryByLabelText('Error log retention (days)')).toBeNull();
  });

  it('lists environment providers as read-only and supports adding a provider with join rules', async () => {
    vi.mocked(api.getSignInProviders).mockResolvedValue({ providers: [
      { id: 'environment', type: 'oidc', label: 'Continue with legacy SSO', clientId: '', clientSecret: '', allowedDomains: [], enabled: true, order: -1, autoJoinRules: [], readOnly: true },
      { id: 'google-1', type: 'google', label: 'Continue with Google', clientId: 'id', clientSecret: '********', allowedDomains: ['example.com'], enabled: true, order: 0, autoJoinRules: [] },
    ], callbackUrl: 'https://console.example.test/api/v1/auth/sso/callback' });
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/admin/instance/sign-in']}><Routes><Route path="/admin/instance/:section?" element={<InstanceSettingsRoute />} /></Routes></MemoryRouter>);
    expect(await screen.findByText('Set by server environment')).toBeInTheDocument();
    expect(screen.getByLabelText('Callback URL')).toHaveValue('https://console.example.test/api/v1/auth/sso/callback');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Client secret')).toHaveValue('********');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    await user.click(screen.getByRole('button', { name: 'Add join rule' }));
    expect(screen.getByLabelText('Email domain')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'SUPER_ADMIN' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save provider' }));
    expect(await screen.findByText('Each join rule needs a valid email domain, organization ID, and non-super-admin role.')).toBeInTheDocument();
    expect(api.saveSignInProvider).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Copy callback URL' })).toBeInTheDocument();
  });
});
