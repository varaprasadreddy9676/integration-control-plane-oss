import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EasyCreateRoute } from '../features/integrations/routes/EasyCreateRoute';
import {
  createEventType,
  createIntegration,
  duplicateIntegration,
  enableIntegration,
  getAllEventTypes,
  getEventAudit,
  getEventAuditById,
  getGalleryExamples,
  getIntegrationById,
  getIntegrationDraft,
  getIntegrations,
  getTemplates,
  publishIntegrationDraft,
  saveIntegrationDraft,
  simulateIntegrationDraft,
  testDraftIntegration,
} from '../services/api';

const { authState } = vi.hoisted(() => ({ authState: { role: 'ADMIN' } }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: authState }) }));
vi.mock('../services/api', () => ({
  createEventType: vi.fn(),
  createIntegration: vi.fn(),
  duplicateIntegration: vi.fn(),
  enableIntegration: vi.fn(),
  getAllEventTypes: vi.fn(),
  getEventAudit: vi.fn(),
  getEventAuditById: vi.fn(),
  getGalleryExamples: vi.fn(),
  getIntegrationById: vi.fn(),
  getIntegrationDraft: vi.fn(),
  getIntegrations: vi.fn(),
  getTemplates: vi.fn(),
  publishIntegrationDraft: vi.fn(),
  saveIntegrationDraft: vi.fn(),
  simulateIntegrationDraft: vi.fn(),
  testDraftIntegration: vi.fn(),
}));

const sample = {
  id: 'sample',
  order: 1,
  title: 'Sample webhook',
  goal: 'Send sample data',
  audience: 'Everyone',
  tags: [],
  sampleEvent: { event_type: 'orders.created', payload: { orderId: 'ord-1', status: 'paid', amount: 8 } },
  integration: {
    eventType: 'orders.created',
    targetUrl: 'https://receiver.example.test',
    httpMethod: 'POST',
    transformationMode: 'NONE',
  },
  expectedOutcome: 'HTTP 200',
  whatToLookAt: [],
};

const Location = () => <output data-testid="location">{useLocation().pathname + useLocation().search}</output>;
const noop = () => undefined;
const renderRoute = (path = '/integrations/new', onOpenFullForm = noop) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <EasyCreateRoute onOpenFullForm={onOpenFullForm} />
        <Location />
      </MemoryRouter>
    </QueryClientProvider>
  );
};

describe('New integration flow (#34): What starts this?', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.role = 'ADMIN';
    vi.mocked(getAllEventTypes).mockResolvedValue([
      { eventType: 'orders.created', label: 'Orders created', samplePayload: sample.sampleEvent.payload } as any,
    ]);
    vi.mocked(getIntegrations).mockResolvedValue([
      {
        id: 'existing-1',
        name: 'Existing orders hook',
        eventType: 'orders.created',
        targetUrl: 'https://existing.example.test/hook',
        isActive: true,
      } as any,
    ]);
    vi.mocked(getEventAudit).mockResolvedValue({
      events: [{ eventId: 'evt-recent-1', eventType: 'orders.created', receivedAt: '2026-12-20T05:00:00Z' } as any],
      total: 1,
      pages: 1,
      page: 1,
    });
    vi.mocked(getEventAuditById).mockResolvedValue({
      eventId: 'evt-recent-1',
      eventType: 'orders.created',
      payload: {
        orderId: 'ord-99',
        customerEmail: 'person@example.test',
        phone: '+15550100199',
        apiToken: 'tok_secret_value',
      },
    } as any);
    vi.mocked(getGalleryExamples).mockResolvedValue({ examples: [sample] });
    vi.mocked(getTemplates).mockResolvedValue([
      {
        id: 'template-1',
        name: 'Webhook starter',
        eventType: 'orders.created',
        targetUrl: 'https://template.example.test',
      },
    ]);
    vi.mocked(createIntegration).mockImplementation(async (payload: any) => ({
      ...payload,
      id: 'draft-int-1',
      liveRevision: 1,
    }) as any);
    vi.mocked(duplicateIntegration).mockResolvedValue({
      id: 'dup-int-1',
      name: 'Existing orders hook (Copy)',
      eventType: 'orders.created',
      isActive: false,
      outgoingAuthConfig: {},
      recipients: [],
    } as any);
    vi.mocked(saveIntegrationDraft).mockResolvedValue({
      conflict: false,
      draft: {
        id: 'd-1',
        integrationId: 'draft-int-1',
        version: 1,
        baseRevision: 1,
        staleBase: false,
        changedFields: ['targetUrl'],
        checkStatus: 'untested',
        lastCheck: null,
        patch: {},
        clearedSecrets: [],
        replacedSecrets: [],
      } as any,
    });
    vi.mocked(simulateIntegrationDraft).mockResolvedValue({
      passed: true,
      status: 'passed',
      fingerprint: 'fp-1',
      validation: { valid: true, errors: [] },
      transformPreview: [{ actionId: 'act_1', actionName: 'orders.created integration', output: { orderId: 'ord-99' } }],
      check: {
        kind: 'simulation',
        status: 'passed',
        fingerprint: 'fp-1',
        checkedAt: '2026-12-20T05:10:00Z',
        summary: 'Simulation passed with no live partner requests sent',
        errors: [],
      },
      declaration: {
        kind: 'simulation',
        target: 'saved',
        stepsRun: ['validation', 'transformation'],
        stubbed: ['http requests'],
        omitted: ['sending the delivery', 'delivery logs'],
        networkEffects: 'none',
      },
    } as any);
    vi.mocked(publishIntegrationDraft).mockResolvedValue({
      conflict: false,
      published: true,
      revision: 2,
      integration: { id: 'draft-int-1', name: 'orders.created integration', isActive: false },
    } as any);
    vi.mocked(enableIntegration).mockResolvedValue({ isActive: true } as any);
    vi.mocked(getIntegrationById).mockResolvedValue({
      id: 'draft-int-1',
      name: 'Saved draft hook',
      eventType: 'orders.created',
      targetUrl: 'https://saved.example.test/hook',
      httpMethod: 'POST',
      outgoingAuthType: 'NONE',
      isActive: false,
      liveRevision: 1,
    } as any);
    vi.mocked(getIntegrationDraft).mockResolvedValue({
      integrationId: 'draft-int-1',
      liveRevision: 1,
      liveUpdatedAt: null,
      draft: {
        id: 'd-1',
        integrationId: 'draft-int-1',
        version: 2,
        baseRevision: 1,
        staleBase: false,
        changedFields: ['targetUrl'],
        checkStatus: 'passed',
        lastCheck: { status: 'passed', summary: 'Simulation passed' },
        patch: { targetUrl: 'https://saved.example.test/hook' },
        clearedSecrets: [],
        replacedSecrets: [],
      } as any,
    });
    vi.mocked(createEventType).mockResolvedValue({ success: true, eventType: 'new.event', message: 'created' });
  });

  it('asks "What starts this?" first and routes to outbound, inbound, or scheduled creation', async () => {
    renderRoute('/integrations/new');
    expect(await screen.findByRole('heading', { name: 'What starts this?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /An event in our system/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /A request from another system/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /A schedule/i })).toBeInTheDocument();

    // Choosing inbound routes to inbound editor.
    fireEvent.click(screen.getByRole('button', { name: /A request from another system/i }));
    expect(screen.getByTestId('location')).toHaveTextContent('/inbound-integrations/new');
  });

  it('routes "A schedule" to scheduled creation', async () => {
    renderRoute('/integrations/new');
    await screen.findByRole('heading', { name: 'What starts this?' });
    fireEvent.click(screen.getByRole('button', { name: /A schedule/i }));
    expect(screen.getByTestId('location')).toHaveTextContent('/scheduled-jobs/new');
  });

  it('duplicates an existing integration safely with a clear notice and lands on the inactive copy', async () => {
    renderRoute('/integrations/new');
    await screen.findByRole('heading', { name: 'What starts this?' });
    expect(screen.getByText(/never copied/i)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /Duplicate Existing orders hook/i }));
    await waitFor(() => expect(duplicateIntegration).toHaveBeenCalledWith('existing-1'));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/integrations/dup-int-1'));
  });

  it('shows "Step 1 of 4", lets experts jump to any step, keeps Back safe, and builds a live sentence beside the form', async () => {
    renderRoute('/integrations/new?guided=1');
    expect(await screen.findByText(/STEP 1 OF 4/i)).toBeInTheDocument();

    // Live sentence updates as fields change.
    fireEvent.click(await screen.findByRole('button', { name: 'orders.created' }));
    expect(screen.getByLabelText('Live summary')).toHaveTextContent(/orders\.created/i);

    // Jump straight to step 2 via stepper.
    fireEvent.click(screen.getByRole('button', { name: /2\.\s*Send it here/i }));
    expect(await screen.findByText(/STEP 2 OF 4/i)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: /Destination URL/ }), {
      target: { value: 'https://receiver.example.test/hook' },
    });
    expect(screen.getByLabelText('Live summary')).toHaveTextContent(/POST/i);

    // Back is safe and keeps entered values.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText(/STEP 1 OF 4/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /2\.\s*Send it here/i }));
    expect(screen.getByRole('textbox', { name: /Destination URL/ })).toHaveValue('https://receiver.example.test/hook');
  });

  it('completes create -> simulate -> activate without any live send', async () => {
    renderRoute('/integrations/new?guided=1');
    fireEvent.click(await screen.findByRole('button', { name: 'orders.created' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(await screen.findByRole('textbox', { name: /Destination URL/ }), {
      target: { value: 'https://receiver.example.test/hook' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    // Step 3: Shape & test. Activate is NOT allowed before simulation passes.
    expect(await screen.findByText(/STEP 3 OF 4/i)).toBeInTheDocument();

    // Load recent real event (redacted) as sample.
    fireEvent.click(screen.getByRole('button', { name: /Use recent real event/i }));
    await waitFor(() => expect(getEventAuditById).toHaveBeenCalledWith('evt-recent-1'));
    await waitFor(() => expect(screen.getAllByText(/\[REDACTED\]/).length).toBeGreaterThan(0));
    expect(document.body.textContent).not.toContain('tok_secret_value');
    expect(document.body.textContent).not.toContain('person@example.test');

    // Simulate saved steps (creates inactive draft first, NEVER live sends, NEVER activates).
    fireEvent.click(screen.getByRole('button', { name: 'Simulate saved steps (no live request)' }));
    await waitFor(() => expect(createIntegration).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createIntegration).mock.calls[0][0]).toMatchObject({ isActive: false });
    await waitFor(() => expect(simulateIntegrationDraft).toHaveBeenCalledTimes(1));
    expect(testDraftIntegration).not.toHaveBeenCalled();
    expect(enableIntegration).not.toHaveBeenCalled();
    expect(await screen.findByText(/Simulation: no live request was sent/i)).toBeInTheDocument();

    // Step 4: Review & create -> Activate is now enabled after passing check.
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText(/STEP 4 OF 4/i)).toBeInTheDocument();
    const activateButton = screen.getByRole('button', { name: 'Activate' });
    expect(activateButton).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(activateButton);

    await waitFor(() => expect(publishIntegrationDraft).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(enableIntegration).toHaveBeenCalledWith('draft-int-1'));
    expect(testDraftIntegration).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/integrations/draft-int-1'));
  });

  it('keeps Activate disabled until a simulation passes and shows failing step, reason, and fix', async () => {
    vi.mocked(simulateIntegrationDraft).mockResolvedValueOnce({
      passed: false,
      status: 'failed',
      fingerprint: 'fp-fail',
      validation: {
        valid: false,
        errors: [
          {
            path: 'targetUrl',
            code: 'TARGET_URL_INVALID',
            message: 'Destination not allowed',
          },
        ],
      },
      check: {
        kind: 'simulation',
        status: 'failed',
        fingerprint: 'fp-fail',
        checkedAt: '2026-12-20T05:10:00Z',
        summary: 'Destination not allowed',
        errors: [{ path: 'targetUrl', code: 'TARGET_URL_INVALID', message: 'Destination not allowed' }],
      },
      declaration: {
        kind: 'simulation',
        target: 'saved',
        stepsRun: ['validation'],
        stubbed: ['http requests'],
        omitted: ['sending the delivery', 'delivery logs'],
        networkEffects: 'none',
      },
    } as any);

    renderRoute('/integrations/new?guided=1');
    fireEvent.click(await screen.findByRole('button', { name: 'orders.created' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(await screen.findByRole('textbox', { name: /Destination URL/ }), {
      target: { value: 'https://receiver.example.test/hook' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Simulate saved steps (no live request)' }));

    expect(await screen.findByText(/Failing step:/i)).toBeInTheDocument();
    expect(screen.getByText(/Reason:/i)).toBeInTheDocument();
    expect(screen.getByText(/How to fix:/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Destination not allowed/i).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('button', { name: 'Activate' })).toHaveAttribute('aria-disabled', 'true');
    expect(enableIntegration).not.toHaveBeenCalled();
  });

  it('reloads a persisted draft from the server when returning via ?draftId=', async () => {
    renderRoute('/integrations/new?guided=1&draftId=draft-int-1');
    await waitFor(() => expect(getIntegrationById).toHaveBeenCalledWith('draft-int-1'));
    await waitFor(() => expect(getIntegrationDraft).toHaveBeenCalledWith('draft-int-1'));
    expect(await screen.findByLabelText('Live summary')).toHaveTextContent(/orders\.created/i);
    fireEvent.click(screen.getByRole('button', { name: /2\.\s*Send it here/i }));
    expect(screen.getByRole('textbox', { name: /Destination URL/ })).toHaveValue('https://saved.example.test/hook');
  });
});
