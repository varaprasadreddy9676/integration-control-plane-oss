import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Modal } from '@/components/common/controls';
import { ThemeProvider } from '../app/theme-provider';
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
  createInstanceBackup: vi.fn(),
  previewInstanceBackup: vi.fn(),
  restoreInstanceBackup: vi.fn(),
  getSignInProviders: vi.fn(),
  saveSignInProvider: vi.fn(),
  deleteSignInProvider: vi.fn(),
  listAdminOrgSummaries: vi.fn(async () => [{ orgId: 1, name: 'Example Org' }]),
}));

const open = (section: string) => render(
  <ThemeProvider>
    <MemoryRouter initialEntries={[`/admin/instance/${section}`]}>
      <Routes>
        <Route path="/admin/instance/:section?" element={<InstanceSettingsRoute />} />
        <Route path="/settings/updates" element={<p>Updates page</p>} />
      </Routes>
    </MemoryRouter>
  </ThemeProvider>
);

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
    Modal.destroyAll();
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
    expect(screen.getByText('https://console.example.test/api/v1/auth/sso/callback')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Client secret')).toHaveValue('********');
    // Numbered setup steps for the provider being edited.
    expect(screen.getByText(/Authorized redirect URIs/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Add a provider' }));
    await user.click(screen.getByRole('button', { name: 'Add a rule' }));
    expect(screen.getByLabelText('Email domain')).toBeInTheDocument();
    // Plain role names only; nothing that reaches every organization.
    expect(screen.queryByText(/SUPER_ADMIN|Super admin/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    expect(await screen.findByText('Each join rule needs an email domain such as example.com, an organization and a role.')).toBeInTheDocument();
    expect(api.saveSignInProvider).not.toHaveBeenCalled();
  });

  it.each([
    ['No settings in this section', () => Promise.resolve({ settings: [] })],
    ['Could not load the server settings', () => Promise.reject(new Error('offline'))],
  ])('says "%s" instead of leaving the section blank', async (text, answer) => {
    vi.mocked(api.getInstanceSettings).mockImplementationOnce(answer);
    render(
      <MemoryRouter initialEntries={['/admin/instance/general']}>
        <Routes>
          <Route path="/admin/instance/:section?" element={<InstanceSettingsRoute />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  const pool = { key: 'stagePoolSize', label: 'Stage runner pool size', description: 'How many scripts run at once.', type: 'integer', min: 1, max: 128, defaultValue: 4, applies: 'restart' as const, value: 8, isSecret: false };
  const answer = async (name: string) => userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name }));

  it('shows range and default, never turns an empty number into 0, and says when a saved change is not active yet', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getInstanceSettings).mockResolvedValue({ settings: [pool] });
    vi.mocked(api.updateInstanceSetting).mockResolvedValue({ setting: pool });
    open('performance');
    const field = await screen.findByLabelText(/^Stage runner pool size/);
    expect(screen.getByText('How many scripts run at once. From 1 to 128. Default: 4.')).toBeInTheDocument();
    expect(screen.getByText('Applies after restart')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save Stage runner pool size' });

    await user.clear(field);
    await user.click(save);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.updateInstanceSetting).not.toHaveBeenCalled();

    await user.clear(field);
    await user.type(field, '12');
    vi.mocked(api.getInstanceSettings).mockResolvedValue({ settings: [{ ...pool, value: 12, awaitsRestart: true }] });
    await user.click(save);
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('from 8 to 12');
    await answer('Save');
    await waitFor(() => expect(api.updateInstanceSetting).toHaveBeenCalledWith('stagePoolSize', 12));
    expect(await screen.findByText('Stage runner pool size is saved but not active yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Go to Updates and restart' }));
    expect(await screen.findByText('Updates page')).toBeInTheDocument();
  });

  it('confirms a reset with the current and the default value', async () => {
    vi.mocked(api.getInstanceSettings).mockResolvedValue({ settings: [pool] });
    vi.mocked(api.resetInstanceSetting).mockResolvedValue({ setting: pool });
    open('performance');
    await userEvent.click(await screen.findByRole('button', { name: 'Reset Stage runner pool size to default' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Now: 8. Default: 4.');
    expect(api.resetInstanceSetting).not.toHaveBeenCalled();
    await answer('Reset to default');
    await waitFor(() => expect(api.resetInstanceSetting).toHaveBeenCalledWith('stagePoolSize'));
  });

  it('removes editable server email fields and links to outbound integrations', async () => {
    open('email');
    expect(await screen.findByText('Gateway email')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open outbound integrations' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Email' })).toBeNull();
    expect(screen.queryByLabelText('SMTP host')).toBeNull();
    expect(screen.getByRole('button', { name: 'General' })).toHaveAttribute('aria-current', 'page');
  });

  it('reads a chosen file, says in sentences what it changes, and confirms that server settings are overwritten', async () => {
    const user = userEvent.setup();
    vi.mocked(api.previewInstanceBackup).mockResolvedValue({
      summary: { organizationsCreated: 1, organizationsOverwritten: 2, integrationsCreated: 0, integrationsOverwritten: 5, settings: 3 },
      settingChanges: [{ key: 'stagePoolSize', label: 'Stage runner pool size', from: 8, to: 4 }],
    });
    vi.mocked(api.restoreInstanceBackup).mockResolvedValue({ summary: { organizationsCreated: 1, organizationsOverwritten: 2, integrationsCreated: 0, integrationsOverwritten: 5, settingsOverwritten: 3 } });
    open('backup');
    await user.type(await screen.findByLabelText(/^Passphrase/), 'a long passphrase');
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['{"cipher":"x"}'], 'settings.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => '{"cipher":"x"}' }); // jsdom has no File.text()
    await user.upload(input, file);
    await user.click(screen.getByRole('button', { name: 'Check what would change' }));
    expect(await screen.findByText('Add 1 organization and overwrite 2.')).toBeInTheDocument();
    expect(screen.getByText('Stage runner pool size: from 8 to 4')).toBeInTheDocument();
    expect(api.previewInstanceBackup).toHaveBeenCalledWith('a long passphrase', { cipher: 'x' });
    await user.click(screen.getByRole('button', { name: 'Load the file' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('It overwrites 2 organizations, 5 integrations and 1 server setting here');
    expect(api.restoreInstanceBackup).not.toHaveBeenCalled();
    await answer('Load the file');
    await waitFor(() => expect(api.restoreInstanceBackup).toHaveBeenCalledWith('a long passphrase', { cipher: 'x' }));
  });
});
