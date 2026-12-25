import React from 'react';
import { App } from '@/components/common/controls';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({ getHealthCheckRuns: vi.fn(), runHealthCheck: vi.fn() }));
const auth = vi.hoisted(() => ({ role: 'ORG_USER' }));

vi.mock('../services/api', () => api);
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: auth.role } }) }));

const passed = {
  _id: 'r1', startedAt: '2026-12-17T10:00:00.000Z', status: 'passed', by: 'admin@example.com', paused: false,
  checks: [{ name: 'workers', ok: true, detail: '5 workers running' }, { name: 'delivery', ok: true, detail: 'Synthetic delivery delivered' }],
};
const failed = {
  _id: 'r2', startedAt: '2026-12-17T11:00:00.000Z', status: 'failed', by: 'admin@example.com', paused: false,
  checks: [{ name: 'workers', ok: true, detail: 'ok' }, { name: 'credentials', ok: false, detail: '2 stored credentials cannot be decrypted' }],
};

async function renderRoute() {
  const { HealthCheckRoute } = await import('../features/settings/HealthCheckRoute');
  render(
    <ThemeProvider>
      <App>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter>
            <HealthCheckRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </App>
    </ThemeProvider>
  );
}

describe('Health check screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.role = 'SUPER_ADMIN';
    api.getHealthCheckRuns.mockResolvedValue({ running: false, runs: [passed] });
  });

  it('is restricted to platform administrators and asks for nothing', async () => {
    auth.role = 'ADMIN';
    await renderRoute();
    expect(await screen.findByText('Access restricted')).toBeInTheDocument();
    expect(api.getHealthCheckRuns).not.toHaveBeenCalled();
  });

  it('shows the latest result in plain words, and says nothing is sent to a partner', async () => {
    await renderRoute();
    expect(await screen.findByText('All checks passed')).toBeInTheDocument();
    expect(screen.getByText('Background workers are running')).toBeInTheDocument();
    expect(screen.getByText('A test delivery goes through')).toBeInTheDocument();
    expect(screen.getByText('5 workers running')).toBeInTheDocument();
    expect(screen.getByText(/never to a partner/)).toBeInTheDocument();
  });

  it('runs the check and shows which line failed and why', async () => {
    api.runHealthCheck.mockResolvedValue({ run: failed });
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Run the check' }));
    expect(await screen.findByText('1 check failed')).toBeInTheDocument();
    expect(screen.getByText('Stored credentials can be read')).toBeInTheDocument();
    expect(screen.getByText('2 stored credentials cannot be decrypted')).toBeInTheDocument();
    expect(api.runHealthCheck).toHaveBeenCalledTimes(1);
  });

  it('says when a run is still going and does not poll', async () => {
    api.runHealthCheck.mockResolvedValue({ running: true, id: 'x' });
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Run the check' }));
    expect(await screen.findByText('The check is still running')).toBeInTheDocument();
    expect(api.getHealthCheckRuns).toHaveBeenCalledTimes(2); // load + the refresh after the click, nothing on a timer
  });

  it('notes that sending is paused when the checks that need sending were skipped', async () => {
    api.getHealthCheckRuns.mockResolvedValue({ running: false, runs: [{ ...passed, paused: true }] });
    await renderRoute();
    expect(await screen.findByText(/Sending is paused, so the checks that need sending were skipped/)).toBeInTheDocument();
  });

  it('blocks a second run while one is going', async () => {
    api.getHealthCheckRuns.mockResolvedValue({ running: true, runs: [] });
    await renderRoute();
    expect(await screen.findByRole('button', { name: 'Run the check' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('lists earlier checks with who ran them', async () => {
    api.getHealthCheckRuns.mockResolvedValue({ running: false, runs: [failed, passed] });
    await renderRoute();
    expect(await screen.findAllByText('admin@example.com')).toHaveLength(2);
    await waitFor(() => expect(screen.getAllByText('Passed').length).toBeGreaterThan(0));
  });
});
