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

describe('EasyCreateRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.role = 'ADMIN';
    vi.mocked(getAllEventTypes).mockResolvedValue([
      { eventType: 'orders.created', label: 'Orders created', samplePayload: sample.sampleEvent.payload } as any,
    ]);
    vi.mocked(getIntegrations).mockResolvedValue([{ id: 'old', name: 'Old hook', eventType: 'payment.failed' }] as any);
    vi.mocked(getEventAudit).mockResolvedValue({
      events: [{ eventType: 'shipment.sent', payload: { shipmentId: 'shp-1' } } as any],
      total: 1,
      pages: 1,
      page: 1,
    });
    vi.mocked(getGalleryExamples).mockResolvedValue({ examples: [sample] });
    vi.mocked(getTemplates).mockResolvedValue([
      {
        id: 'template-1',
        name: 'Webhook starter',
        eventType: 'orders.created',
        targetUrl: 'https://template.example.test',
      },
    ]);
    vi.mocked(createIntegration).mockImplementation(async (payload: any) => ({ ...payload, id: 'new-id', liveRevision: 1 }) as any);
    vi.mocked(saveIntegrationDraft).mockResolvedValue({
      conflict: false,
      draft: {
        id: 'd-1',
        integrationId: 'new-id',
        version: 1,
        baseRevision: 1,
        staleBase: false,
        changedFields: [],
        checkStatus: 'untested',
        lastCheck: null,
        patch: {},
        clearedSecrets: [],
        replacedSecrets: [],
      } as any,
    });
    vi.mocked(duplicateIntegration).mockResolvedValue({ id: 'dup-1', isActive: false } as any);
    vi.mocked(simulateIntegrationDraft).mockResolvedValue({
      passed: true,
      status: 'passed',
      check: { status: 'passed', summary: 'ok', errors: [] },
      declaration: { kind: 'simulation', target: 'saved', stepsRun: ['validation'], stubbed: [], omitted: [], networkEffects: 'none' },
    } as any);
    vi.mocked(publishIntegrationDraft).mockResolvedValue({ conflict: false, published: true, revision: 2, integration: { id: 'new-id' } } as any);
    vi.mocked(enableIntegration).mockResolvedValue({ isActive: true } as any);
    vi.mocked(getIntegrationById).mockResolvedValue({ id: 'new-id', isActive: false, liveRevision: 1 } as any);
    vi.mocked(getIntegrationDraft).mockResolvedValue({ integrationId: 'new-id', liveRevision: 1, liveUpdatedAt: null, draft: null });
    vi.mocked(getEventAuditById).mockResolvedValue({ eventId: 'evt-1', payload: {} } as any);
    vi.mocked(testDraftIntegration).mockResolvedValue({
      status: 'success',
      responseStatus: 200,
      responseTimeMs: 17,
      responseBody: 'ok',
    } as any);
    vi.mocked(createEventType).mockResolvedValue({ success: true, eventType: 'new.event', message: 'created' });
  });

  it('offers example, template, blank and full form routes', async () => {
    renderRoute();
    expect(await screen.findByRole('heading', { name: 'What starts this?' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Event Rule|INCLUDE_CHILDREN|Entity Scope/);
    fireEvent.click(await screen.findByRole('button', { name: 'Sample webhook' }));
    expect(await screen.findByRole('heading', { name: 'When this happens' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('example=sample');
  });

  it('opens the template, blank guided flow and expert form choices', async () => {
    renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Webhook starter' }));
    expect(screen.getByTestId('location')).toHaveTextContent('template=template-1');
  });

  it('opens guided setup from the blank choice', async () => {
    renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Guided setup' }));
    expect(screen.getByTestId('location')).toHaveTextContent('?guided=1');
  });

  it('opens the full form from the chooser link', async () => {
    const onOpenFullForm = vi.fn();
    renderRoute('/integrations/new', onOpenFullForm);
    fireEvent.click(await screen.findByRole('button', { name: 'Open the full form' }));
    expect(onOpenFullForm).toHaveBeenCalledOnce();
  });

  it('skips the chooser for event deep links and includes catalog, existing and recent event types', async () => {
    renderRoute('/integrations/new?eventType=orders.created');
    expect(await screen.findByRole('heading', { name: 'When this happens' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'What starts this?' })).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'payment.failed' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'shipment.sent' })).toBeInTheDocument();
  });

  it('keeps values when navigating back and shows validation errors', async () => {
    renderRoute('/integrations/new?guided=1');
    await screen.findByRole('heading', { name: 'When this happens' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Choose an event type or enter a new name.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'orders.created' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    const url = await screen.findByRole('textbox', { name: /Destination URL/ });
    fireEvent.change(url, { target: { value: 'https://receiver.example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('textbox', { name: /Destination URL/ })).toHaveValue(
      'https://receiver.example.test'
    );
  });

  it('maps fields, previews JSON, sends an explicit live test and creates the integration inactive', async () => {
    renderRoute('/integrations/new?guided=1');
    fireEvent.click(await screen.findByRole('button', { name: 'orders.created' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(await screen.findByRole('textbox', { name: /Destination URL/ }), {
      target: { value: 'https://receiver.example.test' },
    });
    fireEvent.change(screen.getByLabelText('Authentication'), { target: { value: 'BEARER' } });
    fireEvent.change(screen.getByLabelText('Bearer token'), { target: { value: 'test-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add all fields' }));
    fireEvent.change(screen.getAllByLabelText('Output name')[0], { target: { value: 'order.id' } });
    fireEvent.change(screen.getAllByLabelText('Helper')[1], { target: { value: 'uppercase' } });
    expect(screen.getByText(/"order"/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Send live test/ }));
    expect(await screen.findByRole('heading', { name: 'Live test result' })).toBeInTheDocument();
    await waitFor(() =>
      expect(testDraftIntegration).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'orders.created', targetUrl: 'https://receiver.example.test', isActive: false }),
        sample.sampleEvent.payload
      )
    );
    // The test saves nothing: the only integration created is the one from "Create inactive" below.
    expect(createIntegration).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Create inactive' }));
    await waitFor(() => expect(createIntegration).toHaveBeenCalledTimes(1));
    const saved = vi.mocked(createIntegration).mock.calls.at(-1)?.[0] as any;
    expect(saved).toMatchObject({
      eventType: 'orders.created',
      targetUrl: 'https://receiver.example.test',
      outgoingAuthType: 'BEARER',
      outgoingAuthConfig: { token: 'test-token' },
      scope: 'ENTITY_ONLY',
      retryCount: 3,
      isActive: false,
    });
    expect(saved.transformation.mappingDefinition.rows).toHaveLength(3);
    expect(createEventType).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/integrations/new-id?created=1'));
  });

  it('adds a newly typed event to the event catalog when saving', async () => {
    renderRoute('/integrations/new?guided=1');
    fireEvent.change(await screen.findByLabelText('Or type a new event name'), { target: { value: 'invoice.issued' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(await screen.findByRole('textbox', { name: /Destination URL/ }), {
      target: { value: 'https://receiver.example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Create inactive' }));
    await waitFor(() =>
      expect(createEventType).toHaveBeenCalledWith({ eventType: 'invoice.issued', label: 'invoice.issued', fields: [] })
    );
  });

  it('disables Create inactive, Activate and test buttons for a read-only user', async () => {
    authState.role = 'VIEWER';
    renderRoute('/integrations/new?guided=1');
    fireEvent.click(await screen.findByRole('button', { name: 'orders.created' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(await screen.findByRole('textbox', { name: /Destination URL/ }), {
      target: { value: 'https://receiver.example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('button', { name: /^Send live test/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Simulate saved steps (no live request)' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('button', { name: 'Create inactive' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Activate' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(/read-only/i)).toBeInTheDocument();
  });
});

describe('test result summary', () => {
  it('says in plain words whether the test was delivered', async () => {
    const { summarizeTestResult } = await import('../features/integrations/routes/EasyCreateRoute');
    expect(summarizeTestResult(JSON.stringify({ status: 'success', responseStatus: 201, responseTimeMs: 12 }))).toBe(
      'Delivered: the destination answered 201 in less than 1 second.'
    );
    expect(
      summarizeTestResult(JSON.stringify({ status: 'failed', responseStatus: 500, responseTimeMs: 40, errorMessage: 'boom' }))
    ).toBe('Not delivered: the destination answered 500 in less than 1 second. boom');
  });
});
