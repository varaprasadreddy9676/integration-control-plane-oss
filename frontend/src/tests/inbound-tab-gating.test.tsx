import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '@/components/common/controls';

vi.mock('../design-system/delight', () => ({ celebrateActivation: vi.fn() }));
vi.mock('../app/theme-provider', () => ({ useThemeMode: () => ({ mode: 'light' }) }));

vi.mock('@monaco-editor/react', () => ({
  default: () => <div data-testid="monaco-editor" />,
}));

vi.mock('../components/common/PageHeader', () => ({
  PageHeader: ({
    title,
    actions,
    titleSuffix,
  }: React.ComponentProps<typeof import('../components/common/PageHeader').PageHeader>) => (
    <div>
      {title}
      {titleSuffix}
      {actions}
    </div>
  ),
}));

vi.mock('../utils/navigation', () => ({
  useNavigateWithParams: () => vi.fn(),
}));

vi.mock('../app/tenant-context', () => ({
  useTenant: () => ({
    orgId: 84,
    tenant: { orgId: 84, name: 'Test Org' },
    isLoading: false,
    error: null,
    setManualOrgId: vi.fn(),
    clearOrgId: vi.fn(),
  }),
}));

vi.mock('../design-system/utils', () => ({
  editorFontSize: () => 14,
  spacingToNumber: (value: string | number) => {
    if (typeof value === 'number') return value;
    const parsed = parseInt(String(value), 10);
    return Number.isNaN(parsed) ? 0 : parsed;
  },
  withAlpha: (hex: string, alpha: number) => `rgba(${hex}, ${alpha})`,
  useDesignTokens: () => ({
    spacing: { 1: '4px', 2: '8px', 3: '12px', 4: '16px', 5: '20px', 6: '24px', 8: '32px' },
  }),
  cssVar: {
    legacy: {
      primary: { 600: '#1677ff' },
      success: { 600: '#52c41a' },
      warning: { 600: '#faad14' },
      info: { 50: '#f0f5ff', 200: '#adc6ff', 600: '#1677ff', 700: '#0958d9' },
      neutral: { 900: '#111111' },
    },
    bg: { base: '#fff', surface: '#fff' },
    border: { default: '#eee' },
    primary: { 600: '#1677ff' },
    text: { secondary: '#666' },
    warning: { text: '#ad6800' },
    success: { text: '#237804' },
  },
}));

vi.mock('../utils/auth-storage', () => ({ getAuthUser: () => ({ role: 'ORG_ADMIN' }) }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ORG_ADMIN' } }) }));

const mockApi = {
  getLogs: vi.fn().mockResolvedValue({ data: [] }),
  getIntegrationDraft: vi.fn().mockResolvedValue({ liveRevision: 1, draft: null }),
  saveIntegrationDraft: vi.fn().mockResolvedValue({ draft: { version: 1 } }),
  publishIntegrationDraft: vi.fn().mockResolvedValue({ revision: 2 }),
  getInboundIntegration: vi.fn(),
  getInboundIntegrationCredentials: vi.fn(),
  getApiBaseUrl: () => 'http://localhost:4000/api/v1',
  createInboundIntegration: vi.fn(),
  updateInboundIntegration: vi.fn(),
  getUIConfig: vi.fn(),
  testInboundIntegration: vi.fn(),
  listSenderProfiles: vi.fn(),
};

vi.mock('../services/api', () => mockApi);

describe('Inbound Integration edit — tab gating on an already-complete record', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal ??= function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function () {
      this.removeAttribute('open');
    };
    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.updateInboundIntegration.mockImplementation(async (_, next) =>
      mockApi.getInboundIntegration.mockResolvedValue(next)
    );
    mockApi.listSenderProfiles.mockResolvedValue([]);
    mockApi.getInboundIntegration.mockResolvedValue({
      _id: '507f1f77bcf86cd799439011',
      name: 'PartnerHub - Link Records',
      type: 'partnerhub-link-records',
      orgId: 84,
      inboundAuthType: 'NONE',
      isActive: true,
      direction: 'INBOUND',
      outgoingAuthType: 'NONE',
      outgoingAuthConfig: {},
      customHeaders: {},
      maxInboundFileSizeMb: 50,
      requestPolicy: {
        rateLimit: { enabled: false, maxRequests: 100, windowSeconds: 60 },
        allowedIpCidrs: [],
        allowedBrowserOrigins: [],
      },
      rateLimits: { enabled: false, maxRequests: 100, windowSeconds: 60 },
      inboundAuthConfig: { secret: 'private-value' },
      targetUrl: 'https://api.partnerhub.example/api/abha/link-records',
      httpMethod: 'POST',
      timeout: 10000,
      retryCount: 2,
      contentType: 'application/json',
      streamResponse: false,
      requestTransformation: { mode: 'SCRIPT', script: 'return payload;' },
      responseTransformation: { mode: 'SCRIPT', script: 'return payload;' },
    });
  });

  async function openDetail() {
    const { InboundIntegrationDetailRoute } = await import(
      '../features/inbound-integrations/routes/InboundIntegrationDetailRoute'
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={qc}>
        <App>
          <MemoryRouter initialEntries={['/inbound-integrations/record']}>
            <Routes>
              <Route path="/inbound-integrations/:id" element={<InboundIntegrationDetailRoute />} />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );
    await screen.findByRole('button', { name: 'Edit' });
    return view;
  }

  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  async function editName() {
    await openDetail();
    click('Edit');
    expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(screen.getByDisplayValue('PartnerHub - Link Records'), { target: { value: 'Updated' } });
    click('Save changes');
    return screen.findByRole('button', { name: 'Save' });
  }

  it('opens in read view', async () => {
    await openDetail();
    expect(screen.queryByRole('textbox')).toBeNull();
    const record = await mockApi.getInboundIntegration.mock.results[0].value;
    expect(
      screen.getByText(`${mockApi.getApiBaseUrl()}/public/integrations/${record.type}?orgId=${record.orgId}`)
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible();
    expect(screen.queryByText('Recent runs')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Authentication/ }));
    expect(document.body).not.toHaveTextContent('private-value');
    expect(screen.getByText('Set')).toBeVisible();
  });

  it('only shows recent runs when the integration has data', async () => {
    mockApi.getLogs.mockResolvedValueOnce({
      data: [{ id: 'run', status: 'SUCCESS', createdAt: new Date().toISOString(), responseTimeMs: 52 }],
    });
    await openDetail();
    expect(await screen.findByText('Recent runs')).toBeVisible();
    expect(screen.getByText('52 ms')).toBeVisible();
    expect(mockApi.getLogs).toHaveBeenCalledExactlyOnceWith({ integrationId: 'record', limit: 5 });
  });

  it('detects a reverted edit and confirms discard only for unsaved changes', async () => {
    await openDetail();
    click('Edit');
    const field = screen.getByDisplayValue('PartnerHub - Link Records');
    fireEvent.change(field, { target: { value: 'Temporary' } });
    fireEvent.change(field, { target: { value: 'PartnerHub - Link Records' } });
    expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true');
    click('Cancel');
    click('Edit');
    fireEvent.change(screen.getByDisplayValue('PartnerHub - Link Records'), { target: { value: 'Temporary' } });
    click('Cancel');
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await screen.findByRole('button', { name: 'Edit' });
    click('Edit');
    expect(screen.getByDisplayValue('PartnerHub - Link Records')).toBeVisible();
  });

  it('turning off asks first and turning on does not', async () => {
    await openDetail();
    fireEvent.click(screen.getByLabelText(/Turn off PartnerHub/));
    expect(await screen.findByText('Callers will get an error until you turn it on again.')).toBeVisible();
    expect(mockApi.updateInboundIntegration).not.toHaveBeenCalled();
    click('Turn off');
    fireEvent.click(await screen.findByLabelText(/Turn on PartnerHub/));
    await waitFor(() => expect(mockApi.updateInboundIntegration).toHaveBeenCalledTimes(2));
    expect(mockApi.updateInboundIntegration.mock.calls.map((call) => call[1].isActive)).toEqual([false, true]);
    // Refetches latest record before saving each on/off toggle.
    expect(mockApi.getInboundIntegration.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('does not show Send test email for non-email communication integrations', async () => {
    const baseRecord = await mockApi.getInboundIntegration();
    mockApi.getInboundIntegration.mockResolvedValue({
      ...baseRecord,
      actions: [{ kind: 'COMMUNICATION', communicationConfig: { channel: 'SMS', provider: 'MSG91', msg91: { authKey: 'k', senderId: 'ABCDEF' } } }],
    });
    await openDetail();
    click('Test');
    expect(await screen.findByText('Copy curl')).toBeVisible();
    expect(screen.queryByText('Send test email')).not.toBeInTheDocument();
  });

  it('shows an error state with Try again when the inbound integration fails to load', async () => {
    mockApi.getInboundIntegration.mockRejectedValueOnce(new Error('Server error'));
    const { InboundIntegrationDetailRoute } = await import(
      '../features/inbound-integrations/routes/InboundIntegrationDetailRoute'
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <App>
          <MemoryRouter initialEntries={['/inbound-integrations/missing']}>
            <Routes>
              <Route path="/inbound-integrations/:id" element={<InboundIntegrationDetailRoute />} />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );
    expect(await screen.findByText('Could not load this inbound integration')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('save dialog lists changes', async () => {
    await editName();
    expect(screen.getByText(/take effect immediately/i)).toBeVisible();
    expect(screen.getByText('Name', { selector: 'li' })).toBeVisible();
    expect(mockApi.saveIntegrationDraft).not.toHaveBeenCalled();
    click('Keep editing');
    expect(screen.getByDisplayValue('Updated')).toBeVisible();
  });

  it('save payload is unchanged', async () => {
    fireEvent.click(await editName());
    await waitFor(() => expect(mockApi.publishIntegrationDraft).toHaveBeenCalledTimes(1));
    expect(mockApi.saveIntegrationDraft).toHaveBeenCalledWith(
      'record',
      {
        changes: { name: 'Updated' },
        clearedSecrets: [],
        expectedBaseRevision: 1,
        expectedDraftVersion: undefined,
      },
      'inbound'
    );
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeVisible();
  });

  it('reports only what the person changed when an older record lacks some settings', async () => {
    const { requestPolicy: _policy, rateLimits: _limits, customHeaders: _headers, streamResponse: _stream, ...older } =
      await mockApi.getInboundIntegration();
    mockApi.getInboundIntegration.mockResolvedValue({ ...older, retryCount: 0 });
    fireEvent.click(await editName());
    await waitFor(() => expect(mockApi.saveIntegrationDraft).toHaveBeenCalledTimes(1));
    expect(mockApi.saveIntegrationDraft.mock.calls[0][1].changes).toEqual({ name: 'Updated' });
  });

  it('editing an integration that is off leaves it off', async () => {
    const record = await mockApi.getInboundIntegration();
    mockApi.getInboundIntegration.mockResolvedValue({ ...record, isActive: false });
    fireEvent.click(await editName());
    await waitFor(() => expect(mockApi.publishIntegrationDraft).toHaveBeenCalledTimes(1));
    expect(mockApi.saveIntegrationDraft.mock.calls[0][1].changes).toEqual({ name: 'Updated' });
  });

  it('keeps all edit tabs available on a complete record and wraps the save actions', async () => {
    const { container } = await openDetail();
    click('Edit');
    expect(container.querySelectorAll('[role="tab"][aria-disabled="true"]')).toHaveLength(0);
    expect(screen.queryByRole('tab', { name: /Review/ })).toBeNull();
    const bar = screen.getByRole('button', { name: 'Save changes' }).closest('.configuration-action-bar');
    expect(bar).toContainElement(screen.getByRole('button', { name: 'Cancel' }));
    expect(container.querySelector('.integration-tab-content')?.parentElement).not.toHaveClass('ui-card');
  });

  it('keeps visited configuration panels mounted and exposes tab-panel relationships', async () => {
    const { container } = await openDetail();
    click('Edit');
    const tabList = screen.getByRole('tablist', { name: 'Inbound integration configuration' });
    const policyTab = screen.getByRole('tab', { name: /Request Policy/ });
    const authTab = screen.getByRole('tab', { name: /Authentication/ });
    const policyPanelId = policyTab.getAttribute('aria-controls');
    expect(policyPanelId).toBeTruthy();

    fireEvent.click(policyTab);
    expect(policyTab).toHaveAttribute('aria-selected', 'true');
    expect(container.querySelector(`#${policyPanelId}`)).toBeVisible();
    fireEvent.click(authTab);

    expect(authTab).toHaveAttribute('aria-selected', 'true');
    expect(container.querySelector(`#${policyPanelId}`)).not.toBeVisible();
    expect(container.querySelector(`#${policyPanelId} .integration-tab-content`)).not.toBeNull();
    expect(tabList.querySelectorAll('[role="tab"]')).toHaveLength(6);
  });
});
