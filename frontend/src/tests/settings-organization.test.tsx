import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({
  clearUIConfigOverride: vi.fn(), getAdminSystemConfig: vi.fn(), getAdminUiConfig: vi.fn(), getCheckpoint: vi.fn(), getUIConfig: vi.fn(),
  getUIConfigOverride: vi.fn(), listAdminOrgSummaries: vi.fn(), updateAdminSystemConfig: vi.fn(), updateAdminUiConfig: vi.fn(), updateCheckpoint: vi.fn(),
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
  const { SettingsRoute, buildConfigDiff } = await import('../features/settings/SettingsRoute');
  render(<ThemeProvider><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><SettingsRoute /></MemoryRouter></QueryClientProvider></ThemeProvider>);
  return { buildConfigDiff };
}

describe('Organization settings (Astryx)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
    auth.role = 'ADMIN';
    api.getUIConfig.mockResolvedValue({ notifications: { failureEmailReports: { enabled: true, intervalMinutes: 15, lookbackMinutes: 60, minFailures: 1, maxItems: 25, email: '' } }, worker: { multiActionDelayMs: 100 } });
    api.getUIConfigOverride.mockResolvedValue({});
    api.getCheckpoint.mockResolvedValue({ lastProcessedId: 42 });
    api.listAdminOrgSummaries.mockResolvedValue([]);
    api.getAdminUiConfig.mockResolvedValue({ a: 1 });
    api.getAdminSystemConfig.mockResolvedValue({ b: 2 });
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
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('Could not load alert settings')).not.toBeInTheDocument());
  });

  it('asks before resetting the processing cursor, and warns it may resend events', async () => {
    await renderRoute();
    expect(await screen.findByText('Resetting this cursor may resend events')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reset to 0' }));
    expect(await screen.findByText(/may cause duplicate deliveries/)).toBeInTheDocument();
    expect(api.updateCheckpoint).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(api.updateCheckpoint).toHaveBeenCalledWith(0));
  });

  it('saves the default wait and says so', async () => {
    api.updateUIConfigOverride.mockResolvedValue({});
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Save wait' }));
    await waitFor(() => expect(api.updateUIConfigOverride).toHaveBeenCalledWith({ worker: { multiActionDelayMs: 100 } }));
    expect(await screen.findByText('Action delay saved')).toBeInTheDocument();
  });

  it('platform settings: invalid JSON is refused and a valid change is reviewed before it is applied', async () => {
    api.updateAdminUiConfig.mockResolvedValue({});
    await renderRoute();
    await userEvent.click((await screen.findAllByRole('button', { name: 'Unlock editing' }))[0]);
    const box = screen.getByLabelText(/Global UI configuration JSON/);
    await userEvent.clear(box);
    await userEvent.type(box, 'not json');
    await userEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
    expect(await screen.findByText('Invalid JSON. Fix the formatting before saving.')).toBeInTheDocument();
    expect(api.updateAdminUiConfig).not.toHaveBeenCalled();
    await userEvent.clear(box);
    await userEvent.paste('{"a": 2}');
    await userEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
    expect(await screen.findByText('Apply global UI config?')).toBeInTheDocument();
    expect(api.updateAdminUiConfig).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(api.updateAdminUiConfig).toHaveBeenCalledWith({ a: 2 }));
  });

  it('hides platform-only links and settings from other roles', async () => {
    auth.role = 'ORG_ADMIN';
    await renderRoute();
    await screen.findByText('Example Clinic');
    expect(screen.queryByText('Platform admin settings')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Backups' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sender profiles' })).toBeInTheDocument();
  });

  it('computes what changed between two configs', async () => {
    const { buildConfigDiff } = await renderRoute();
    expect(buildConfigDiff({ a: 1, b: 2 }, { a: 1, b: 3, c: 4 })).toEqual([{ key: 'b', before: 2, after: 3 }, { key: 'c', before: undefined, after: 4 }]);
  });
});
