import { cleanup, render, screen } from '@testing-library/react';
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
}));

describe('InstanceSettingsRoute', () => {
  beforeEach(() => {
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
});
