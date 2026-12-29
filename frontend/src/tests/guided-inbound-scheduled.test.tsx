import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({
  createInboundIntegration: vi.fn(),
  createScheduledJob: vi.fn(),
  testDataSource: vi.fn(),
  getApiBaseUrl: vi.fn(() => 'https://gateway.example.test/api/v1'),
}));
vi.mock('../services/api', () => api);
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ADMIN' } }) }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 77 }) }));
vi.mock('../utils/clipboard', () => ({ copyTextToClipboard: vi.fn() }));

const renderGuide = (route: React.ReactNode, path: string) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{route}</MemoryRouter>
    </QueryClientProvider>
  );
};

describe('guided inbound and scheduled creation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.createInboundIntegration.mockResolvedValue({ id: 'inbound-1' });
    api.createScheduledJob.mockResolvedValue({ id: 'job-1' });
    api.testDataSource.mockResolvedValue({ success: true, recordsFetched: 2, sampleData: [{ id: 1 }, { id: 2 }] });
  });

  it('shows and copies the inbound caller URL, then posts a mapped bearer integration', async () => {
    const { InboundGuidedCreateRoute } = await import(
      '../features/inbound-integrations/routes/InboundGuidedCreateRoute'
    );
    renderGuide(<InboundGuidedCreateRoute />, '/inbound-integrations/new');
    expect(screen.getByRole('button', { name: 'Back' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument();
    expect(screen.getByText(/public\/integrations\/your-address\?orgId=77/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy URL' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(screen.getByPlaceholderText('For example, Order updates'), { target: { value: 'Order feed' } });
    fireEvent.change(screen.getByPlaceholderText('order-updates'), { target: { value: 'orders' } });
    expect(
      screen.getByText(/https:\/\/gateway\.example\.test\/api\/v1\/public\/integrations\/orders\?orgId=77/)
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Integration Type|HTTP Proxy \||Scheduled Pipeline|Runtime/);
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
    const auth = screen.getAllByRole('combobox')[0];
    fireEvent.mouseDown(auth);
    fireEvent.click(await screen.findByText('Bearer token'));
    fireEvent.change(screen.getByLabelText('Token'), { target: { value: 'demo-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByPlaceholderText('https://api.example.com/events'), {
      target: { value: 'https://sink.example.test/events' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add all fields' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.createInboundIntegration).toHaveBeenCalledTimes(1));
    expect(api.createInboundIntegration.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        name: 'Order feed',
        type: 'orders',
        isActive: false,
        inboundAuthType: 'BEARER',
        inboundAuthConfig: { token: 'demo-token' },
        targetUrl: 'https://sink.example.test/events',
        requestTransformation: expect.objectContaining({ script: expect.stringContaining('set("event"') }),
      })
    );
  });

  it('validates required fields on Next and builds caller example from chosen method and auth', async () => {
    const { InboundGuidedCreateRoute } = await import(
      '../features/inbound-integrations/routes/InboundGuidedCreateRoute'
    );
    renderGuide(<InboundGuidedCreateRoute />, '/inbound-integrations/new');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Enter a name.')).toBeInTheDocument();
    expect(screen.getByText('Enter an address.')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('For example, Order updates'), { target: { value: 'Patient lookup' } });
    fireEvent.change(screen.getByPlaceholderText('order-updates'), { target: { value: 'patient-lookup' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByPlaceholderText('https://api.example.com/events'), {
      target: { value: 'https://sink.example.test/lookup' },
    });
    // Switch HTTP method to GET
    fireEvent.mouseDown(screen.getAllByRole('combobox')[1]);
    fireEvent.click(await screen.findByText('GET'));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show caller example (no request sent)' }));
    const example = await screen.findByText(/curl -X GET/);
    expect(example.textContent).not.toContain('Authorization: Bearer');
    expect(example.textContent).not.toContain(" -d '");
  });

  it('posts the selected message channel and provider fields', async () => {
    const { InboundGuidedCreateRoute } = await import(
      '../features/inbound-integrations/routes/InboundGuidedCreateRoute'
    );
    renderGuide(<InboundGuidedCreateRoute />, '/inbound-integrations/new');
    fireEvent.change(screen.getByPlaceholderText('For example, Order updates'), { target: { value: 'Email alerts' } });
    fireEvent.change(screen.getByPlaceholderText('order-updates'), { target: { value: 'email-alerts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.mouseDown(screen.getAllByRole('combobox')[0]);
    fireEvent.click(await screen.findByText('Send a message'));
    fireEvent.change(screen.getByLabelText('Mail server'), { target: { value: 'mail.example.test' } });
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '587' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'sender' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } });
    fireEvent.change(screen.getByLabelText('From email'), { target: { value: 'sender@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.createInboundIntegration).toHaveBeenCalledTimes(1));
    expect(api.createInboundIntegration.mock.calls[0][0].actions[0]).toEqual(
      expect.objectContaining({
        kind: 'COMMUNICATION',
        communicationConfig: expect.objectContaining({
          channel: 'EMAIL',
          provider: 'SMTP',
          smtp: {
            host: 'mail.example.test',
            port: 587,
            username: 'sender',
            password: 'secret',
            fromEmail: 'sender@example.test',
          },
        }),
      })
    );
  });

  it('keeps the page and what was typed when headers or the cron expression are half typed', async () => {
    const { ScheduledGuidedCreateRoute } = await import('../features/scheduled-jobs/routes/ScheduledGuidedCreateRoute');
    renderGuide(<ScheduledGuidedCreateRoute />, '/scheduled-jobs/new');
    fireEvent.change(screen.getByPlaceholderText('Name this job'), { target: { value: 'Daily export' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    const headers = screen.getByLabelText(/^Headers \(JSON\)/);
    fireEvent.change(headers, { target: { value: '{"X-Key": ' } });
    expect(screen.getByText(/This is not complete JSON yet/)).toBeInTheDocument();
    expect(headers).toHaveValue('{"X-Key": ');
    expect(screen.getByRole('button', { name: 'Next' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(headers, { target: { value: '{"X-Key": "1"}' } });
    expect(screen.getByRole('button', { name: 'Next' })).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByPlaceholderText('Name this job')).toHaveValue('Daily export');
    expect(screen.getByText('Time zone')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /Time ?zone/ })).toBeNull();
  });

  it('previews a daily 09:00 run, tests API rows, maps them and creates a scheduled job', async () => {
    const { ScheduledGuidedCreateRoute } = await import('../features/scheduled-jobs/routes/ScheduledGuidedCreateRoute');
    renderGuide(<ScheduledGuidedCreateRoute />, '/scheduled-jobs/new');
    fireEvent.change(screen.getByPlaceholderText('Name this job'), { target: { value: 'Daily export' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '09:00' } });
    expect(screen.getByText(/Next 3 runs/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByPlaceholderText('https://api.example.com/data'), {
      target: { value: 'https://source.example.test/rows' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Preview query and transform' }));
    await waitFor(() => expect(api.testDataSource).toHaveBeenCalled());
    expect(await screen.findByText(/2 sample rows available/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByPlaceholderText('https://api.example.com/results'), {
      target: { value: 'https://sink.example.test/results' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add all fields' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.createScheduledJob).toHaveBeenCalledTimes(1));
    expect(api.createScheduledJob.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        name: 'Daily export',
        isActive: false,
        schedule: expect.objectContaining({ type: 'CRON', expression: '0 9 * * *' }),
        dataSource: expect.objectContaining({ type: 'API', url: 'https://source.example.test/rows' }),
        targetUrl: 'https://sink.example.test/results',
        transformation: expect.objectContaining({ script: expect.stringContaining('set("id"') }),
      })
    );
  });
});
