import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '@/components/common/LegacyAntdControls';
import { ThemeProvider } from '../app/theme-provider';
import { StageQuickRun } from '../features/stages/components/delivery-tab/StageQuickRun';
import { testDelivery } from '../services/stages-api';
import type { StageConfig } from '../services/stages-api';

vi.mock('../services/stages-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/stages-api')>();
  return { ...actual, testDelivery: vi.fn() };
});

const stage: StageConfig = {
  id: 'build',
  name: 'Build the request',
  hook: 'before_send',
  runner: { type: 'script', config: { code: 'return { status: "OK" }' } },
};

const record = {
  runId: 'run-1',
  deliveryId: null,
  stage: { id: 'build', name: 'Build the request', hook: 'before_send' as const, runner: 'script' },
  seq: 1,
  executionAttempt: 1,
  at: '2026-11-27T10:00:00.000Z',
  durationMs: 12,
  outcome: 'ok' as const,
  status: 'ACCEPTED',
  done: false,
  calls: [
    {
      id: 1,
      method: 'POST',
      url: 'https://partner.example/send',
      statusCode: 200,
      requestHeaders: { 'content-type': 'application/json' },
      requestBody: { id: 7 },
      responseBody: { ok: true },
      durationMs: 40,
    },
  ],
  logs: [{ level: 'info', at: '2026-11-27T10:00:00.010Z', message: 'built the payload' }],
  result: { status: 'ACCEPTED', data: { id: 7 } },
};

const renderRun = (extra: Record<string, unknown> = {}) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <App>
          <StageQuickRun integrationId="int-1" stage={stage} {...extra} />
        </App>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe('StageQuickRun', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('runs the saved step through the delivery dry run and shows the record', async () => {
    vi.mocked(testDelivery).mockResolvedValue({
      dryRun: true,
      records: [record],
      outcome: 'ok',
      status: 'ACCEPTED',
      durationMs: 12,
    });

    renderRun();
    fireEvent.click(screen.getByRole('button', { name: /Run/i }));

    await waitFor(() => expect(testDelivery).toHaveBeenCalled());
    expect(vi.mocked(testDelivery).mock.calls[0][0]).toEqual({
      integrationId: 'int-1',
      stageIds: ['build'],
      sample: { event: {} },
    });

    expect(await screen.findByText('ACCEPTED')).toBeInTheDocument();
    expect(screen.getByText(/curl -X POST "https:\/\/partner.example\/send"/)).toBeInTheDocument();
    expect(screen.getByText('built the payload')).toBeInTheDocument();
    expect(screen.getByText(/"ok": true/)).toBeInTheDocument();
  });

  it('says why the step could not run', async () => {
    vi.mocked(testDelivery).mockRejectedValue(new Error('The step is not valid'));

    renderRun();
    fireEvent.click(screen.getByRole('button', { name: /Run/i }));

    expect(await screen.findByText(/The step is not valid/)).toBeInTheDocument();
  });

  it('sends the sample event it was given', async () => {
    vi.mocked(testDelivery).mockResolvedValue({ dryRun: true, records: [], outcome: 'ok', status: null, durationMs: 1 });

    renderRun({ sample: { patientId: 'P-1' } });
    fireEvent.click(screen.getByRole('button', { name: /Run/i }));

    await waitFor(() => expect(testDelivery).toHaveBeenCalled());
    expect(vi.mocked(testDelivery).mock.calls[0][0]).toEqual(
      expect.objectContaining({ sample: { event: { patientId: 'P-1' } } })
    );
  });

  it('renders nothing for an unsaved integration', () => {
    renderRun({ integrationId: undefined });
    expect(screen.queryByRole('button', { name: /Run/i })).not.toBeInTheDocument();
  });
});
