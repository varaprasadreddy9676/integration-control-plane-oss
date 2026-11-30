'use strict';

/**
 * The delivery trace projection (src/stages/trace.js).
 *
 * The engine records steps in `stageProjection` and the send itself on the log;
 * the trace turns both into the shape the timeline renders. These tests fix the
 * contract: every attempt, every step, the calls inside a step, the script logs,
 * the reaction to a retry, and never a credential.
 */

const { buildDeliveryTrace } = require('../../../src/stages/trace');

const stepRecord = (overrides = {}) => ({
  runId: 'run-1',
  deliveryAttempt: 1,
  seq: 1,
  executionAttempt: 1,
  stage: { id: 'build', name: 'Build the request', hook: 'before_send', runner: 'script' },
  at: '2026-11-27T10:00:00.000Z',
  durationMs: 12,
  outcome: 'ok',
  status: 'OK',
  done: false,
  calls: [
    {
      id: 1,
      at: '2026-11-27T10:00:00.010Z',
      method: 'POST',
      url: 'https://partner.example/records',
      requestHeaders: { 'content-type': 'application/json', authorization: '***' },
      requestBody: { id: 7 },
      statusCode: 200,
      responseHeaders: { 'content-type': 'application/json' },
      responseBody: { ok: true },
      durationMs: 40,
    },
  ],
  logs: [{ level: 'info', at: '2026-11-27T10:00:00.020Z', message: 'built the payload' }],
  result: { status: 'OK', done: false, data: { id: 7 } },
  ...overrides,
});

const log = (overrides = {}) => ({
  id: 'log-1',
  traceId: 'trc-1',
  status: 'SUCCESS',
  integrationConfigId: 'int-1',
  integrationName: 'Order → Fulfilment',
  eventType: 'ORDER_CREATED',
  direction: 'OUTBOUND',
  createdAt: '2026-11-27T10:00:00.000Z',
  responseTimeMs: 52,
  responseStatus: 200,
  request: { url: 'https://partner.example/records', method: 'POST', headers: {}, body: { id: 7 } },
  response: { statusCode: 200, headers: {}, body: { ok: true } },
  stageProjection: [],
  retryAttempts: [],
  ...overrides,
});

describe('buildDeliveryTrace', () => {
  it('shows the send as one step when the integration has no scripted stages', () => {
    const trace = buildDeliveryTrace(log());

    expect(trace.delivery).toMatchObject({
      id: 'log-1',
      traceId: 'trc-1',
      status: 'SUCCESS',
      integrationName: 'Order → Fulfilment',
      eventName: 'ORDER_CREATED',
      attemptCount: 1,
    });
    expect(trace.attempts).toHaveLength(1);
    const [step] = trace.attempts[0].steps;
    expect(step).toMatchObject({ stepId: 'send', name: 'Send request', runner: 'http', status: 'SUCCESS' });
    expect(step.calls).toHaveLength(1);
    expect(step.calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://partner.example/records',
      statusCode: 200,
      requestBody: { id: 7 },
      responseBody: { ok: true },
    });
  });

  it('includes the latest body-free stage outcomes in the delivery trace', () => {
    const stageSummary = {
      beforeSend: { name: 'Before send', hook: 'before_send', outcome: 'ok', status: 'READY', seq: 1 },
    };
    const trace = buildDeliveryTrace(log({ stageSummary }));

    expect(trace.stageSummary).toEqual(stageSummary);
  });

  it('groups steps by delivery attempt and keeps every call, log line and result', () => {
    const trace = buildDeliveryTrace(
      log({
        stageProjection: [
          stepRecord(),
          stepRecord({
            runId: 'run-2',
            seq: 2,
            stage: { id: 'accept', name: 'Was it accepted?', hook: 'after_response', runner: 'script' },
            at: '2026-11-27T10:00:00.100Z',
            status: 'ACCEPTED',
            result: { status: 'ACCEPTED', done: false, data: { partnerId: 'V-998' } },
            logs: [],
            calls: [],
          }),
        ],
      })
    );

    expect(trace.attempts).toHaveLength(1);
    const { steps } = trace.attempts[0];
    expect(steps.map((step) => step.stepId)).toEqual(['build', 'accept']);
    expect(steps[0].logs).toEqual([{ level: 'info', at: '2026-11-27T10:00:00.020Z', message: 'built the payload' }]);
    expect(steps[0].calls).toHaveLength(1);
    expect(steps[1].result).toMatchObject({ status: 'ACCEPTED', data: { partnerId: 'V-998' } });
    expect(trace.attempts[0].durationMs).toBe(112);
  });

  it('marks a step-level retry and keeps the retried run as its own step', () => {
    const trace = buildDeliveryTrace(
      log({
        stageProjection: [
          stepRecord({ runId: 'run-a', executionAttempt: 1, outcome: 'timeout', status: null, errorCode: 'TIMEOUT' }),
          stepRecord({ runId: 'run-b', executionAttempt: 2, outcome: 'ok', status: 'OK' }),
        ],
      })
    );

    const { steps } = trace.attempts[0];
    expect(steps.map((step) => step.runId)).toEqual(['run-a', 'run-b']);
    expect(steps[0]).toMatchObject({ isRetry: false, executionAttempt: 1, status: 'FAILED', errorCode: 'TIMEOUT' });
    expect(steps[1]).toMatchObject({ isRetry: true, executionAttempt: 2, status: 'OK' });
  });

  it('separates delivery attempts, using the recorded attempt status and response', () => {
    const trace = buildDeliveryTrace(
      log({
        status: 'SUCCESS',
        retryAttempts: [
          { attemptNumber: 1, status: 'FAILED', responseStatus: 500, responseTimeMs: 92, errorMessage: 'boom' },
          { attemptNumber: 2, status: 'SUCCESS', responseStatus: 200, responseTimeMs: 88 },
        ],
        stageProjection: [
          stepRecord({ runId: 'a1', deliveryAttempt: 1, status: 'FAILED', outcome: 'error' }),
          stepRecord({ runId: 'a2', deliveryAttempt: 2, status: 'OK', outcome: 'ok' }),
        ],
      })
    );

    expect(trace.attempts).toHaveLength(2);
    expect(trace.attempts[0]).toMatchObject({ attempt: 1, status: 'FAILED', responseStatus: 500, errorMessage: 'boom' });
    expect(trace.attempts[1]).toMatchObject({ attempt: 2, status: 'SUCCESS', responseStatus: 200 });
  });

  it('keeps the recorder cut markers so the UI can say a body was truncated', () => {
    const trace = buildDeliveryTrace(
      log({
        stageProjection: [
          stepRecord({
            calls: [
              {
                id: 1,
                method: 'POST',
                url: 'https://partner.example/records',
                requestBody: '{…',
                requestBodyCut: 'limit',
                responseBody: '{…',
                responseBodyCut: 'network',
                bodiesOmitted: 'summary',
              },
            ],
          }),
        ],
      })
    );

    const [call] = trace.attempts[0].steps[0].calls;
    expect(call).toMatchObject({ requestBodyCut: 'limit', responseBodyCut: 'network', bodiesOmitted: 'summary' });
  });

  it('carries the scheduling record for a delayed delivery', () => {
    const trace = buildDeliveryTrace(
      log({
        triggerType: 'SCHEDULED',
        scheduling: {
          scheduledFor: '2026-11-28T10:00:00.000Z',
          cancelledAt: '2026-11-27T12:00:00.000Z',
          reason: 'ORDER_CANCELLED',
        },
      })
    );

    expect(trace.scheduling).toMatchObject({
      scheduledFor: '2026-11-28T10:00:00.000Z',
      cancelledAt: '2026-11-27T12:00:00.000Z',
      reason: 'ORDER_CANCELLED',
      triggerType: 'SCHEDULED',
    });
  });

  it('has no scheduling record for an immediate delivery', () => {
    expect(buildDeliveryTrace(log()).scheduling).toBeNull();
  });

  it('never copies a credential: the projection keeps only what the masked log carries', () => {
    const trace = buildDeliveryTrace(
      log({
        request: { url: 'https://partner.example/records', method: 'POST', headers: { authorization: '***' }, body: {} },
        stageProjection: [stepRecord()],
      })
    );

    const serialised = JSON.stringify(trace);
    expect(serialised).not.toMatch(/Bearer [A-Za-z0-9]/);
    expect(trace.attempts[0].steps[0].calls[0].requestHeaders.authorization).toBe('***');
  });

  it('tolerates a log with no request, no stages and no retries', () => {
    const trace = buildDeliveryTrace({ id: 'log-2', status: 'PENDING' });

    expect(trace.delivery).toMatchObject({ id: 'log-2', status: 'PENDING', attemptCount: 1 });
    expect(trace.attempts[0].steps).toHaveLength(1);
    expect(trace.attempts[0].steps[0].calls).toEqual([]);
  });
});
