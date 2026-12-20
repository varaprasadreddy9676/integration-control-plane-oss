import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

vi.mock('@monaco-editor/react', () => ({
  DiffEditor: () => <div data-testid="diff-editor" />,
  default: () => <div />,
}));

const mockApi = {
  getIntegrationRevisions: vi.fn(),
  getIntegrationRevisionDiff: vi.fn(),
  getIntegrationRestoreReview: vi.fn(),
  restoreIntegrationRevision: vi.fn(),
  compareIntegrationRevision: vi.fn(),
};
vi.mock('../services/api', () => mockApi);

const revisions = [
  {
    revision: 3,
    source: 'UPDATED',
    restoredFrom: null,
    changedBy: { id: 'u1', email: 'dana@example.com' },
    changedFields: ['targetUrl', 'outgoingAuthConfig.apiKey'],
    createdAt: '2026-10-21T10:00:00Z',
  },
  {
    revision: 2,
    source: 'UPDATED',
    restoredFrom: null,
    changedBy: { id: 'u2', email: 'sam@example.com' },
    changedFields: ['retryCount'],
    createdAt: '2026-10-20T10:00:00Z',
  },
  {
    revision: 1,
    source: 'CREATED',
    restoredFrom: null,
    changedBy: null,
    changedFields: [],
    createdAt: '2026-10-19T10:00:00Z',
  },
];

async function renderDrawer(onRestored = vi.fn()) {
  const { IntegrationHistoryDrawer } = await import('../features/integration-history/IntegrationHistoryDrawer');
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ThemeProvider>
        <IntegrationHistoryDrawer open integrationId="abc123" onClose={() => {}} onRestored={onRestored} />
      </ThemeProvider>
    </QueryClientProvider>
  );
  return { onRestored };
}

describe('IntegrationHistoryDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getIntegrationRevisions.mockResolvedValue({
      integration: { id: 'abc123', name: 'Orders to partner CRM', direction: 'OUTBOUND' },
      revisions,
    });
    mockApi.getIntegrationRevisionDiff.mockResolvedValue({
      from: 2,
      to: 'current',
      changes: [
        { path: 'targetUrl', kind: 'changed', before: 'https://a.example', after: 'https://b.example' },
        { path: 'outgoingAuthConfig.apiKey', kind: 'changed', before: '********', after: '********', secret: true },
      ],
      fromSnapshot: {},
      toSnapshot: {},
    });
    mockApi.getIntegrationRestoreReview.mockResolvedValue({
      integrationId: 'abc123',
      revision: 2,
      liveRevision: 3,
      liveUpdatedAt: '2026-10-21T10:00:00.000Z',
      changes: [
        { path: 'targetUrl', kind: 'changed', before: 'https://a.example', after: 'https://b.example' },
        { path: 'outgoingAuthConfig.apiKey', kind: 'changed', before: '********', after: '********', secret: true },
      ],
      affectedDestinations: [{ id: 'act_aaaaaaaaaaaa', name: 'Orders CRM', targetUrl: 'https://a.example' }],
      destinationChanges: [{ id: 'act_aaaaaaaaaaaa', name: 'Orders CRM', kind: 'modified', changedFields: ['targetUrl'] }],
      warnings: [
        'Delivered or in-flight events cannot be recalled.',
        'Restoring may reschedule upcoming jobs.',
        'Restoring may reinstall job dependencies.',
        'An unpublished draft based on v3 exists and will become out of date.',
      ],
      hasActiveDraft: true,
    });
    mockApi.restoreIntegrationRevision.mockResolvedValue({ restoredFrom: 2, revision: 4 });
  });

  it('lists revisions newest first with who changed what', async () => {
    await renderDrawer();
    expect(await screen.findByRole('button', { name: /Revision 3/ })).toBeInTheDocument();
    expect(screen.getByText('dana@example.com')).toBeInTheDocument();
    expect(screen.getByText('Current')).toBeInTheDocument();
    expect(document.querySelector('.ant-alert')).not.toBeInTheDocument();
    expect(document.querySelector('.ant-typography')).not.toBeInTheDocument();
    expect(document.querySelector('.ant-tag')).not.toBeInTheDocument();
  });

  it('shows what changed between a revision and the current configuration, hiding secrets', async () => {
    await renderDrawer();
    fireEvent.click(await screen.findByRole('button', { name: /Revision 2/ }));

    await waitFor(() => expect(mockApi.getIntegrationRevisionDiff).toHaveBeenCalledWith('abc123', 2, 'current'));
    expect(await screen.findByText('https://a.example')).toBeInTheDocument();
    expect(screen.getByText('https://b.example')).toBeInTheDocument();
    expect(screen.getAllByText(/Hidden/).length).toBeGreaterThan(0);
  });

  it('reviews warnings and changes before restoring as a new revision, then restores with version check', async () => {
    const { onRestored } = await renderDrawer();
    fireEvent.click(await screen.findByRole('button', { name: /Revision 2/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Restore revision 2 as a new revision/i }));

    await waitFor(() => expect(mockApi.getIntegrationRestoreReview).toHaveBeenCalledWith('abc123', 2));
    expect(await screen.findByText(/cannot be recalled/i)).toBeInTheDocument();
    expect(screen.getByText(/reschedule upcoming jobs/i)).toBeInTheDocument();
    expect(screen.getByText(/reinstall job dependencies/i)).toBeInTheDocument();
    expect(screen.getByText(/unpublished draft based on v3/i)).toBeInTheDocument();
    expect(mockApi.restoreIntegrationRevision).not.toHaveBeenCalled();

    const confirmButtons = screen.getAllByRole('button', { name: /Restore revision 2 as a new revision/i });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() =>
      expect(mockApi.restoreIntegrationRevision).toHaveBeenCalledWith('abc123', 2, {
        expectedRevision: 3,
        expectedUpdatedAt: '2026-10-21T10:00:00.000Z',
      })
    );
    expect(mockApi.restoreIntegrationRevision).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onRestored).toHaveBeenCalled());
  });

  it('keeps the review drawer open and explains stale-version conflicts on restore', async () => {
    mockApi.restoreIntegrationRevision.mockRejectedValueOnce(
      Object.assign(new Error('This integration changed since you loaded it. Reload and review before restoring.'), {
        statusCode: 409,
        code: 'STALE_VERSION',
      })
    );
    const { onRestored } = await renderDrawer();
    fireEvent.click(await screen.findByRole('button', { name: /Revision 2/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Restore revision 2 as a new revision/i }));

    await waitFor(() => expect(mockApi.getIntegrationRestoreReview).toHaveBeenCalledWith('abc123', 2));
    const confirmButtons = await screen.findAllByRole('button', { name: /Restore revision 2 as a new revision/i });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    expect(await screen.findByText(/changed since you loaded it/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reload review/i })).toBeInTheDocument();
    expect(onRestored).not.toHaveBeenCalled();
  });

  it('explains when the user may not view history', async () => {
    mockApi.getIntegrationRevisions.mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403 }));
    await renderDrawer();
    expect(await screen.findByText('History access required')).toBeInTheDocument();
    expect(screen.getByText(/Ask an organization admin/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('renders safely when the revisions response omits integration metadata', async () => {
    mockApi.getIntegrationRevisions.mockResolvedValueOnce({ integration: undefined, revisions: [] });
    await renderDrawer();

    expect(await screen.findByText('No revision history yet')).toBeInTheDocument();
    expect(screen.getByText('History')).toBeInTheDocument();
  });

  it('offers a retry for non-permission history load failures', async () => {
    mockApi.getIntegrationRevisions.mockRejectedValue(new Error('Network unavailable'));
    await renderDrawer();

    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mockApi.getIntegrationRevisions).toHaveBeenCalledTimes(2));
  });
});

describe('Integration history — shadow versions', () => {
  beforeEach(() => {
    mockApi.getIntegrationRevisions.mockResolvedValue({ integration: { id: 'abc123', name: 'Appointments', direction: 'OUTBOUND' }, revisions });
    mockApi.getIntegrationRevisionDiff.mockResolvedValue({ changes: [], summary: [] });
    mockApi.compareIntegrationRevision.mockResolvedValue({
      comparableHooks: ['before_send', 'after_response'],
      current: { outcome: 'ok', status: 'OK', durationMs: 10, steps: [] },
      candidate: { outcome: 'ok', status: 'OK', durationMs: 10, steps: [] },
      differences: [],
      same: true,
    });
  });

  it('runs both versions and says they answer the same', async () => {
    await renderDrawer();
    await waitFor(() => expect(screen.getAllByText('Revision 2').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText('Revision 2')[0]);

    const runBoth = await screen.findByRole('button', { name: /Run both/i });
    fireEvent.click(runBoth);

    await waitFor(() => expect(mockApi.compareIntegrationRevision).toHaveBeenCalledWith('abc123', 2));
    expect(await screen.findByText(/Both versions answer the same event identically/i)).toBeInTheDocument();
  });

  it('lists what a revision would change', async () => {
    mockApi.compareIntegrationRevision.mockResolvedValue({
      comparableHooks: ['before_send', 'after_response'],
      current: { outcome: 'ok', status: 'OK', durationMs: 10, steps: [] },
      candidate: { outcome: 'ok', status: 'ACCEPTED', durationMs: 10, steps: [] },
      differences: [{ kind: 'status', stepId: 'build', name: 'Build', current: 'OK', candidate: 'ACCEPTED' }],
      same: false,
    });

    await renderDrawer();
    await waitFor(() => expect(screen.getAllByText('Revision 2').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText('Revision 2')[0]);
    fireEvent.click(await screen.findByRole('button', { name: /Run both/i }));

    expect(await screen.findByText(/Build: OK now, ACCEPTED in revision 2/i)).toBeInTheDocument();
  });
});
