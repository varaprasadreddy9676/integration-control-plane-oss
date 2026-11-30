import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '@/components/common/LegacyAntdControls';
import { ThemeProvider } from '../app/theme-provider';
import { DeliveryTrace } from '../features/logs/components/DeliveryTrace';
import { getDeliveryTrace } from '../services/api';
import type { DeliveryTrace as DeliveryTraceShape } from '../services/api';

vi.mock('../services/api', () => ({ getDeliveryTrace: vi.fn() }));

const trace: DeliveryTraceShape = {
  delivery: {
    id: 'log-1',
    traceId: 'trc-1',
    status: 'FAILED',
    integrationId: 'int-1',
    integrationName: 'Visit → Analytics',
    eventName: 'VISIT_COMPLETED',
    direction: 'OUTBOUND',
    triggerType: null,
    startedAt: '2026-11-27T10:00:00.000Z',
    durationMs: 3042,
    attemptCount: 2,
    responseStatus: 503,
    errorMessage: 'Remote service temporarily unavailable',
    errorCategory: null,
  },
  scheduling: {
    scheduledFor: '2026-11-28T10:00:00.000Z',
    scheduledAt: '2026-11-27T10:00:00.000Z',
    cancelledAt: null,
    movedAt: null,
    reason: null,
    triggerType: 'SCHEDULED',
  },
  attempts: [
    {
      attempt: 1,
      status: 'FAILED',
      startedAt: '2026-11-27T10:00:00.000Z',
      durationMs: 102,
      responseStatus: 503,
      errorMessage: 'Remote service temporarily unavailable',
      steps: [
        {
          runId: 'run-1',
          stepId: 'build',
          name: 'Build the request',
          hook: 'before_send',
          runner: 'script',
          effect: null,
          seq: 1,
          attempt: 1,
          executionAttempt: 1,
          isRetry: false,
          status: 'OK',
          outcome: 'ok',
          startedAt: '2026-11-27T10:00:00.000Z',
          durationMs: 8,
          reason: null,
          errorCode: null,
          error: null,
          result: { status: 'OK', done: false, data: { visitId: 'visit-1' } },
          kept: null,
          logs: [{ level: 'info', at: '2026-11-27T10:00:00.010Z', message: 'mapped 6 fields, dropped 2' }],
          logsOmitted: 0,
          calls: [],
          callsOmitted: 0,
        },
        {
          runId: 'run-2',
          stepId: 'send',
          name: 'Send request',
          hook: 'send',
          runner: 'http',
          effect: null,
          seq: 2,
          attempt: 1,
          executionAttempt: 2,
          isRetry: true,
          status: 'FAILED',
          outcome: 'error',
          startedAt: '2026-11-27T10:00:00.090Z',
          durationMs: 92,
          reason: null,
          errorCode: 'REMOTE_503',
          error: 'Remote service temporarily unavailable',
          result: null,
          kept: null,
          logs: [],
          logsOmitted: 0,
          calls: [
            {
              id: 1,
              at: '2026-11-27T10:00:00.090Z',
              method: 'POST',
              url: 'https://analytics.example.test/events',
              finalUrl: null,
              requestHeaders: { 'content-type': 'application/json', 'x-api-key': '••••' },
              requestBody: { visitId: 'visit-1' },
              requestBodyCut: null,
              statusCode: 503,
              responseHeaders: { 'content-type': 'application/json' },
              responseBody: { error: 'temporarily_unavailable' },
              responseBodyCut: null,
              durationMs: 92,
              error: null,
              redirects: null,
              bodiesOmitted: null,
            },
          ],
          callsOmitted: 0,
        },
      ],
    },
    {
      attempt: 2,
      status: 'SUCCESS',
      startedAt: '2026-11-27T10:02:00.000Z',
      durationMs: 88,
      responseStatus: 200,
      errorMessage: null,
      steps: [
        {
          runId: 'run-3',
          stepId: 'send',
          name: 'Send request',
          hook: 'send',
          runner: 'http',
          effect: null,
          seq: 1,
          attempt: 2,
          executionAttempt: 1,
          isRetry: false,
          status: 'OK',
          outcome: 'ok',
          startedAt: '2026-11-27T10:02:00.000Z',
          durationMs: 88,
          reason: null,
          errorCode: null,
          error: null,
          result: null,
          kept: null,
          logs: [],
          logsOmitted: 0,
          calls: [
            {
              id: 1,
              at: '2026-11-27T10:02:00.000Z',
              method: 'POST',
              url: 'https://analytics.example.test/events',
              finalUrl: null,
              requestHeaders: { 'content-type': 'application/json' },
              requestBody: { visitId: 'visit-1' },
              requestBodyCut: null,
              statusCode: 200,
              responseHeaders: null,
              responseBody: { accepted: true },
              responseBodyCut: null,
              durationMs: 88,
              error: null,
              redirects: null,
              bodiesOmitted: null,
            },
          ],
          callsOmitted: 0,
        },
      ],
    },
  ],
};

const renderTrace = (id = 'log-1') => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <App>
          <DeliveryTrace logId={id} />
        </App>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe('DeliveryTrace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows every attempt and step of a delivery', async () => {
    vi.mocked(getDeliveryTrace).mockResolvedValue(trace);
    renderTrace();

    expect(await screen.findByText('Attempt 1')).toBeInTheDocument();
    expect(screen.getByText('Attempt 2')).toBeInTheDocument();
    expect(screen.getByText('Attempt 2')).toBeInTheDocument();
    expect(screen.getByText('Build the request')).toBeInTheDocument();
    expect(screen.getAllByText('Send request').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('2 attempts')).toBeInTheDocument();
  });

  it('renders the call as a cURL, the response, and the script logs when a step is opened', async () => {
    vi.mocked(getDeliveryTrace).mockResolvedValue(trace);
    const { container } = renderTrace();

    await screen.findByText('Attempt 1');
    // The failed send opens by itself (it carries the error).
    const curl = container.querySelector('.dt-code')?.textContent || '';
    expect(curl).toContain('curl -X POST "https://analytics.example.test/events"');
    expect(curl).toContain('x-api-key: ••••');
    expect(screen.getByText(/temporarily_unavailable/)).toBeInTheDocument();

    // The build step's log line is inside its (closed) disclosure.
    const buildHead = screen.getByText('Build the request').closest('button') as HTMLButtonElement;
    expect(buildHead).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(buildHead);
    expect(screen.getByText(/mapped 6 fields, dropped 2/)).toBeInTheDocument();
  });

  it('shows the original size beside stored request and response truncation markers', async () => {
    const marker = { truncated: true, originalBytes: 5 * 1024 * 1024, sha256: 'a'.repeat(64), head: '{}', tail: '{}' };
    const markedTrace = {
      ...trace,
      attempts: trace.attempts.map((attempt) => ({
        ...attempt,
        steps: attempt.steps.map((step) => ({
          ...step,
          calls: step.calls.map((call) => ({ ...call, requestBody: marker, responseBody: marker })),
        })),
      })),
    };
    vi.mocked(getDeliveryTrace).mockResolvedValue(markedTrace);
    renderTrace();

    expect((await screen.findAllByText('Truncated, original 5 MB.')).length).toBeGreaterThanOrEqual(2);
  });

  it('marks a step that was retried', async () => {
    vi.mocked(getDeliveryTrace).mockResolvedValue(trace);
    renderTrace();

    await screen.findByText('Attempt 1');
    expect(screen.getByText('retry 2')).toBeInTheDocument();
  });

  it('shows the schedule of a delayed delivery', async () => {
    vi.mocked(getDeliveryTrace).mockResolvedValue(trace);
    renderTrace();

    await screen.findByText(/Scheduled delivery/);
    expect(screen.getByText(/Scheduled delivery/)).toBeInTheDocument();
    expect(screen.getByText(/For Nov 28, 2026/)).toBeInTheDocument();
  });

  it('explains an empty trace instead of showing nothing', async () => {
    vi.mocked(getDeliveryTrace).mockResolvedValue({ ...trace, attempts: [] });
    renderTrace();

    expect(await screen.findByText('No trace recorded')).toBeInTheDocument();
  });
});
