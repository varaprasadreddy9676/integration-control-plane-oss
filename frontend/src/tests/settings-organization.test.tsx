import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({
  clearUIConfigOverride: vi.fn(), getAdminSystemConfig: vi.fn(), getAdminUiConfig: vi.fn(), getCheckpoint: vi.fn(), getUIConfig: vi.fn(),
  getUIConfigOverride: vi.fn(), updateAdminSystemConfig: vi.fn(), updateAdminUiConfig: vi.fn(), updateCheckpoint: vi.fn(),
  updateUIConfigOverride: vi.fn(),
}));
const auth = vi.hoisted(() => ({ role: 'ADMIN' }));
vi.mock('../services/api', () => api);
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: auth.role }, impersonate: vi.fn() }) }));
vi.mock('../app/tenant-context', () => ({
  useTenant: () => ({ tenant: { tenantName: 'Example Clinic', tenantCode: 'EX1', orgId: 7, region: 'EU', timezone: 'UTC', childEntities: [] }, orgId: 7, setManualOrgId: vi.fn() }),
}));
vi.mock('../features/settings/components/AlertChannelsCard', () => ({ AlertChannelsCard: () => <div>alert channels</div> }));

async function renderRoute() {
  const { SettingsRoute, buildConfigDiff, removedKeys, describePositionChange } = await import('../features/settings/SettingsRoute');
  render(<ThemeProvider><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><SettingsRoute /></MemoryRouter></QueryClientProvider></ThemeProvider>);
  return { buildConfigDiff, removedKeys, describePositionChange };
}

describe('Organization settings (Astryx)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
    auth.role = 'ADMIN';
    api.getUIConfig.mockResolvedValue({ notifications: { failureEmailReports: { enabled: true, intervalMinutes: 15, lookbackMinutes: 60, minFailures: 1, maxItems: 25, email: '' } }, worker: { multiActionDelayMs: 100 } });
    api.getUIConfigOverride.mockResolvedValue({});
    api.getCheckpoint.mockResolvedValue({ eventSource: 'mysql', checkpoint: { lastProcessedId: 42 } });
    api.getAdminUiConfig.mockResolvedValue({ a: 1, notifications: { failureEmailReports: { enabled: false } } });
    api.getAdminSystemConfig.mockResolvedValue({ b: 2, frontendUrl: 'https://gateway.example.test' });
  });

  it('shows the organization details and says what is not set', async () => {
    await renderRoute();
    expect(await screen.findByText('Example Clinic')).toBeInTheDocument();
    expect(screen.getAllByText('Not set').length).toBeGreaterThan(0);
  });

  it('says so when the settings cannot be loaded, and retries', async () => {
    api.getUIConfig.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ worker: {} });
    await renderRoute();
    expect(await screen.findByText('Could not load alert settings')).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]);
    await waitFor(() => expect(screen.queryByText('Could not load alert settings')).not.toBeInTheDocument());
  });

  it.each([['Change position', 10, /from 42 to 10, for all organizations.*sent again/], ['Start from the first event', 0, /from 42 to 0, for all organizations.*sent again/]] as const)('%s asks first, with the old value, the new value and the effect', async (button, target, effect) => {
    auth.role = 'SUPER_ADMIN';
    api.updateCheckpoint.mockResolvedValue({});
    await renderRoute();
    await userEvent.click(await screen.findByText('Advanced, all organizations'));
    const position = await screen.findByLabelText(/^New position/);
    if (target) { await userEvent.clear(position); await userEvent.type(position, String(target)); await userEvent.tab(); }
    await userEvent.click(screen.getByRole('button', { name: button }));
    expect(await screen.findByText(effect)).toBeInTheDocument();
    expect(api.updateCheckpoint).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => expect(api.updateCheckpoint).toHaveBeenCalledWith(target));
  });

  it('shows a failed reading position as an error, not as "nothing to manage"', async () => {
    auth.role = 'SUPER_ADMIN';
    api.getCheckpoint.mockRejectedValue(new Error('down'));
    await renderRoute();
    await userEvent.click(await screen.findByText('Advanced, all organizations'));
    expect(await screen.findByText('Could not load the reading position')).toBeInTheDocument();
    expect(screen.queryByText(/no position to change/)).not.toBeInTheDocument();
  });

  it('keeps the reading position and impersonation from admins who are not super admins', async () => {
    await renderRoute();
    await userEvent.click(await screen.findByText('Advanced, all organizations'));
    expect(await screen.findByLabelText(/^System settings/)).toBeInTheDocument();
    expect(screen.queryByText('Reading position in the event source')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Work as its admin' })).not.toBeInTheDocument();
    expect(api.getCheckpoint).not.toHaveBeenCalled();
  });

  it('puts the switch back when saving fails', async () => {
    api.updateUIConfigOverride.mockRejectedValue(new Error('No connection'));
    await renderRoute();
    const toggle = await screen.findByRole('switch', { name: /Email a report/ });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    expect(await screen.findByText('Alert settings were not saved. No connection')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('switch', { name: /Email a report/ })).toBeChecked());
  });

  it('resets to the platform default and shows it', async () => {
    api.getUIConfigOverride.mockResolvedValue({ notifications: { failureEmailReports: { enabled: true } } });
    api.clearUIConfigOverride.mockResolvedValue(undefined);
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Reset to defaults' }));
    expect(await screen.findByText(/Failure emails will be off/)).toBeInTheDocument();
    api.getUIConfigOverride.mockResolvedValue({});
    api.getUIConfig.mockResolvedValue({ notifications: { failureEmailReports: { enabled: false } }, worker: {} });
    await userEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(screen.getByRole('switch', { name: /Email a report/ })).not.toBeChecked());
    expect(api.clearUIConfigOverride).toHaveBeenCalledTimes(1);
  });

  it('saves the wait and says so', async () => {
    api.updateUIConfigOverride.mockResolvedValue({});
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Save the wait between destinations' }));
    await waitFor(() => expect(api.updateUIConfigOverride).toHaveBeenCalledWith({ worker: { multiActionDelayMs: 100 } }));
    expect(await screen.findByText('Wait between destinations saved')).toBeInTheDocument();
  });

  it('system settings: refuses bad JSON and removed keys, never shows the public address, and reviews a change first', async () => {
    api.updateAdminSystemConfig.mockResolvedValue({});
    await renderRoute();
    await userEvent.click(await screen.findByText('Advanced, all organizations'));
    const edit = await screen.findByRole('button', { name: 'Edit system settings' });
    await waitFor(() => expect(edit).toBeEnabled());
    await userEvent.click(edit);
    const box = screen.getByLabelText(/^System settings/) as HTMLTextAreaElement;
    expect(box.value).not.toContain('frontendUrl');
    const save = async (text: string) => {
      await userEvent.clear(box);
      await userEvent.click(box);
      await userEvent.paste(text);
      await userEvent.click(screen.getByRole('button', { name: 'Save system settings' }));
    };
    await save('not json');
    expect(await screen.findByText(/This is not valid JSON/)).toBeInTheDocument();
    await save('{"c": 1}');
    expect(await screen.findByText(/Settings cannot be removed here.*: b/)).toBeInTheDocument();
    await save('{"b": 3}');
    expect(await screen.findByText('Change system settings for all organizations?')).toBeInTheDocument();
    expect(api.updateAdminSystemConfig).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(api.updateAdminSystemConfig).toHaveBeenCalledWith({ b: 3 }));
  });

  it('shows other roles only what they may use', async () => {
    auth.role = 'ORG_ADMIN';
    await renderRoute();
    await screen.findByText('Example Clinic');
    expect(screen.queryByText('Advanced, all organizations')).not.toBeInTheDocument();
    expect(screen.queryByText('Failure emails')).not.toBeInTheDocument();
    expect(api.getUIConfig).not.toHaveBeenCalled();
  });

  it('finds removed settings one level down, and explains skipping events', async () => {
    const { removedKeys, describePositionChange } = await renderRoute();
    expect(removedKeys({ a: 1, worker: { x: 1, y: 2 } }, { worker: { x: 1 } })).toEqual(['a', 'worker.y']);
    expect(describePositionChange(5, 9)).toMatch(/Events 6 to 9 .* skipped/);
  });

  it('computes what changed between two configs', async () => {
    const { buildConfigDiff } = await renderRoute();
    expect(buildConfigDiff({ a: 1, b: 2 }, { a: 1, b: 3, c: 4 })).toEqual([{ key: 'b', before: 2, after: 3 }, { key: 'c', before: undefined, after: 4 }]);
  });
});
