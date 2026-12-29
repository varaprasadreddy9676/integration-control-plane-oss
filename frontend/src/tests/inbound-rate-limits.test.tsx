import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '@/components/common/controls';

vi.mock('../app/theme-provider', () => ({ useThemeMode: () => ({ mode: 'light' }) }));
vi.mock('../utils/auth-storage', () => ({ getAuthUser: () => ({ role: 'ORG_ADMIN' }) }));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ORG_ADMIN' } }) }));

vi.mock('@monaco-editor/react', () => ({
  default: () => <div data-testid="monaco-editor" />,
}));

vi.mock('../components/common/PageHeader', () => ({
  PageHeader: ({ title, actions, titleSuffix }: React.ComponentProps<typeof import("../components/common/PageHeader").PageHeader>) => <div>{title}{titleSuffix}{actions}</div>,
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
    spacing: {
      1: '4px',
      2: '8px',
      3: '12px',
      4: '16px',
      5: '20px',
      6: '24px',
      8: '32px',
    },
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
    text: { secondary: '#666' },
  },
}));

const mockApi = {
  getInboundIntegration: vi.fn(),
  getInboundIntegrationCredentials: vi.fn(),
  getApiBaseUrl: () => 'http://localhost:4000/api/v1',
  createInboundIntegration: vi.fn(),
  updateInboundIntegration: vi.fn(),
  getUIConfig: vi.fn(),
  testInboundRuntime: vi.fn(),
  listSenderProfiles: vi.fn(),
  getIntegrationDraft: vi.fn(),
  saveIntegrationDraft: vi.fn(),
  discardIntegrationDraft: vi.fn(),
  simulateIntegrationDraft: vi.fn(),
  getIntegrationDraftReview: vi.fn(),
  publishIntegrationDraft: vi.fn(),
  rebaseIntegrationDraft: vi.fn(),
};

vi.mock('../services/api', () => mockApi);

describe('Inbound Integration Rate Limits Form', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getUIConfig.mockResolvedValue({});
    mockApi.updateInboundIntegration.mockResolvedValue({ success: true });
    mockApi.listSenderProfiles.mockResolvedValue([]);
    mockApi.getIntegrationDraft.mockResolvedValue({ integrationId: '507f1f77bcf86cd799439011', liveRevision: 1, liveUpdatedAt: null, draft: null });
    mockApi.saveIntegrationDraft.mockResolvedValue({ conflict: false, draft: { id: 'd1', version: 1, baseRevision: 1, staleBase: false, patch: {}, clearedPaths: [], clearedSecrets: [], replacedSecrets: [], changedFields: [], changeKind: 'none', requiresSimulation: false, checkStatus: 'not_required', lastCheck: null } });
    mockApi.simulateIntegrationDraft.mockResolvedValue({ passed: true, status: 'passed', fingerprint: 'fp1', check: { kind: 'simulation', status: 'passed', fingerprint: 'fp1', checkedAt: '', summary: 'ok', errors: [] }, declaration: { kind: 'simulation', target: null, stepsRun: [], stubbed: [], omitted: [], networkEffects: 'none' } });
    mockApi.publishIntegrationDraft.mockResolvedValue({ conflict: false, published: true, revision: 2, integration: {} });
  });

  it('persists and round-trips rateLimits from edit form to update payload', async () => {
    mockApi.getInboundIntegration.mockResolvedValue({
      _id: '507f1f77bcf86cd799439011',
      name: 'Lab Inbound',
      type: 'lab-results',
      orgId: 84,
      inboundAuthType: 'NONE',
      inboundAuthConfig: {},
      targetUrl: 'https://hims.example.com/labs',
      httpMethod: 'POST',
      timeout: 10000,
      retryCount: 3,
      contentType: 'application/json',
      streamResponse: false,
      requestTransformation: { mode: 'SCRIPT', script: '' },
      responseTransformation: { mode: 'SCRIPT', script: '' },
      rateLimits: {
        enabled: true,
        maxRequests: 77,
        windowSeconds: 90,
      },
    });

    const { InboundIntegrationDetailRoute } = await import(
      '../features/inbound-integrations/routes/InboundIntegrationDetailRoute'
    );

    const qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    });

    render(
      <QueryClientProvider client={qc}>
        <App>
          <MemoryRouter initialEntries={['/inbound-integrations/507f1f77bcf86cd799439011']}>
            <Routes>
              <Route path="/inbound-integrations/:id" element={<InboundIntegrationDetailRoute />} />
            </Routes>
          </MemoryRouter>
        </App>
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await waitFor(() => {
      expect(screen.getByText('Save changes')).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByDisplayValue('Lab Inbound')).toBeInTheDocument();
    });

    HTMLDialogElement.prototype.showModal ??= function showModal() {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function close() {
      this.removeAttribute('open');
    };
    fireEvent.change(screen.getByDisplayValue('Lab Inbound'), { target: { value: 'Updated' } });
    const saveChanges = screen.getByRole('button', { name: 'Save changes' });
    await waitFor(() => expect(saveChanges).not.toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(saveChanges);
    const publishBtn = await screen.findByRole('button', { name: 'Save' });
    fireEvent.click(publishBtn);

    await waitFor(() => {
      expect(mockApi.saveIntegrationDraft).toHaveBeenCalledTimes(1);
    });
    expect(mockApi.updateInboundIntegration).not.toHaveBeenCalled();

    const { applyServerDraftToIntegration } = await import(
      '../features/integrations/routes/integrationDetail/utils/draftDelta'
    );
    const savedChanges = mockApi.saveIntegrationDraft.mock.calls[0][1].changes;
    const baseRecord = await mockApi.getInboundIntegration.mock.results[0].value;
    const merged = applyServerDraftToIntegration(baseRecord, { patch: savedChanges }) as any;
    expect(merged.rateLimits).toEqual({
      enabled: true,
      maxRequests: 77,
      windowSeconds: 90,
    });
  }, 15000);
});
