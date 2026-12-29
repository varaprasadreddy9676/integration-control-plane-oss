import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App, message } from '@/components/common/controls';

vi.mock('../app/theme-provider', () => ({ useThemeMode: () => ({ mode: 'light' }) }));

// Regression tests for two bugs found on the Scheduled Job edit screen:
//
// 1. Same tab-gating deadlock as the inbound integration screen: editing an existing,
//    fully-configured script job left Script/Review & Submit disabled until the user
//    manually visited Schedule (and then Script) first, because scheduleComplete/
//    transformComplete depend on Form.useWatch('cronExpression'/'transformScript'), which
//    can't see loaded data until those tabs' Form.Items mount. Fixed with `forceRender` on
//    the Schedule and Script ('transformation') tab items.
//
// 2. The Script/SQL/Mongo Monaco editors mounted at ~5x5px while their tab pane was hidden
//    and never re-measured, so an existing job's real (1,476-char, in this fixture's case
//    shorter) script rendered as nearly blank even though the underlying value was intact.
//    Fixed with `automaticLayout: true` on all 5 Editor instances in this file.

const monacoOptionsSeen: any[] = [];

vi.mock('@monaco-editor/react', () => ({
  default: (props: any) => {
    monacoOptionsSeen.push(props.options);
    return <div data-testid="monaco-editor" />;
  },
}));

vi.mock('../components/common/PageHeader', () => ({
  PageHeader: ({ title, titleSuffix, actions }: any) => <div>{title}{titleSuffix}{actions}</div>,
}));

vi.mock('../shared/integration-forms', () => ({
  AuthenticationFields: () => <div data-testid="auth-fields" />,
}));

vi.mock('../app/auth-context', () => ({
  useAuth: () => ({ user: { role: 'SUPER_ADMIN' } }),
}));

vi.mock('../design-system/utils', () => ({
  editorFontSize: () => 13,
  spacingToNumber: (value: string | number) => {
    if (typeof value === 'number') return value;
    const parsed = parseInt(String(value), 10);
    return Number.isNaN(parsed) ? 0 : parsed;
  },
  withAlpha: (hex: string, alpha: number) => `rgba(${hex}, ${alpha})`,
  useDesignTokens: () => ({
    spacing: { 1: '4px', 2: '8px', 3: '12px', 4: '16px', 5: '20px', 6: '24px', 8: '32px' },
    // ModernTable (used by the Execution History tab) reads antd's token.
    token: { borderRadiusSM: 4, borderRadiusLG: 8 },
  }),
  cssVar: {
    legacy: {
      primary: { 600: '#1677ff' },
      success: { 600: '#52c41a' },
      warning: { 50: '#fffbe6', 200: '#ffe58f', 600: '#faad14' },
      error: { 600: '#ff4d4f' },
      neutral: { 50: '#fafafa', 200: '#eee', 600: '#595959', 900: '#111111' },
      info: { 50: '#f0f5ff', 200: '#adc6ff', 600: '#1677ff', 700: '#0958d9' },
    },
    bg: { base: '#fff', surface: '#fff' },
    border: { default: '#eee' },
    text: { secondary: '#666' },
  },
}));

const mockApi = {
  getScheduledJobById: vi.fn(),
  createScheduledJob: vi.fn(),
  updateScheduledJob: vi.fn(),
  executeScheduledJob: vi.fn(),
  installScheduledJobDependencies: vi.fn(),
  revealScheduledJobEnvVar: vi.fn(),
  getScheduledJobLogs: vi.fn(),
  getUIConfig: vi.fn(),
  testDataSource: vi.fn(),
  validateScheduledJob: vi.fn(),
  getIntegrationDraft: vi.fn(),
  saveIntegrationDraft: vi.fn(),
  discardIntegrationDraft: vi.fn(),
  simulateIntegrationDraft: vi.fn(),
  getIntegrationDraftReview: vi.fn(),
  publishIntegrationDraft: vi.fn(),
  rebaseIntegrationDraft: vi.fn(),
};

vi.mock('../services/api', () => mockApi);

// A toast left open closes on its own timer after this file's environment is gone and crashes the run.
afterEach(async () => {
  message.destroy();
  await new Promise((resolve) => setTimeout(resolve, 0));
});

describe('Scheduled Job edit — tab gating and Monaco layout on an already-complete script job', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    monacoOptionsSeen.length = 0;
    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.getIntegrationDraft.mockResolvedValue({ integrationId: '6a4611f9a3e87fcccd2548c7', liveRevision: 1, liveUpdatedAt: null, draft: null });
    mockApi.saveIntegrationDraft.mockResolvedValue({ conflict: false, draft: { id: 'd1', version: 1, baseRevision: 1, staleBase: false, patch: {}, clearedPaths: [], clearedSecrets: [], replacedSecrets: [], changedFields: [], changeKind: 'none', requiresSimulation: false, checkStatus: 'not_required', lastCheck: null } });
    mockApi.getScheduledJobById.mockResolvedValue({
      _id: '6a4611f9a3e87fcccd2548c7',
      name: 'Nova Daily Sync Report',
      type: 'DAILY_EXPORT',
      direction: 'SCRIPT_JOB',
      isActive: true,
      runtime: 'VM_SANDBOX',
      script: 'const yesterday = date.yesterday();\nconst results = await mysql.queryMany([]);\nreturn results;',
      schedule: { type: 'CRON', expression: '0 6 * * *', timezone: 'Asia/Kolkata' },
      environmentVariables: [],
      dependencies: [],
    });
  });

  it('does not leave the Script tab disabled on initial render', async () => {
    const { ScheduledJobDetailRoute } = await import('../features/scheduled-jobs/routes/ScheduledJobDetailRoute');

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { container } = render(
      <QueryClientProvider client={qc}>
        <App>
          <MemoryRouter initialEntries={['/scheduled-jobs/6a4611f9a3e87fcccd2548c7?orgId=33']}>
            <Routes>
              <Route path="/scheduled-jobs/:id" element={<ScheduledJobDetailRoute />} />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await waitFor(() => {
      expect(screen.getByDisplayValue('Nova Daily Sync Report')).toBeInTheDocument();
    });

    expect(container.querySelectorAll('[role="tab"][aria-disabled="true"]')).toHaveLength(0);
    expect(screen.queryByRole('tab', { name: 'Data source' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Destination' })).not.toBeInTheDocument();
  });

  it('passes automaticLayout: true to every Monaco editor instance', async () => {
    const { ScheduledJobDetailRoute } = await import('../features/scheduled-jobs/routes/ScheduledJobDetailRoute');

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <App>
          <MemoryRouter initialEntries={['/scheduled-jobs/6a4611f9a3e87fcccd2548c7?orgId=33']}>
            <Routes>
              <Route path="/scheduled-jobs/:id" element={<ScheduledJobDetailRoute />} />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await waitFor(() => {
      expect(screen.getByDisplayValue('Nova Daily Sync Report')).toBeInTheDocument();
    });

    // With the tab-gating fix, Schedule + Script panes forceRender immediately, so their
    // Monaco instances (the Script editor at minimum) should already be mounted here.
    await waitFor(() => expect(monacoOptionsSeen.length).toBeGreaterThan(0));
    for (const options of monacoOptionsSeen) {
      expect(options).toMatchObject({ automaticLayout: true });
    }
  });

  const openJob = async () => {
    const { ScheduledJobDetailRoute } = await import('../features/scheduled-jobs/routes/ScheduledJobDetailRoute');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <App>
          <MemoryRouter initialEntries={['/scheduled-jobs/job']}>
            <Routes><Route path="/scheduled-jobs/:id" element={<ScheduledJobDetailRoute />} /></Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );
    return screen.findByRole('button', { name: 'Edit' });
  };

  it('creates a script job from the full form with a single Create action', async () => {
    const { ScheduledJobDetailRoute } = await import('../features/scheduled-jobs/routes/ScheduledJobDetailRoute');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mockApi.createScheduledJob.mockResolvedValue({ _id: 'created' });
    render(
      <QueryClientProvider client={client}>
        <App>
          <MemoryRouter initialEntries={['/scheduled-jobs/new?fullForm=1']}>
            <Routes>
              <Route path="/scheduled-jobs/:id" element={<ScheduledJobDetailRoute />} />
              <Route path="/scheduled-jobs" element={<div>Job list</div>} />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );
    fireEvent.change(screen.getByLabelText(/Job name/), { target: { value: 'Daily report' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Script job' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await screen.findByText('Job list');
    expect(mockApi.createScheduledJob).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Daily report', direction: 'SCRIPT_JOB', isActive: true,
      schedule: expect.objectContaining({ type: 'CRON', expression: '0 9 * * *' }),
    }), null);
  });

  it('opens in read view', async () => {
    const job = await mockApi.getScheduledJobById();
    mockApi.getScheduledJobById.mockResolvedValue({ ...job, environmentVariables: [{ key: 'TOKEN', value: 'never-render' }] });
    await openJob();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Recent runs')).toBeVisible();
    expect(screen.queryByRole('radio', { name: 'Active' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Schedule' }));
    expect(screen.getByText('Every day at 6:00 AM, Asia/Kolkata')).toBeVisible();
    expect(screen.getByText('0 6 * * *')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'Script' }));
    expect(screen.getByText(/date.yesterday/)).toBeVisible();
    expect(document.body.textContent).not.toContain('never-render');
  });

  it('turning off asks first and turning on does not', async () => {
    const job = { ...await mockApi.getScheduledJobById(), _id: 'job' };
    mockApi.getScheduledJobById.mockResolvedValue(job);
    mockApi.updateScheduledJob.mockImplementation(async (_, patch) => {
      const updated = { ...job, ...patch };
      mockApi.getScheduledJobById.mockResolvedValue(updated);
      return updated;
    });
    await openJob();
    fireEvent.click(screen.getByRole('switch'));
    expect(await screen.findByText(/Missed runs are not made up later/)).toBeVisible();
    expect(mockApi.updateScheduledJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    const toggle = await screen.findByRole('switch', { name: /Turn on/ });
    expect(mockApi.updateScheduledJob).toHaveBeenCalledWith(job._id, { isActive: false }, null);
    fireEvent.click(toggle);
    await waitFor(() => expect(mockApi.updateScheduledJob).toHaveBeenCalledWith(job._id, { isActive: true }, null));
  });

  it('save payload is unchanged', async () => {
    mockApi.publishIntegrationDraft.mockResolvedValue({ conflict: false, revision: 2 });
    fireEvent.click(await openJob());
    expect(screen.queryByRole('tab', { name: /Review/ })).toBeNull();
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    const input = await screen.findByDisplayValue(/Daily Sync Report/);
    fireEvent.change(input, { target: { value: 'Daily report' } });
    fireEvent.click(save);
    expect(await screen.findByText(/from the next run/)).toBeVisible();
    expect(mockApi.saveIntegrationDraft).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Edit' });
    expect(mockApi.saveIntegrationDraft).toHaveBeenCalledWith('job', {
      changes: { name: 'Daily report' }, clearedSecrets: [], envVarChanges: [],
      expectedDraftVersion: undefined, expectedBaseRevision: 1,
    }, 'scheduled');
    expect(mockApi.publishIntegrationDraft).toHaveBeenCalledWith('job', { expectedRevision: 1, expectedDraftVersion: 1 }, 'scheduled');
  });

  it('cancels once, restores saved values and disables save after a revert', async () => {
    fireEvent.click(await openJob());
    const input = await screen.findByDisplayValue(/Daily Sync Report/) as HTMLInputElement;
    const original = input.value;
    fireEvent.change(input, { target: { value: 'Changed' } });
    fireEvent.change(input, { target: { value: original } });
    expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(input, { target: { value: 'Changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(await screen.findByDisplayValue(original)).toBeVisible();
    expect(mockApi.saveIntegrationDraft).not.toHaveBeenCalled();
  });

  it('sends only a dry run for preview', async () => {
    mockApi.executeScheduledJob.mockResolvedValue({ dryRun: true });
    await openJob();
    fireEvent.click(screen.getByRole('button', { name: 'Preview run' }));
    await waitFor(() => expect(mockApi.executeScheduledJob).toHaveBeenCalledWith(
      expect.any(String), null, expect.objectContaining({ dryRun: true })
    ));
  });

  it('simulates a changed schedule before publishing and keeps the original zone', async () => {
    mockApi.simulateIntegrationDraft.mockResolvedValue({ passed: true });
    mockApi.publishIntegrationDraft.mockResolvedValue({ conflict: false, revision: 2 });
    fireEvent.click(await openJob());
    fireEvent.click(screen.getByRole('tab', { name: 'Schedule' }));
    fireEvent.change(await screen.findByDisplayValue('0 6 * * *'), { target: { value: '0 7 * * *' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Edit' });
    expect(mockApi.saveIntegrationDraft).toHaveBeenCalledWith('job', {
      changes: { schedule: { expression: '0 7 * * *' } }, clearedSecrets: [], envVarChanges: [],
      expectedDraftVersion: undefined, expectedBaseRevision: 1,
    }, 'scheduled');
    expect(mockApi.simulateIntegrationDraft).toHaveBeenCalledBefore(mockApi.publishIntegrationDraft);
  });

  it('starts with a clean form for a job with generated SQL connection details', async () => {
    const job = await mockApi.getScheduledJobById();
    mockApi.getScheduledJobById.mockResolvedValue({
      ...job, direction: 'SCHEDULED', dataSource: { type: 'SQL', database: 'reports', host: 'source', query: 'SELECT 1' },
      transformation: { script: 'return payload' }, destinationType: 'INTERNAL_EVENT',
    });
    await openJob();
    fireEvent.click(screen.getByRole('tab', { name: 'Data source' }));
    expect(screen.getByText('SELECT 1')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('shows a saved interval in minutes and saves typed minutes as milliseconds', async () => {
    const job = await mockApi.getScheduledJobById();
    mockApi.getScheduledJobById.mockResolvedValue({ ...job, schedule: { type: 'INTERVAL', intervalMs: 90000 } });
    mockApi.simulateIntegrationDraft.mockResolvedValue({ passed: true });
    mockApi.publishIntegrationDraft.mockResolvedValue({ conflict: false, revision: 2 });
    fireEvent.click(await openJob());
    fireEvent.click(screen.getByRole('tab', { name: 'Schedule' }));
    const minutes = await screen.findByLabelText('Run every (minutes)');
    expect(minutes).toHaveValue('1.5');
    // Looking at it does not change it.
    fireEvent.focus(minutes);
    fireEvent.blur(minutes);
    expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(minutes, { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/You changed interval\./)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockApi.saveIntegrationDraft).toHaveBeenCalledWith(
      'job', expect.objectContaining({ changes: { schedule: { intervalMs: 900000 } } }), 'scheduled'
    ));
  });

  it('shows a load failure as a failure, with a way to try again', async () => {
    const job = await mockApi.getScheduledJobById();
    mockApi.getScheduledJobById.mockReset().mockRejectedValueOnce(new Error('Database is busy')).mockResolvedValue(job);
    const { ScheduledJobDetailRoute } = await import('../features/scheduled-jobs/routes/ScheduledJobDetailRoute');
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <App>
          <MemoryRouter initialEntries={['/scheduled-jobs/job']}>
            <Routes><Route path="/scheduled-jobs/:id" element={<ScheduledJobDetailRoute />} /></Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );
    expect(await screen.findByText('This scheduled job could not be loaded')).toBeVisible();
    expect(screen.getByText('Database is busy')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeVisible();
  });

  it('run now asks before running', async () => {
    mockApi.executeScheduledJob.mockResolvedValue({});
    await openJob();
    fireEvent.click(screen.getByRole('button', { name: /More/ }));
    fireEvent.click(await screen.findByText('Run now'));
    expect(await screen.findByText(/really runs/)).toBeVisible();
    expect(mockApi.executeScheduledJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(mockApi.executeScheduledJob).toHaveBeenCalledTimes(1));
  });
});

// Regression: saved Script Job environment variables (e.g. EMAIL_TO) always showed
// only a "Saved, leave blank to keep" placeholder, with no way to see the current
// value before editing it — so appending a second recipient risked silently
// clobbering the existing one. Fixed with a "reveal" action that fetches the real
// value on demand and a native show/hide toggle on the now-populated field.
describe('Scheduled Job edit — environment variable reveal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.getIntegrationDraft.mockResolvedValue({ integrationId: '6a4611f9a3e87fcccd2548c7', liveRevision: 1, liveUpdatedAt: null, draft: null });
    mockApi.saveIntegrationDraft.mockResolvedValue({ conflict: false, draft: { id: 'd1', version: 1, baseRevision: 1, staleBase: false, patch: {}, clearedPaths: [], clearedSecrets: [], replacedSecrets: [], changedFields: [], changeKind: 'none', requiresSimulation: false, checkStatus: 'not_required', lastCheck: null } });
    mockApi.getScheduledJobById.mockResolvedValue({
      _id: '6a4679fdc45b4f1c52bc08fa',
      name: 'Nova Daily Sync Report',
      type: 'DAILY_EXPORT',
      direction: 'SCRIPT_JOB',
      isActive: true,
      runtime: 'NODE_PROCESS',
      script: 'console.log("hi")',
      schedule: { type: 'CRON', expression: '0 6 * * *', timezone: 'Asia/Kolkata' },
      environmentVariables: [
        { key: 'EMAIL_TO', hasValue: true },
        { key: 'EMAIL_API_URL', hasValue: true },
      ],
      dependencies: [],
    });
  });

  const renderRoute = async () => {
    const { ScheduledJobDetailRoute } = await import('../features/scheduled-jobs/routes/ScheduledJobDetailRoute');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    return render(
      <QueryClientProvider client={qc}>
        <App>
          <MemoryRouter initialEntries={['/scheduled-jobs/6a4679fdc45b4f1c52bc08fa?orgId=33']}>
            <Routes>
              <Route path="/scheduled-jobs/:id" element={<ScheduledJobDetailRoute />} />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );
  };

  // The reveal action reuses the password field's own eye icon (no separate
  // button next to it — an earlier version had two differently-styled icons
  // side by side, which looked inconsistent) — so tests click that icon
  // directly rather than a named button.
  const getEyeIcons = (container: HTMLElement) => Array.from(container.querySelectorAll('.ui-input-password__toggle'));

  it('fetches and displays the real value when the eye icon is clicked', async () => {
    mockApi.revealScheduledJobEnvVar.mockResolvedValue({ key: 'EMAIL_TO', value: 'ops@example.com' });
    const { container } = await renderRoute();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(screen.getByDisplayValue('Nova Daily Sync Report')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: /Script/ }));

    const eyeIcons = getEyeIcons(container);
    expect(eyeIcons).toHaveLength(2);

    fireEvent.click(eyeIcons[0]);

    expect(await screen.findByDisplayValue('ops@example.com')).toBeInTheDocument();
    expect(mockApi.revealScheduledJobEnvVar).toHaveBeenCalledWith('6a4679fdc45b4f1c52bc08fa', 'EMAIL_TO', '33');
  });

  it('shows an error message and leaves the field untouched if the reveal request fails', async () => {
    mockApi.revealScheduledJobEnvVar.mockRejectedValue(new Error('Environment variable not found'));
    const { container } = await renderRoute();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(screen.getByDisplayValue('Nova Daily Sync Report')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: /Script/ }));

    fireEvent.click(getEyeIcons(container)[0]);

    expect(await screen.findByText('Environment variable not found')).toBeInTheDocument();
    // Still masked/placeholder — nothing was populated on failure.
    expect(screen.queryByDisplayValue(/@/)).not.toBeInTheDocument();
  });
});

// The Execution History tab used to render `job.lastExecution` — a field the
// backend never writes. It therefore reported "No executions yet" for every job,
// including ones that had run hundreds of times, while GET /scheduled-jobs/:id/logs
// held the real history the whole time.
describe('Scheduled Job — Execution History tab', () => {
  const JOB_ID = '6a4ba7cfb651832c3127d38b';

  const renderRoute = async () => {
    const { ScheduledJobDetailRoute } = await import('../features/scheduled-jobs/routes/ScheduledJobDetailRoute');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <App>
          <MemoryRouter initialEntries={[`/scheduled-jobs/${JOB_ID}?orgId=33`]}>
            <Routes>
              <Route path="/scheduled-jobs/:id" element={<ScheduledJobDetailRoute />} />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );
  };

  const openHistoryTab = async () => {
    const tab = await screen.findByRole('tab', { name: /Execution History/i });
    fireEvent.click(tab);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.getIntegrationDraft.mockResolvedValue({ integrationId: '6a4611f9a3e87fcccd2548c7', liveRevision: 1, liveUpdatedAt: null, draft: null });
    mockApi.saveIntegrationDraft.mockResolvedValue({ conflict: false, draft: { id: 'd1', version: 1, baseRevision: 1, staleBase: false, patch: {}, clearedPaths: [], clearedSecrets: [], replacedSecrets: [], changedFields: [], changeKind: 'none', requiresSimulation: false, checkStatus: 'not_required', lastCheck: null } });
    mockApi.getScheduledJobLogs.mockReset();
    mockApi.getScheduledJobById.mockReset().mockResolvedValue({
      _id: JOB_ID,
      name: 'Daily HTTP Intelligence Report',
      direction: 'SCRIPT_JOB',
      isActive: true,
      runtime: 'NODE_PROCESS',
      script: 'console.log("x");',
      schedule: { type: 'CRON', expression: '0 6 * * *', timezone: 'Asia/Kolkata' },
      environmentVariables: [],
      dependencies: [],
      // Deliberately absent: lastExecution. The tab must not depend on it.
    });
  });

  it('renders real executions from the logs endpoint, not job.lastExecution', async () => {
    mockApi.getScheduledJobLogs.mockResolvedValue([
      { _id: 'l1', status: 'FAILED', startedAt: '2026-08-01T05:35:08.309Z', durationMs: 91804, trigger: 'MANUAL' },
      { _id: 'l2', status: 'SUCCESS', startedAt: '2026-08-01T00:30:00.307Z', durationMs: 48408, trigger: 'SCHEDULE' },
    ]);

    await renderRoute();
    await openHistoryTab();

    expect(await within(screen.getByRole('tabpanel')).findByText('Failed')).toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).getByText('Delivered')).toBeInTheDocument();
    // Durations are humanised, not raw milliseconds.
    expect(screen.getByText('91.8s')).toBeInTheDocument();
    expect(screen.getByText('48.4s')).toBeInTheDocument();
    expect(screen.getByText('MANUAL')).toBeInTheDocument();
    expect(screen.getByText('MANUAL').closest('.status-badge')).toBeNull();
    expect(screen.queryByText('No executions yet')).not.toBeInTheDocument();
  });

  it('uses a stable row key when an execution only has an id field', async () => {
    mockApi.getScheduledJobLogs.mockResolvedValue([
      { id: 'run-with-id-only', status: 'SUCCESS', startedAt: '2026-08-01T05:35:08.309Z', trigger: 'SCHEDULE' },
    ]);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(vi.fn());

    await renderRoute();
    await openHistoryTab();

    expect(await within(screen.getByRole('tabpanel')).findByText('Delivered')).toBeInTheDocument();
    expect(consoleError.mock.calls.flat().join(' ')).not.toContain('unique "key" prop');
    consoleError.mockRestore();
  });

  it('surfaces the failure reason inline so the tab answers "did it work?"', async () => {
    mockApi.getScheduledJobLogs.mockResolvedValue([
      {
        _id: 'l1',
        status: 'FAILED',
        startedAt: '2026-08-01T05:35:08.309Z',
        durationMs: 91804,
        trigger: 'MANUAL',
        error: { message: '$addToSet used too much memory and cannot spill to disk' },
      },
    ]);

    await renderRoute();
    await openHistoryTab();

    const failureDetail = await screen.findByText(/\$addToSet used too much memory/);
    expect(failureDetail).toBeInTheDocument();
  });

  it('shows the empty state only when there genuinely are no runs', async () => {
    mockApi.getScheduledJobLogs.mockResolvedValue([]);

    await renderRoute();
    await openHistoryTab();

    expect(await screen.findByText('No executions yet')).toBeInTheDocument();
  });

  it('does not call a failed load "no executions"', async () => {
    mockApi.getScheduledJobLogs.mockRejectedValue(new Error('Timed out'));
    await renderRoute();
    await openHistoryTab();
    expect(await screen.findByText('The runs could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText('No executions yet')).not.toBeInTheDocument();
    expect(screen.queryByText('No runs yet')).not.toBeInTheDocument();
  });

  it('requests the logs for this job id rather than reading the job document', async () => {
    mockApi.getScheduledJobLogs.mockResolvedValue([]);

    await renderRoute();
    await openHistoryTab();

    await waitFor(() => expect(mockApi.getScheduledJobLogs).toHaveBeenCalled());
    expect(mockApi.getScheduledJobLogs.mock.calls[0][0]).toBe(JOB_ID);
  });
});
