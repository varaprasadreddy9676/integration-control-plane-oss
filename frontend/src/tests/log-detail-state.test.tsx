import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';
import { LogDetailRoute } from '../features/logs/routes/LogDetailRoute';

const { getLogByIdMock, authUser } = vi.hoisted(() => ({
  getLogByIdMock: vi.fn(),
  authUser: { role: 'ORG_ADMIN' as string },
}));

vi.mock('../utils/auth-storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/auth-storage')>()),
  getAuthUser: () => authUser,
}));

vi.mock('../services/api', () => ({
  getLogById: getLogByIdMock,
  retryLog: vi.fn(),
  getApiBaseUrl: vi.fn(() => 'https://gateway.test'),
}));

vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 33 }) }));
vi.mock('../components/common/PageHeader', () => ({
  PageHeader: ({ title, breadcrumb }: { title: string; breadcrumb?: Array<{ label: string }> }) => (
    <>
      <nav aria-label="Breadcrumb">{breadcrumb?.map((item, index) => <span key={index}>{item.label}</span>)}</nav>
      <h1>{title}</h1>
    </>
  ),
}));

const renderRoute = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/logs/record-1?orgId=33']}>
          <Routes>
            <Route path="/logs/:id" element={<LogDetailRoute />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
};

describe('LogDetailRoute states', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authUser.role = 'ORG_ADMIN';
  });

  it('shows a retryable error instead of leaving skeletons indefinitely', async () => {
    getLogByIdMock.mockRejectedValueOnce(new Error('network unavailable')).mockResolvedValueOnce(null);
    renderRoute();

    fireEvent.click(await screen.findByRole('button', { name: /Retry/ }));

    expect(await screen.findByRole('heading', { name: 'Delivery not found' })).toBeInTheDocument();
    expect(getLogByIdMock).toHaveBeenCalledTimes(2);
  });

  it('uses a human breadcrumb and shared delivery/HTTP status semantics', async () => {
    getLogByIdMock.mockResolvedValueOnce({
      id: 'record-1',
      integrationConfigId: 'integration-1',
      integrationName: 'Appointment Created to Scheduling',
      eventType: 'APPOINTMENT_CREATED',
      direction: 'OUTBOUND',
      status: 'SUCCESS',
      responseStatus: 202,
      responseTimeMs: 184,
      attemptCount: 1,
      createdAt: '2026-11-22T10:00:00.000Z',
      requestPayload: { appointmentId: 'apt-1' },
    });

    const { container } = renderRoute();

    await screen.findAllByText('Appointment Created to Scheduling');
    const breadcrumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(breadcrumb).getByText('Appointment Created to Scheduling')).toBeInTheDocument();
    expect(breadcrumb).not.toHaveTextContent('record-1');
    expect(await screen.findByText('Delivered')).toBeInTheDocument();
    expect(screen.getAllByText('202').every((node) => node.tagName === 'CODE')).toBe(true);
  });

  it('uses a single description column at phone widths', async () => {
    getLogByIdMock.mockResolvedValueOnce({
      id: 'record-1',
      integrationConfigId: 'integration-1',
      integrationName: 'Appointment Created to Scheduling',
      eventType: 'APPOINTMENT_CREATED',
      direction: 'OUTBOUND',
      status: 'SUCCESS',
      responseStatus: 202,
      responseTimeMs: 184,
      attemptCount: 1,
      createdAt: '2026-11-22T10:00:00.000Z',
      requestPayload: { appointmentId: 'apt-1' },
    });
    const media = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query.includes('max-width: 575px'),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }));

    renderRoute();

    expect((await screen.findAllByText('Appointment Created to Scheduling')).length).toBeGreaterThan(0);
    const integrationLabel = screen.getByText('Integration');
    // Unbordered descriptions render one cell per column: a single column at
    // phone width means one cell in the row.
    expect(integrationLabel.closest('tr')?.children).toHaveLength(1);
    media.mockRestore();
  });

  it('keeps the overview to two description columns at desktop breakpoints', async () => {
    getLogByIdMock.mockResolvedValueOnce({
      id: 'record-1',
      integrationConfigId: 'integration-1',
      integrationName: 'Appointment Created to Scheduling',
      eventType: 'APPOINTMENT_CREATED',
      direction: 'OUTBOUND',
      status: 'SUCCESS',
      responseStatus: 202,
      responseTimeMs: 184,
      attemptCount: 1,
      createdAt: '2026-11-22T10:00:00.000Z',
      requestPayload: { appointmentId: 'apt-1' },
    });
    const media = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query.includes('min-width'),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }));

    renderRoute();

    expect((await screen.findAllByText('Appointment Created to Scheduling')).length).toBeGreaterThan(0);
    const integrationLabel = screen.getByText('Integration');
    // Two columns at desktop: two label/value cells per row.
    expect(integrationLabel.closest('tr')?.children).toHaveLength(2);
    media.mockRestore();
  });

  it('draws one timeline dot for each delivery attempt', async () => {
    const attempt = (attemptNumber: number, status: string) => ({
      attemptNumber,
      status,
      attemptedAt: `2026-11-22T10:0${attemptNumber}:00.000Z`,
      responseStatus: status === 'SUCCESS' ? 200 : 503,
      responseTimeMs: 100,
    });
    getLogByIdMock.mockResolvedValueOnce({
      id: 'record-1',
      integrationName: 'Appointment Created to Scheduling',
      eventType: 'APPOINTMENT_CREATED',
      direction: 'OUTBOUND',
      status: 'SUCCESS',
      responseStatus: 200,
      attemptCount: 2,
      createdAt: '2026-11-22T10:00:00.000Z',
      requestPayload: { appointmentId: 'apt-1' },
      retryAttempts: [attempt(1, 'FAILED'), attempt(2, 'SUCCESS')],
    });

    renderRoute();

    const list = (await screen.findByText('Attempt 1', { selector: 'ol *' })).closest('ol') as HTMLElement;
    expect(list.querySelectorAll('li')).toHaveLength(2);
    expect([...list.querySelectorAll('.ui-timeline-item-head')].map((dot) => dot.getAttribute('data-tone'))).toEqual(['red', 'green']);
  });

  it('starts a failed delivery with the reason in plain words and the next steps', async () => {
    getLogByIdMock.mockResolvedValue({
      id: 'record-1', integrationConfigId: 'integration-1', integrationName: 'Orders to billing', eventType: 'ORDER_PLACED',
      direction: 'OUTBOUND', status: 'FAILED', responseStatus: 401, responseTimeMs: 90, attemptCount: 3, errorMessage: 'Partner returned 401',
      createdAt: '2026-11-22T10:00:00.000Z', requestPayload: { orderId: 'o-1' }, targetUrl: 'https://billing.example.test/orders',
    });
    const { container } = renderRoute();

    const notice = await screen.findByRole('region', { name: 'Why this delivery failed' });
    expect(within(notice).getByText('Refused: sign-in failed (401)')).toBeInTheDocument();
    expect(within(notice).getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(within(notice).getByRole('link', { name: 'Check the sign-in details' })).toHaveAttribute('href', expect.stringContaining('tab=whatHappens'));
    expect(within(notice).getByRole('link', { name: 'Open the integration' })).toBeInTheDocument();

    // Did it arrive, where did it go, what was sent, what came back.
    const text = container.textContent ?? '';
    const order = ['Refused: sign-in failed', 'Status', 'Sent to', 'What was sent', 'What came back', 'Delivery trace'].map((words) => text.indexOf(words));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);
    expect(text).toContain('Outbound');
    expect(text).not.toContain('OUTBOUND');
  });

  it('does not offer a retry that this page refuses, and says why', async () => {
    getLogByIdMock.mockResolvedValue({
      id: 'record-1', integrationName: 'Orders to billing', eventType: 'ORDER_PLACED', direction: 'OUTBOUND', status: 'FAILED', responseStatus: 503,
      attemptCount: 1, createdAt: '2026-11-22T10:00:00.000Z', originalPayload: { phone: '[REDACTED]' },
    });
    renderRoute();
    const notice = await screen.findByRole('region', { name: 'Why this delivery failed' });
    expect(notice).toHaveTextContent('Some values in this delivery are hidden for security');
    expect(within(notice).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('offers a retry although the sign-in header is shown hidden: a retry signs in again', async () => {
    getLogByIdMock.mockResolvedValue({
      id: 'record-1', integrationName: 'Orders to billing', eventType: 'ORDER_PLACED', direction: 'OUTBOUND', status: 'FAILED', responseStatus: 503,
      attemptCount: 1, createdAt: '2026-11-22T10:00:00.000Z', originalPayload: { order: 1 }, requestHeaders: { Authorization: '[REDACTED]' },
    });
    renderRoute();
    const notice = await screen.findByRole('region', { name: 'Why this delivery failed' });
    expect(within(notice).getByRole('button', { name: 'Retry' })).toBeEnabled();
  });

  it('hides Retry and Edit payload for read-only roles', async () => {
    authUser.role = 'VIEWER';
    getLogByIdMock.mockResolvedValue({
      id: 'record-1', integrationName: 'Orders to billing', eventType: 'ORDER_PLACED', direction: 'OUTBOUND', status: 'FAILED', responseStatus: 503,
      attemptCount: 1, createdAt: '2026-11-22T10:00:00.000Z', originalPayload: { order: 1 },
    });
    renderRoute();
    const notice = await screen.findByRole('region', { name: 'Why this delivery failed' });
    expect(within(notice).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit payload' })).not.toBeInTheDocument();
  });
});
