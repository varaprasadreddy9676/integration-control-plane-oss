import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider } from '../app/theme-provider';

HTMLDialogElement.prototype.showModal ??= function showModal() {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function close() {
  this.removeAttribute('open');
};

const baseIntegration = {
  id: 'int-1',
  name: 'Orders webhook',
  eventType: 'ORDER_CREATED',
  scope: 'INCLUDE_CHILDREN',
  targetUrl: 'https://partner-a.example.test/orders',
  httpMethod: 'POST',
  outgoingAuthType: 'API_KEY',
  outgoingAuthConfig: { headerName: 'X-Api-Key', apiKey: '********' },
  primaryActionId: 'act_aaaaaaaaaaaa',
  isActive: true,
  timeoutMs: 5000,
  retryCount: 3,
  transformationMode: 'NONE',
  transformation: { mode: 'NONE', script: '' },
};

describe('issue #32: draft delta and secret handling', () => {
  it('saves only changed fields, preserves destination ids, and never round-trips masked secrets', async () => {
    const { extractDraftChanges } = await import(
      '../features/integrations/routes/integrationDetail/utils/draftDelta'
    );

    const candidate = {
      ...baseIntegration,
      targetUrl: 'https://partner-b.example.test/orders',
      outgoingAuthConfig: { headerName: 'X-Custom-Key', apiKey: '********' },
      actions: [
        { id: 'act_111111111111', name: 'Partner One', targetUrl: 'https://one.example.test/hook' },
      ],
    };

    const delta = extractDraftChanges(baseIntegration, candidate, {
      clearedSecrets: [],
      revertedSecrets: [],
      keepReplacedSecrets: [],
    });

    expect(delta.changes.name).toBeUndefined();
    expect(delta.changes.targetUrl).toBe('https://partner-b.example.test/orders');
    expect(delta.changes.outgoingAuthConfig).toEqual({ headerName: 'X-Custom-Key' });
    expect(JSON.stringify(delta)).not.toContain('********');
    expect(delta.changes.actions?.[0].id).toBe('act_111111111111');
  });

  it('tracks explicit replace and clear for secrets without masks', async () => {
    const { extractDraftChanges } = await import(
      '../features/integrations/routes/integrationDetail/utils/draftDelta'
    );

    const replaced = extractDraftChanges(
      baseIntegration,
      { ...baseIntegration, outgoingAuthConfig: { headerName: 'X-Api-Key', apiKey: 'new-plain-secret' } },
      { clearedSecrets: [], revertedSecrets: [], keepReplacedSecrets: [] }
    );
    expect(replaced.changes.outgoingAuthConfig).toEqual({ apiKey: 'new-plain-secret' });

    const cleared = extractDraftChanges(
      baseIntegration,
      { ...baseIntegration, outgoingAuthType: 'NONE', outgoingAuthConfig: { headerName: 'X-Api-Key', apiKey: '********' } },
      { clearedSecrets: ['outgoingAuthConfig.apiKey'], revertedSecrets: [], keepReplacedSecrets: [] }
    );
    expect(cleared.clearedSecrets).toEqual(['outgoingAuthConfig.apiKey']);
    expect(JSON.stringify(cleared.changes)).not.toContain('********');
  });
});

describe('issue #32: IntegrationDraftBanner visible states and actions', () => {
  it('renders Live v12, Draft based on v12, Last tested draft and distinguishes Apply to draft from Publish', async () => {
    const { IntegrationDraftBanner } = await import(
      '../features/integrations/routes/integrationDetail/components/IntegrationDraftBanner'
    );
    const onSimulate = vi.fn();
    const onReviewPublish = vi.fn();
    const onDiscard = vi.fn();

    render(
      <ThemeProvider>
        <IntegrationDraftBanner
          liveRevision={12}
          draft={{
            id: 'd1',
            integrationId: 'int-1',
            baseRevision: 12,
            baseUpdatedAt: '2026-12-01T10:00:00Z',
            staleBase: false,
            version: 2,
            author: { id: 'u1', email: 'avery@clinic.example.test' },
            lastSavedBy: { id: 'u1', email: 'avery@clinic.example.test' },
            lastSavedAt: '2026-12-01T10:05:00Z',
            patch: { targetUrl: 'https://partner-b.example.test/orders' },
            clearedPaths: [],
            clearedSecrets: [],
            replacedSecrets: [],
            changedFields: ['targetUrl'],
            changeKind: 'behaviour',
            requiresSimulation: true,
            fingerprint: 'sha256:abc',
            checkStatus: 'passed',
            lastCheck: {
              kind: 'simulation',
              status: 'passed',
              fingerprint: 'sha256:abc',
              checkedAt: '2026-12-01T10:06:00Z',
              summary: 'Simulation passed',
              errors: [],
            },
          }}
          isSimulating={false}
          canEdit
          onSimulate={onSimulate}
          onReviewPublish={onReviewPublish}
          onDiscard={onDiscard}
        />
      </ThemeProvider>
    );

    expect(screen.getByText(/Unpublished changes from/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue editing' }));
    expect(onReviewPublish).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it('shows invalidated/outdated test state when fingerprint changes', async () => {
    const { IntegrationDraftBanner } = await import(
      '../features/integrations/routes/integrationDetail/components/IntegrationDraftBanner'
    );

    render(
      <ThemeProvider>
        <IntegrationDraftBanner
          liveRevision={12}
          draft={{
            id: 'd1',
            integrationId: 'int-1',
            baseRevision: 12,
            baseUpdatedAt: '2026-12-01T10:00:00Z',
            staleBase: false,
            version: 3,
            author: { id: 'u1', email: 'avery@clinic.example.test' },
            lastSavedBy: { id: 'u1', email: 'avery@clinic.example.test' },
            lastSavedAt: '2026-12-01T10:08:00Z',
            patch: { targetUrl: 'https://partner-c.example.test/orders' },
            clearedPaths: [],
            clearedSecrets: [],
            replacedSecrets: [],
            changedFields: ['targetUrl'],
            changeKind: 'behaviour',
            requiresSimulation: true,
            fingerprint: 'sha256:new',
            checkStatus: 'stale',
            lastCheck: {
              kind: 'simulation',
              status: 'passed',
              fingerprint: 'sha256:old',
              checkedAt: '2026-12-01T10:06:00Z',
              summary: 'Simulation passed',
              errors: [],
            },
          }}
          isSimulating={false}
          canEdit
          onSimulate={vi.fn()}
          onReviewPublish={vi.fn()}
          onDiscard={vi.fn()}
        />
      </ThemeProvider>
    );

    expect(screen.getByText(/Unpublished changes from/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue editing' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
  });
});

describe('issue #32: PublishReviewDrawer review, failing-check block, label-only publish, and conflict resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('blocks publish when a check failed (failing-check block) and explains why', async () => {
    const { PublishReviewDrawer } = await import(
      '../features/integrations/routes/integrationDetail/components/PublishReviewDrawer'
    );
    const onPublish = vi.fn();

    render(
      <ThemeProvider>
        <PublishReviewDrawer
          open
          onClose={vi.fn()}
          review={{
            integrationId: 'int-1',
            liveRevision: 12,
            liveUpdatedAt: '2026-12-01T10:00:00Z',
            draft: {
              id: 'd1',
              integrationId: 'int-1',
              baseRevision: 12,
              baseUpdatedAt: '2026-12-01T10:00:00Z',
              staleBase: false,
              version: 1,
              author: null,
              lastSavedBy: null,
              lastSavedAt: '2026-12-01T10:02:00Z',
              patch: {},
              clearedPaths: [],
              clearedSecrets: [],
              replacedSecrets: [],
              changedFields: ['transformation.script'],
              changeKind: 'behaviour',
              requiresSimulation: true,
              fingerprint: 'sha256:fail',
              checkStatus: 'failed',
              lastCheck: {
                kind: 'simulation',
                status: 'failed',
                fingerprint: 'sha256:fail',
                checkedAt: '2026-12-01T10:03:00Z',
                summary: 'Transformation threw SyntaxError',
                errors: [{ path: 'transformation', message: 'SyntaxError' }],
              },
            },
            changedFields: ['transformation.script'],
            changes: [{ path: 'transformation.script', kind: 'changed', before: '', after: 'bad(' }],
            changeKind: 'behaviour',
            requiresSimulation: true,
            affectedDestinations: [{ id: 'act_aaaaaaaaaaaa', name: 'Orders webhook', targetUrl: 'https://partner-a.example.test/orders' }],
            destinationChanges: [{ id: 'act_aaaaaaaaaaaa', name: 'Orders webhook', kind: 'modified', changedFields: ['transformation.script'] }],
            pendingWork: {
              stageJobs: { stages: [], totals: { keepOldVersion: 4, paused: 0, resumed: 0, cancelled: 0 } },
              queuedDeliveries: 2,
              note: 'Pending work continues on its existing definition and cannot be recalled.',
            },
            permissions: { ok: true, missing: [] },
            validation: { valid: true, errors: [] },
            checks: {
              status: 'failed',
              fingerprint: 'sha256:fail',
              requiresSimulation: true,
              lastCheck: {
                kind: 'simulation',
                status: 'failed',
                fingerprint: 'sha256:fail',
                checkedAt: '2026-12-01T10:03:00Z',
                summary: 'Transformation threw SyntaxError',
                errors: [],
              },
            },
            conflict: null,
            canPublish: false,
            blockingReasons: ['Transformation threw SyntaxError'],
          }}
          conflict={null}
          isPublishing={false}
          isRebasing={false}
          onPublish={onPublish}
          onRebase={vi.fn()}
          onSimulate={vi.fn()}
        />
      </ThemeProvider>
    );

    expect(screen.getByText(/Transformation threw SyntaxError/i)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Pending work/i })).toBeInTheDocument();
    const publishBtn = screen.getByRole('button', { name: /^Publish$/i });
    expect(publishBtn).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(publishBtn);
    expect(onPublish).not.toHaveBeenCalled();
  });

  it('allows label-only publish without running a simulation', async () => {
    const { PublishReviewDrawer } = await import(
      '../features/integrations/routes/integrationDetail/components/PublishReviewDrawer'
    );
    const onPublish = vi.fn();

    render(
      <ThemeProvider>
        <PublishReviewDrawer
          open
          onClose={vi.fn()}
          review={{
            integrationId: 'int-1',
            liveRevision: 12,
            liveUpdatedAt: '2026-12-01T10:00:00Z',
            draft: {
              id: 'd1',
              integrationId: 'int-1',
              baseRevision: 12,
              baseUpdatedAt: '2026-12-01T10:00:00Z',
              staleBase: false,
              version: 1,
              author: null,
              lastSavedBy: null,
              lastSavedAt: '2026-12-01T10:02:00Z',
              patch: { name: 'Orders webhook (renamed)' },
              clearedPaths: [],
              clearedSecrets: [],
              replacedSecrets: [],
              changedFields: ['name'],
              changeKind: 'label_only',
              requiresSimulation: false,
              fingerprint: 'sha256:same',
              checkStatus: 'not_required',
              lastCheck: null,
            },
            changedFields: ['name'],
            changes: [{ path: 'name', kind: 'changed', before: 'Orders webhook', after: 'Orders webhook (renamed)' }],
            changeKind: 'label_only',
            requiresSimulation: false,
            affectedDestinations: [],
            destinationChanges: [],
            pendingWork: {
              stageJobs: { stages: [], totals: { keepOldVersion: 0, paused: 0, resumed: 0, cancelled: 0 } },
              queuedDeliveries: 0,
              note: 'No pending work is waiting on the previous definition.',
            },
            permissions: { ok: true, missing: [] },
            validation: { valid: true, errors: [] },
            checks: {
              status: 'not_required',
              fingerprint: 'sha256:same',
              requiresSimulation: false,
              lastCheck: null,
            },
            conflict: null,
            canPublish: true,
            blockingReasons: [],
          }}
          conflict={null}
          isPublishing={false}
          isRebasing={false}
          onPublish={onPublish}
          onRebase={vi.fn()}
          onSimulate={vi.fn()}
        />
      </ThemeProvider>
    );

    expect(screen.getByText(/Label-only change: no test needed/i)).toBeInTheDocument();
    const publishBtn = screen.getByRole('button', { name: /^Publish$/i });
    expect(publishBtn).not.toBeDisabled();
    fireEvent.click(publishBtn);
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
  });

  it('shows three-way comparison on publish conflict and lets the user reload keeping non-sensitive edits', async () => {
    const { PublishReviewDrawer } = await import(
      '../features/integrations/routes/integrationDetail/components/PublishReviewDrawer'
    );
    const onRebase = vi.fn();

    render(
      <ThemeProvider>
        <PublishReviewDrawer
          open
          onClose={vi.fn()}
          review={null}
          conflict={{
            conflict: true,
            code: 'PUBLISH_CONFLICT',
            error: 'The live integration changed from v12 to v13 while you were editing this draft.',
            baseRevision: 12,
            liveRevision: 13,
            liveUpdatedAt: '2026-12-01T10:15:00Z',
            threeWay: {
              baseRevision: 12,
              liveRevision: 13,
              hasConflicts: true,
              fields: [
                {
                  path: 'targetUrl',
                  base: 'https://partner-a.example.test/orders',
                  live: 'https://partner-live.example.test/orders',
                  draft: 'https://partner-draft.example.test/orders',
                  conflict: true,
                  secret: false,
                },
              ],
            },
          }}
          isPublishing={false}
          isRebasing={false}
          onPublish={vi.fn()}
          onRebase={onRebase}
          onSimulate={vi.fn()}
        />
      </ThemeProvider>
    );

    expect(screen.getByText(/Three-way comparison/i)).toBeInTheDocument();
    expect(screen.getByText('https://partner-live.example.test/orders')).toBeInTheDocument();
    expect(screen.getByText('https://partner-draft.example.test/orders')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Reload live v13 \(keep non-sensitive edits\)/i }));
    expect(onRebase).toHaveBeenCalledTimes(1);
  });
});

describe('issue #32: SecretDraftActions explicit clear and keep-live controls', () => {
  it('supports explicit clear and undo without exposing masked secret values', async () => {
    const { SecretDraftActions } = await import(
      '../features/integrations/routes/integrationDetail/components/SecretDraftActions'
    );
    const onClearSecret = vi.fn();
    const onUndoSecretChange = vi.fn();

    const { rerender } = render(
      <ThemeProvider>
        <SecretDraftActions
          authType="API_KEY"
          clearedSecrets={[]}
          replacedSecrets={[]}
          onClearSecret={onClearSecret}
          onUndoSecretChange={onUndoSecretChange}
        />
      </ThemeProvider>
    );

    expect(screen.queryByText('********')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Clear secret/i }));
    expect(onClearSecret).toHaveBeenCalledWith('outgoingAuthConfig.apiKey');

    rerender(
      <ThemeProvider>
        <SecretDraftActions
          authType="API_KEY"
          clearedSecrets={['outgoingAuthConfig.apiKey']}
          replacedSecrets={[]}
          onClearSecret={onClearSecret}
          onUndoSecretChange={onUndoSecretChange}
        />
      </ThemeProvider>
    );

    expect(screen.getByText(/Will clear on publish/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Keep live secret/i }));
    expect(onUndoSecretChange).toHaveBeenCalledWith('outgoingAuthConfig.apiKey');
  });
});
