import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';
import { Form } from '../components/common/form';
import { spacing } from '../design-system/tokens/spacing';

HTMLDialogElement.prototype.showModal ??= function showModal() {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function close() {
  this.removeAttribute('open');
};

vi.mock('../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/api')>()),
  getLogs: vi.fn(),
  listProviders: vi.fn().mockResolvedValue([]),
  getIntegrationHealth: vi.fn().mockResolvedValue([]),
}));

const renderWithProviders = (node: React.ReactElement, initialEntries = ['/integrations/int-1']) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ThemeProvider>
        <MemoryRouter initialEntries={initialEntries}>{node}</MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe('Issue #82 Part A — item 1: tabbed form with green checks', () => {
  it('renders Astryx tablist with green check on complete tabs and switches panels', async () => {
    const { IntegrationSections } = await import(
      '../features/integrations/routes/integrationDetail/components/IntegrationSections'
    );
    const items = [
      { key: 'configuration', label: 'Basic Info', completed: true, children: <div>Basic facts</div> },
      { key: 'authentication', label: 'Authentication', completed: true, children: <div>Auth facts</div> },
      { key: 'transformation', label: 'Transformation', completed: false, children: <div>Transform facts</div> },
    ];

    const Controlled = () => {
      const [active, setActive] = React.useState(['configuration']);
      return <IntegrationSections activePanels={active} onChange={setActive} items={items} />;
    };

    renderWithProviders(<Controlled />);

    expect(screen.getByRole('tablist')).toBeInTheDocument();
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(within(tabs[0]).getByLabelText('Complete')).toBeInTheDocument();
    expect(within(tabs[1]).getByLabelText('Complete')).toBeInTheDocument();
    expect(within(tabs[2]).queryByLabelText('Complete')).not.toBeInTheDocument();

    expect(screen.getByText('Basic facts')).toBeVisible();
    fireEvent.click(tabs[1]);
    expect(screen.getByText('Auth facts')).toBeVisible();
  });
});

describe('Issue #82 Part A — item 2: header carries state and grouped actions', () => {
  it('shows state word + evidence, History, Test without sending, Edit, and More menu items', async () => {
    const { IntegrationPageHeader } = await import(
      '../features/integrations/routes/integrationDetail/components/IntegrationPageHeader'
    );
    const { IntegrationHealthSummary } = await import(
      '../features/integrations/routes/integrationDetail/components/IntegrationHealthSummary'
    );
    const onEdit = vi.fn();
    const onTestWithoutSending = vi.fn();
    const onDuplicate = vi.fn();
    const onExport = vi.fn();
    const onOpenFlowBuilder = vi.fn();
    const onSendLiveTest = vi.fn();

    renderWithProviders(
      <Form>
        <IntegrationPageHeader
          isCreate={false}
          isEditMode={false}
          existingIntegration={{ id: 'int-1', name: 'Orders Hook', isActive: true } as any}
          isMultiAction={false}
          isActiveValue
          canEdit
          canExecute
          canExport
          isSaving={false}
          spacing={spacing}
          colors={{ success: { 600: '#16a34a' }, warning: { 600: '#d97706' } }}
          onSave={vi.fn()}
          onTest={onSendLiveTest}
          onTestWithoutSending={onTestWithoutSending}
          onCancelEdit={vi.fn()}
          onEnterEditMode={onEdit}
          onDuplicate={onDuplicate}
          onExport={onExport}
          onImport={vi.fn()}
          onOpenFlowBuilder={onOpenFlowBuilder}
          historyButton={<button type="button">History</button>}
          healthSummary={
            <IntegrationHealthSummary
              integrationId="int-1"
              isActive
              health={{
                integrationId: 'int-1',
                status: 'ok',
                attempts24h: 42,
                failures24h: 1,
                attempts7d: 200,
                failures7d: 1,
                lastAttemptAt: '2026-12-22T10:00:00.000Z',
                lastSuccessAt: '2026-12-22T10:00:00.000Z',
                silenceHours: null,
                reason: null,
              }}
              available
              asOf={Date.parse('2026-12-22T12:00:00.000Z')}
            />
          }
        />
      </Form>
    );

    expect(screen.getByText(/Working/)).toBeInTheDocument();
    expect(screen.getByText(/1 failed in 24 h/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View failures/i })).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'History' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Test without sending' }));
    expect(onTestWithoutSending).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /More/i }));
    await waitFor(() => {
      expect(screen.getByText(/Duplicate/i)).toBeInTheDocument();
      expect(screen.getByText(/Export/i)).toBeInTheDocument();
      expect(screen.getByText(/Open in flow builder/i)).toBeInTheDocument();
      expect(screen.getByText(/Send live test/i)).toBeInTheDocument();
    });
  });
});

describe('Issue #82 Part A — item 3: one side panel only (Recent runs)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders only Recent runs and removes Status and Connection panels', async () => {
    const { getLogs } = await import('../services/api');
    const { IntegrationContextRail } = await import('../features/integrations/components/IntegrationContextRail');

    vi.mocked(getLogs).mockResolvedValueOnce({
      data: [
        {
          id: 'r1',
          status: 'SUCCESS',
          createdAt: '2026-12-22T10:00:00.000Z',
          responseTimeMs: 120,
          responseStatus: 200,
        },
      ],
      pagination: { page: 1, limit: 5, total: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false },
    } as any);

    renderWithProviders(
      <IntegrationContextRail
        integration={{
          id: 'int-1',
          name: 'Orders Hook',
          eventType: 'ORDER_CREATED',
          targetUrl: 'https://partner.example.test/orders',
          httpMethod: 'POST',
          outgoingAuthType: 'BEARER',
          isActive: true,
        } as any}
      />
    );

    expect(await screen.findByText('120 ms')).toBeInTheDocument();
    expect(screen.getByText('Recent runs')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Status' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Connection' })).not.toBeInTheDocument();
    expect(screen.queryByText('partner.example.test')).not.toBeInTheDocument();
  });

  it('uses ConsoleStates LoadingState instead of raw Loading runs… text', async () => {
    const { getLogs } = await import('../services/api');
    const { IntegrationContextRail } = await import('../features/integrations/components/IntegrationContextRail');

    vi.mocked(getLogs).mockReturnValueOnce(new Promise(() => {}));

    renderWithProviders(
      <IntegrationContextRail integration={{ id: 'int-1', name: 'Orders Hook', isActive: true } as any} />
    );

    expect(screen.queryByText('Loading runs…')).not.toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });
});

describe('Issue #82 Part A — item 4 & 9: EditorStepList hides empty noise', () => {
  it('omits Not run, Not recorded, Partner boundary, and Destination policies when no result exists', async () => {
    const { EditorStepList } = await import('../features/editors/EditorStepList');
    renderWithProviders(
      <EditorStepList
        ariaLabel="Outbound steps"
        steps={[
          {
            id: 'destination-auth',
            name: 'Destination and sign-in',
            value: 'https://partner.example.test/orders · Sign-in: BEARER',
            resultSource: 'none',
            elapsedMs: null,
            actionLabel: 'Configure',
            trustBoundary: 'partner',
            policies: ['Timeout 5000 ms', 'Retry 3x'],
          },
          {
            id: 'send',
            name: 'Send',
            value: 'Send immediately',
            resultSource: 'simulation',
            elapsedMs: 42,
            actionLabel: 'Test without sending',
            trustBoundary: 'partner',
          },
        ]}
        onStepAction={vi.fn()}
      />
    );

    expect(screen.queryByText('Not run')).not.toBeInTheDocument();
    expect(screen.queryByText('Not recorded')).not.toBeInTheDocument();
    expect(screen.queryByText('Partner boundary')).not.toBeInTheDocument();
    expect(screen.queryByText(/Destination policies/i)).not.toBeInTheDocument();
    // Result IS shown when there is a result
    expect(screen.getByText('Test result')).toBeInTheDocument();
    expect(screen.getByText('42 ms')).toBeInTheDocument();
  });
});

describe('Issue #82 Part A — item 5: Draft banner only when a draft exists', () => {
  it('renders nothing when draft is null', async () => {
    const { IntegrationDraftBanner } = await import(
      '../features/integrations/routes/integrationDetail/components/IntegrationDraftBanner'
    );
    renderWithProviders(
      <IntegrationDraftBanner
        liveRevision={4}
        draft={null}
        onSimulate={vi.fn()}
        onReviewPublish={vi.fn()}
        onDiscard={vi.fn()}
      />
    );
    expect(screen.queryByRole('region', { name: 'Draft status' })).not.toBeInTheDocument();
  });

  it('renders compact Unpublished changes banner with Continue editing and Discard', async () => {
    const { IntegrationDraftBanner } = await import(
      '../features/integrations/routes/integrationDetail/components/IntegrationDraftBanner'
    );
    const onContinueEdit = vi.fn();
    const onDiscard = vi.fn();

    renderWithProviders(
      <IntegrationDraftBanner
        liveRevision={4}
        draft={{
          id: 'd1',
          integrationId: 'int-1',
          baseRevision: 4,
          baseUpdatedAt: '2026-12-22T10:00:00Z',
          staleBase: false,
          version: 1,
          author: null,
          lastSavedBy: null,
          lastSavedAt: '2026-12-22T14:20:00',
          patch: { targetUrl: 'https://partner-b.example.test/orders' },
          clearedPaths: [],
          clearedSecrets: [],
          replacedSecrets: [],
          changedFields: ['targetUrl'],
          changeKind: 'behaviour',
          requiresSimulation: true,
          fingerprint: 'sha256:abc',
          checkStatus: 'untested',
          lastCheck: null,
        }}
        isEditMode={false}
        canEdit
        onContinueEdit={onContinueEdit}
        onSimulate={vi.fn()}
        onReviewPublish={vi.fn()}
        onDiscard={onDiscard}
      />
    );

    expect(screen.getByText(/Unpublished changes from Dec 22, 2026 14:20/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue editing' }));
    expect(onContinueEdit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });
});

describe('Issue #82 Part A — item 6: one Save, label-only detection, and SaveChangeDialog', () => {
  it('classifies label-only changes vs sending changes accurately', async () => {
    const { isLabelOnlyChange } = await import(
      '../features/integrations/routes/integrationDetail/components/SaveChangeDialog'
    );

    expect(isLabelOnlyChange({ changes: { name: 'New name', provider: 'Webhook' }, clearedSecrets: [] })).toBe(true);
    expect(isLabelOnlyChange({ changes: { description: 'Updated text' }, clearedSecrets: [] })).toBe(true);
    expect(isLabelOnlyChange({ changes: { targetUrl: 'https://partner-b.example.test' }, clearedSecrets: [] })).toBe(false);
    expect(isLabelOnlyChange({ changes: { outgoingAuthConfig: { apiKey: 'abc' } }, clearedSecrets: [] })).toBe(false);
    expect(isLabelOnlyChange({ changes: { httpMethod: 'PUT' }, clearedSecrets: [] })).toBe(false);
    expect(isLabelOnlyChange({ changes: { name: 'New' }, clearedSecrets: ['outgoingAuthConfig.apiKey'] })).toBe(false);
  });

  it('opens short dialog, runs save -> test -> publish with progress on Save and publish', async () => {
    const { SaveChangeDialog } = await import(
      '../features/integrations/routes/integrationDetail/components/SaveChangeDialog'
    );
    const callOrder: string[] = [];
    const onSaveAndPublish = vi.fn(async (onProgress: (step: 'idle' | 'saving' | 'testing' | 'publishing' | 'done' | 'failed' | 'tested_ok') => void) => {
      callOrder.push('save');
      onProgress('saving');
      callOrder.push('test');
      onProgress('testing');
      callOrder.push('publish');
      onProgress('publishing');
      return { ok: true as const, revision: 5 };
    });

    renderWithProviders(
      <SaveChangeDialog
        open
        onClose={vi.fn()}
        onTestFirst={vi.fn()}
        onSaveAndPublish={onSaveAndPublish}
      />
    );

    expect(screen.getByText('This changes how messages are sent.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test first (recommended)' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save and publish' }));
    await waitFor(() => expect(onSaveAndPublish).toHaveBeenCalledTimes(1));
    expect(callOrder).toEqual(['save', 'test', 'publish']);
  });

  it('shows step, reason, and fix when test fails and leaves the change as a draft', async () => {
    const { SaveChangeDialog } = await import(
      '../features/integrations/routes/integrationDetail/components/SaveChangeDialog'
    );
    const onSaveAndPublish = vi.fn(async () => ({
      ok: false as const,
      failure: {
        step: 'Transformation',
        reason: 'Unexpected token in script',
        fix: 'Fix the syntax error and run the test again.',
      },
    }));

    renderWithProviders(
      <SaveChangeDialog
        open
        onClose={vi.fn()}
        onTestFirst={vi.fn()}
        onSaveAndPublish={onSaveAndPublish}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save and publish' }));
    expect(await screen.findByText(/Transformation/)).toBeInTheDocument();
    expect(screen.getByText(/Unexpected token in script/)).toBeInTheDocument();
    expect(screen.getByText(/Fix the syntax error/)).toBeInTheDocument();
    expect(screen.getByText(/saved as a draft/i)).toBeInTheDocument();
  });
});

describe('Issue #82 Part A — item 7: focusFirstFieldInPanel', () => {
  it('focuses the first enabled interactive control inside the panel', async () => {
    const { focusFirstFieldInPanel } = await import(
      '../features/integrations/routes/integrationDetail/utils/focusFirstField'
    );
    render(
      <div id="target-panel">
        <button type="button" disabled>
          Disabled
        </button>
        <input aria-label="Target URL" />
        <input aria-label="Second field" />
      </div>
    );

    focusFirstFieldInPanel('target-panel');
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Target URL'));
    });
  });
});

describe('Issue #82 Part A — item 8 & 9: Basic Info field order and plain words', () => {
  it('orders Name, Event, URL, Method, Organizations, Provider in Basic Info', async () => {
    const { ConfigurationSection } = await import(
      '../features/integrations/components/detail/ConfigurationSection'
    );

    const Wrapper = () => {
      const [form] = Form.useForm();
      return (
        <Form form={form}>
          <ConfigurationSection
            form={form}
            eventTypes={[{ eventType: 'ORDER_CREATED' }]}
            uiConfig={{ httpMethods: [{ value: 'POST', label: 'POST' }, { value: 'PUT', label: 'PUT' }] }}
            tenant={{}}
            isMultiAction={false}
            eventTypesLoading={false}
            scopeValue="ENTITY_ONLY"
            spacing={spacing}
            token={{ borderRadius: 6 }}
            colors={{ error: { 700: '#b91c1c' }, success: { 700: '#15803d' } }}
          />
        </Form>
      );
    };

    const { container } = renderWithProviders(<Wrapper />);
    const labels = Array.from(container.querySelectorAll('label')).map((el) => el.textContent?.trim() || '');
    const order = ['Name', 'Event', 'URL', 'Method', 'Organizations', 'Provider'];
    const indices = order.map((needle) => labels.findIndex((text) => text.includes(needle)));

    indices.forEach((idx, i) => {
      expect(idx, `Expected label "${order[i]}" to exist`).toBeGreaterThanOrEqual(0);
    });
    for (let i = 1; i < indices.length; i++) {
      expect(indices[i], `Expected "${order[i]}" after "${order[i - 1]}"`).toBeGreaterThan(indices[i - 1]);
    }
    expect(screen.queryByText('Send to')).not.toBeInTheDocument();
  });
});
