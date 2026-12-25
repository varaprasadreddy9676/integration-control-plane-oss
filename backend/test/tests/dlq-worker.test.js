'use strict';

jest.mock('node-cron', () => ({
  schedule: jest.fn(() => ({ stop: jest.fn() })),
}));

const mockFindOne = jest.fn();

jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn().mockResolvedValue({
    collection: jest.fn(() => ({
      findOne: (...args) => mockFindOne(...args),
    })),
  }),
}));

const mockGetDLQEntriesForRetry = jest.fn();
const mockUpdateDLQEntry = jest.fn();
const mockRecordRetryAttempt = jest.fn();

jest.mock('../../src/data/dlq', () => ({
  getDLQEntriesForRetry: (...args) => mockGetDLQEntriesForRetry(...args),
  // The worker claims an entry before it sends it, and works on the claimed row.
  claimDLQEntry: async (dlqId) => (await mockGetDLQEntriesForRetry()).find((entry) => entry.dlqId === dlqId),
  updateDLQEntry: (...args) => mockUpdateDLQEntry(...args),
  recordRetryAttempt: (...args) => mockRecordRetryAttempt(...args),
}));

const mockGetExecutionLog = jest.fn();

jest.mock('../../src/data/execution-logs', () => ({
  getExecutionLog: (...args) => mockGetExecutionLog(...args),
}));

const mockRecordLog = jest.fn();

jest.mock('../../src/data', () => ({
  recordLog: (...args) => mockRecordLog(...args),
}));

jest.mock('../../src/processor/auth-helper', () => ({
  buildAuthHeaders: jest.fn(async () => ({})),
  clearCachedToken: jest.fn(async () => undefined),
}));

jest.mock('../../src/services/transformer', () => ({
  applyTransform: jest.fn(async (_integration, payload) => payload),
  hasResponseTransform: (rt) => Boolean(rt),
  applyResponseTransform: jest.fn(async (_integration, responseContext) => responseContext.data),
}));

const mockDeliverSingleAction = jest.fn();
const mockDeliverToIntegration = jest.fn();

jest.mock('../../src/processor/delivery-engine', () => ({
  deliverSingleAction: (...args) => mockDeliverSingleAction(...args),
  deliverToIntegration: (...args) => mockDeliverToIntegration(...args),
}));

jest.mock('axios', () => jest.fn(async () => ({
  status: 200,
  data: { ok: true },
  headers: { 'content-type': 'application/json' },
})));

jest.mock('../../src/utils/runtime', () => ({
  fetch: jest.fn(async () => ({
    status: 200,
    text: async () => 'ok',
  })),
  AbortController: class MockAbortController {
    constructor() {
      this.signal = {};
    }
    abort() {}
  },
}));

jest.mock('../../src/services/destination-http-client', () => ({
  requestFetchForOrg: (...args) => jest.requireMock('../../src/utils/runtime').fetch(...args),
  requestAxiosForOrg: (...args) => require('axios')(...args),
}));

jest.mock('../../src/config', () => ({
  worker: {},
}));

jest.mock('../../src/logger', () => ({
  log: jest.fn(),
}));

const { processDLQRetries } = require('../../src/processor/dlq-worker');

describe('dlq-worker', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindOne.mockResolvedValue({
      _id: 'integration-1',
      isActive: true,
      orgId: 812,
      name: 'Retry Integration',
      targetUrl: 'https://example.com/retry',
      httpMethod: 'POST',
      eventType: 'APPOINTMENT_CREATED',
      direction: 'INBOUND',
      actions: [{ name: 'Send Message', kind: 'COMMUNICATION' }],
    });
    mockGetDLQEntriesForRetry.mockResolvedValue([
      {
        dlqId: 'dlq-1',
        traceId: 'trace-1',
        orgId: 812,
        direction: 'OUTBOUND',
        retryCount: 0,
        maxRetries: 3,
        integrationConfigId: 'integration-1',
        payload: { id: 'payload-1' },
      },
    ]);
    mockUpdateDLQEntry.mockResolvedValue(undefined);
    mockRecordRetryAttempt.mockResolvedValue(undefined);
    mockGetExecutionLog.mockResolvedValue({
      eventType: 'APPOINTMENT_CREATED',
    });
    mockRecordLog.mockResolvedValue('log-1');
    mockDeliverSingleAction.mockResolvedValue({ status: 'SUCCESS', logId: 'log-1' });
    mockDeliverToIntegration.mockResolvedValue({ status: 'SUCCESS', logId: 'log-1' });
  });

  it('loads the execution log with org scope and preserves the original event type', async () => {
    mockGetDLQEntriesForRetry.mockResolvedValue([
      {
        dlqId: 'dlq-1',
        traceId: 'trace-1',
        orgId: 812,
        direction: 'OUTBOUND',
        retryCount: 0,
        maxRetries: 3,
        integrationConfigId: 'integration-1',
        payload: { id: 'payload-1' },
      },
    ]);

    await processDLQRetries();

    expect(mockGetExecutionLog).toHaveBeenCalledWith('trace-1', 812);
    expect(mockDeliverSingleAction.mock.calls[0][2]).toMatchObject({ event_type: 'APPOINTMENT_CREATED', orgId: 812 });
  });

  it('reuses the seeded demo run key when retrying a demo target from the DLQ', async () => {
    mockFindOne.mockResolvedValue({
      _id: 'integration-demo',
      isActive: true,
      orgId: 812,
      name: 'Payment recovery',
      targetUrl: 'http://demo.invalid/demo-target/flaky?fail=2',
      httpMethod: 'POST',
      eventType: 'payment.failed',
      direction: 'OUTBOUND',
      galleryExampleId: 'demo-viewer',
      retryCount: 3,
    });
    mockGetDLQEntriesForRetry.mockResolvedValue([{
      dlqId: 'dlq-demo',
      traceId: 'trace-demo',
      orgId: 812,
      direction: 'OUTBOUND',
      retryCount: 1,
      maxRetries: 3,
      integrationConfigId: 'integration-demo',
      eventId: 'demo-initial-2',
      messageId: 'demo-initial-2',
      payload: { paymentId: 'PAY-2071' },
    }]);
    mockGetExecutionLog.mockResolvedValue({ eventType: 'payment.failed' });

    await processDLQRetries();

    // The engine turns demoRunKey into the X-Demo-Run-Key header.
    expect(mockDeliverToIntegration.mock.calls[0][0]).toMatchObject({ galleryExampleId: 'demo-viewer', targetUrl: 'http://demo.invalid/demo-target/flaky?fail=2' });
    expect(mockDeliverToIntegration.mock.calls[0][1]).toMatchObject({ demoRunKey: 'demo-initial-2' });
  });

  it('replays inbound DLQ entries through the original action delivery path', async () => {
    mockGetDLQEntriesForRetry.mockResolvedValue([
      {
        dlqId: 'dlq-2',
        traceId: 'trace-2',
        orgId: 812,
        direction: 'INBOUND',
        retryCount: 1,
        maxRetries: 3,
        integrationConfigId: 'integration-1',
        executionLogId: 'exec-log-22',
        messageId: 'msg-22',
        payload: { id: 'payload-2' },
        metadata: {
          actionIndex: 0,
          actionName: 'Send Message',
          eventType: 'LEAD_CREATED',
          logId: 'log-22',
        },
      },
    ]);

    await processDLQRetries();

    expect(mockDeliverSingleAction).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'integration-1',
        direction: 'INBOUND',
      }),
      expect.objectContaining({
        name: 'Send Message',
      }),
      expect.objectContaining({
        event_type: 'LEAD_CREATED',
        payload: { id: 'payload-2' },
        attempt_count: 1,
      }),
      0,
      0,
      'trace-2',
      null,
      expect.objectContaining({
        existingLogId: 'exec-log-22',
        triggerType: 'MANUAL',
      })
    );
  });

  it('parks an inbound DLQ entry whose destination cannot be identified', async () => {
    mockFindOne.mockResolvedValue({
      _id: 'integration-1', isActive: true, orgId: 812, name: 'Retry Integration', direction: 'INBOUND',
      actions: [{ name: 'Send Message', kind: 'COMMUNICATION' }, { name: 'Send Email', kind: 'COMMUNICATION' }],
    });
    mockGetDLQEntriesForRetry.mockResolvedValue([
      {
        dlqId: 'dlq-3',
        traceId: 'trace-3',
        orgId: 812,
        direction: 'INBOUND',
        retryCount: 0,
        maxRetries: 3,
        integrationConfigId: 'integration-1',
        payload: { id: 'payload-3' },
        metadata: {
          actionIndex: 8,
          actionName: 'Missing Action',
        },
      },
    ]);

    await processDLQRetries();

    expect(mockDeliverSingleAction).not.toHaveBeenCalled();
    // Issue #16: an entry whose destination cannot be identified is parked for review, not rescheduled.
    expect(mockRecordRetryAttempt).not.toHaveBeenCalled();
    expect(mockUpdateDLQEntry).toHaveBeenCalledWith('dlq-3', 812, expect.objectContaining({ status: 'abandoned', resolutionMethod: 'destination_changed' }));
  });

  it('replays direct inbound runtime DLQ entries through the buffered inbound proxy path', async () => {
    mockGetDLQEntriesForRetry.mockResolvedValue([
      {
        dlqId: 'dlq-4',
        traceId: 'trace-4',
        orgId: 812,
        direction: 'INBOUND',
        retryCount: 0,
        maxRetries: 3,
        integrationConfigId: 'integration-1',
        payload: {
          body: { patientId: 'p-4' },
          query: { orgId: '812' },
          headers: { authorization: 'Bearer retry-token' },
          file: null,
        },
        metadata: {
          replayMode: 'INBOUND_RUNTIME',
          eventType: 'APPOINTMENT_CREATED',
          requestUrl: '/api/v1/integrations/APPOINTMENT_CREATED?orgId=812',
          requestMethod: 'POST',
        },
      },
    ]);

    await processDLQRetries();

    expect(mockDeliverSingleAction).not.toHaveBeenCalled();
    expect(mockRecordLog).toHaveBeenCalledWith(
      812,
      expect.objectContaining({
        direction: 'INBOUND',
        triggerType: 'REPLAY',
        status: 'SUCCESS',
        eventType: 'APPOINTMENT_CREATED',
        deliveredAt: expect.any(String),
      })
    );
    expect(mockRecordRetryAttempt).toHaveBeenCalledWith('dlq-4', 812, 'success');
  });

  it('sends the {{placeholder}} customHeaders on an inbound runtime replay, like the live call did', async () => {
    const axios = require('axios');
    mockFindOne.mockResolvedValue({
      _id: 'integration-1',
      isActive: true,
      orgId: 812,
      name: 'Link Records',
      targetUrl: 'https://example.com/link',
      httpMethod: 'POST',
      direction: 'INBOUND',
      customHeaders: { 'x-partner-id': '{{partnerId}}', 'x-partner-name': '{{partnerName}}' },
    });
    mockGetDLQEntriesForRetry.mockResolvedValue([
      {
        dlqId: 'dlq-5',
        traceId: 'trace-5',
        orgId: 812,
        direction: 'INBOUND',
        retryCount: 0,
        maxRetries: 3,
        integrationConfigId: 'integration-1',
        payload: {
          body: { memberId: '1' },
          query: {},
          headers: { partnerid: 'P-1001', partnername: 'Northwind Clinic' },
          file: null,
        },
        metadata: {
          replayMode: 'INBOUND_RUNTIME',
          eventType: 'link-records',
          requestUrl: '/api/v1/integrations/link-records?orgId=812',
          requestMethod: 'POST',
        },
      },
    ]);

    await processDLQRetries();

    expect(axios).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-partner-id': 'P-1001',
          'x-partner-name': 'Northwind Clinic',
        }),
      }),
      812
    );
  });
});
