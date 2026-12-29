import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '@/components/common/controls';
import { ThemeProvider } from '../app/theme-provider';

const user = { role: 'ORG_ADMIN' };
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user }) }));

// Regression test: the Scheduled Jobs list's "Data Source" and "Target" columns rendered
// `dataSource.type` and `<Tooltip title={url}>` directly with no null-check. A SCRIPT_JOB
// record (e.g. "Nova Daily Sync Report") has neither `dataSource` nor `targetUrl` — this
// crashed the whole list the moment one existed. Fixed to render neutral script metadata and an
// em-dash for SCRIPT_JOB / missing-value rows instead.

vi.mock('../components/common/PageHeader', () => ({
  PageHeader: ({ title }: { title: string }) => <div>{title}</div>,
}));

const mockApi = {
  getAllScheduledJobs: vi.fn(),
  deleteScheduledJob: vi.fn(),
  executeScheduledJob: vi.fn(),
};

vi.mock('../services/api', () => mockApi);

describe('Scheduled Jobs list — SCRIPT_JOB rows with no dataSource/targetUrl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    user.role = 'ORG_ADMIN';
    mockApi.getAllScheduledJobs.mockResolvedValue([
      {
        _id: 'sched-1',
        name: 'Nova Daily Sync Report',
        type: 'SCRIPT_JOB',
        direction: 'SCRIPT_JOB',
        // Deliberately no dataSource or targetUrl — this is exactly what crashed the old
        // `dataSource.type` / `<Tooltip title={url}>` column renders.
        isActive: true,
        schedule: { type: 'CRON', expression: '0 6 * * *', timezone: 'Asia/Kolkata' },
      },
    ]);
  });

  const renderRoute = async () => {
    const { ScheduledJobsRoute } = await import('../features/scheduled-jobs/routes/ScheduledJobsRoute');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    return render(
      <ThemeProvider>
        <QueryClientProvider client={qc}>
          <App>
            <MemoryRouter initialEntries={['/scheduled-jobs?orgId=33']}>
              <ScheduledJobsRoute />
            </MemoryRouter>
          </App>
        </QueryClientProvider>
      </ThemeProvider>
    );
  };

  it('does not crash and shows neutral script metadata instead of a colored type tag', async () => {
    const { container } = await renderRoute();

    expect(await screen.findByText('Nova Daily Sync Report')).toBeInTheDocument();
    expect(screen.getByText('Script job')).toBeInTheDocument();
    expect(screen.getByText('Every day at 6:00 AM, Asia/Kolkata')).toBeInTheDocument();
  });

  it('shows an em-dash for an unknown last change', async () => {
    await renderRoute();

    await screen.findByText('Nova Daily Sync Report');
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('keeps a viewer on the read-only path', async () => {
    user.role = 'VIEWER';
    await renderRoute();
    expect(await screen.findByRole('link', { name: /Daily Sync/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /More/ })).toBeNull();
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.queryByText(/Missed runs/)).toBeNull();
  });

  it('list actions are in a More menu', async () => {
    await renderRoute();
    const more = await screen.findByRole('button', { name: /More/ });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(/1 scheduled job$/)).toBeVisible();
    fireEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    for (const action of ['Edit', 'Run now', 'Preview', 'Delete']) {
      expect(await screen.findByRole('menuitem', { name: action })).toBeVisible();
    }
  });

  it('hides Delete from someone who may not delete', async () => {
    user.role = 'INTEGRATION_EDITOR';
    await renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: /More/ }));
    expect(await screen.findByRole('menuitem', { name: 'Run now' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
  });

  it('shows the reason the server gave when an action fails', async () => {
    mockApi.executeScheduledJob.mockRejectedValue(new Error('This job is already running'));
    await renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: /More/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    expect((await screen.findAllByText(/The preview was not started: This job is already running/)).length).toBeGreaterThan(0);
  });

  it('shows a load failure as a failure, not as an empty list', async () => {
    mockApi.getAllScheduledJobs.mockRejectedValue(new Error('Database is busy'));
    await renderRoute();
    expect(await screen.findByText('Scheduled jobs could not be loaded')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.queryByText('No scheduled jobs yet')).toBeNull();
  });
});
