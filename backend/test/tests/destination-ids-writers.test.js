'use strict';

// Issue #15: every record written for a delivery carries the destination's permanent id (actionId)
// beside the position (actionIndex). Mock preamble copied from characterisation-hl7-outcome.test.js.


jest.mock('../../src/utils/runtime', () => ({
  fetch: jest.fn(),
  AbortController: class MockAbortController {
    constructor() {
      this.signal = {};
    }
    abort() {}
  },
}));

jest.mock('../../src/services/destination-http-client', () => {
  const { fetch } = jest.requireMock('../../src/utils/runtime');
  return {
    requestFetchForOrg: (url, options) => fetch(url, options),
    requestForOrg: async (options) => {
      const response = await fetch(options.url, options);
      let body = '';
      if (typeof response.text === 'function') body = await response.text();
      else if (typeof response.arrayBuffer === 'function') body = Buffer.from(await response.arrayBuffer()).toString('utf8');
      return { status: response.status, headers: { 'content-type': response.headers.get('content-type') }, body, bodyTruncated: false };
    },
    getOrgDestinationPolicy: async () => ({ allowHosts: [] }),
  };
});

jest.mock('../../src/config', () => ({
  security: {},
  worker: {},
}));

const mockRecordLog = jest.fn();
const mockCheckCircuitState = jest.fn();
const mockRecordDeliverySuccess = jest.fn();
const mockRecordDeliveryFailure = jest.fn();

jest.mock('../../src/data', () => ({
  recordLog: (...args) => mockRecordLog(...args),
  checkCircuitState: (...args) => mockCheckCircuitState(...args),
  recordDeliverySuccess: (...args) => mockRecordDeliverySuccess(...args),
  recordDeliveryFailure: (...args) => mockRecordDeliveryFailure(...args),
}));

jest.mock('../../src/logger', () => ({
  log: jest.fn(),
}));

const mockApplyTransform = jest.fn(async (_integration, payload) => payload);
const mockIsTransformationSkipped = jest.fn((value) => Boolean(value?.__integrationControlPlaneSkip__));
const mockGetTransformationSkipReason = jest.fn((value) => value?.reason || null);

jest.mock('../../src/services/transformer', () => ({
  applyTransform: (...args) => mockApplyTransform(...args),
  isTransformationSkipped: (...args) => mockIsTransformationSkipped(...args),
  getTransformationSkipReason: (...args) => mockGetTransformationSkipReason(...args),
}));

jest.mock('../../src/utils/url-check', () => ({
  validateTargetUrl: jest.fn(() => ({ valid: true })),
}));

jest.mock('../../src/processor/auth-helper', () => ({
  buildAuthHeaders: jest.fn(async () => ({})),
}));

jest.mock('../../src/services/integration-signing', () => ({
  generateSignatureHeaders: jest.fn(() => ({})),
}));

jest.mock('../../src/middleware/rate-limiter', () => ({
  checkRateLimit: jest.fn(async () => ({
    allowed: false,
    remaining: 0,
    resetAt: new Date().toISOString(),
    retryAfter: 30,
  })),
}));

jest.mock('../../src/data/dlq', () => ({
  createDLQEntry: jest.fn(),
}));

jest.mock('../../src/processor/condition-evaluator', () => ({
  evaluateCondition: jest.fn(() => true),
}));

jest.mock('../../src/utils/event-utils', () => ({
  generateCorrelationId: jest.fn(() => 'trace-1'),
  sleep: jest.fn(),
  isTestEvent: jest.fn(() => false),
  safeRead: jest.fn(),
}));

const mockStart = jest.fn();
const mockAddStep = jest.fn();
const mockUpdateStatus = jest.fn();
const mockSuccess = jest.fn();
const mockFail = jest.fn();

const mockCreateExecutionLogger = jest.fn();

jest.mock('../../src/utils/execution-logger', () => ({
  createExecutionLogger: (...args) => mockCreateExecutionLogger(...args),
}));

jest.mock('../../src/utils/timeout', () => ({
  withTimeout: jest.fn((promise) => promise),
}));

jest.mock('../../src/services/communication/adapter-registry', () => ({}));

const mockSendMllpMessage = jest.fn();

jest.mock('../../src/services/hl7/mllp-client', () => ({
  sendMllpMessage: (...args) => mockSendMllpMessage(...args),
}));

const mockDeliveryKeys = new Map();
jest.mock('../../src/data/delivery-keys', () => ({
  buildDeliveryKey: ({ orgId, integrationId, actionIndex, idempotencyKey }) => (idempotencyKey ? `${orgId}:${integrationId}:${actionIndex ?? 'single'}:${idempotencyKey}` : null),
  claimDelivery: jest.fn(async (key) => {
    const doc = mockDeliveryKeys.get(key);
    if (!doc) { mockDeliveryKeys.set(key, { state: 'CLAIMED', token: 't' }); return { claimed: true, token: 't' }; }
    return doc.state === 'SENT' ? { claimed: false, reason: 'ALREADY_SENT', logId: doc.logId } : { claimed: false, reason: 'IN_PROGRESS' };
  }),
  markDeliverySent: jest.fn(async (key, _t, { logId }) => mockDeliveryKeys.set(key, { state: 'SENT', logId })),
  releaseDelivery: jest.fn(async (key) => mockDeliveryKeys.delete(key)),
}));

const { deliverToIntegration, deliverSingleAction } = require('../../src/processor/delivery-engine');
const { createDLQEntry } = require('../../src/data/dlq');
const { fetch: mockFetch } = require('../../src/utils/runtime');
const { generateSignatureHeaders } = require('../../src/services/integration-signing');
const { checkRateLimit } = require('../../src/middleware/rate-limiter');


describe('destination ids on delivery records', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeliveryKeys.clear();
    mockCreateExecutionLogger.mockImplementation((options) => ({
      executionLogId: options?.executionLogId || 'exec-log-1',
      start: (...args) => mockStart(...args),
      addStep: (...args) => mockAddStep(...args),
      updateStatus: (...args) => mockUpdateStatus(...args),
      success: (...args) => mockSuccess(...args),
      fail: (...args) => mockFail(...args),
    }));
    mockApplyTransform.mockImplementation(async (_integration, payload) => payload);
    mockCheckCircuitState.mockResolvedValue({ isOpen: false, state: 'CLOSED', reason: null });
    mockRecordLog.mockImplementation(async (_orgId, payload) => payload?.id || 'exec-log-1');
    mockStart.mockResolvedValue('trace-1');
    mockAddStep.mockResolvedValue(undefined);
    mockUpdateStatus.mockResolvedValue(undefined);
    mockSuccess.mockResolvedValue(undefined);
    mockFail.mockResolvedValue(undefined);
    checkRateLimit.mockResolvedValue({ allowed: true, remaining: 10, resetAt: new Date().toISOString(), retryAfter: 0 });
  });

  const event = (id) => ({ id, event_type: 'ORDER_CREATED', payload: { orderId: 'ORD-1' }, attempt_count: 0, orgId: 812 });
  const hl7 = (id, name) => ({ id, name, kind: 'HL7_MLLP', hl7Config: { host: 'hl7.partner.example.test', port: 2575 }, transformationMode: 'SCRIPT', transformation: { script: 'return payload;' } });
  const rows = () => mockRecordLog.mock.calls.map((c) => c[1]);

  it('the delivery log of a destination carries its actionId and keeps actionIndex', async () => {
    mockApplyTransform.mockResolvedValue('MSH|^~\\&|GW|HIS|RIS|RAD|20260101010101||ORM^O01|MSG-1|P|2.3\r');
    mockSendMllpMessage.mockResolvedValue({ accepted: true, ack: { code: 'AA', messageControlId: 'MSG-1' }, rawAck: 'x', requestBytes: 1, responseBytes: 1 });
    const integration = { id: 'integration-1', name: 'Partner', orgId: 812, actions: [hl7('act_aaaaaaaaaaaa', 'First'), hl7('act_bbbbbbbbbbbb', 'Second')] };
    await deliverToIntegration(integration, event('evt-1'), false, 0, null, 'trace-1', true);
    const logged = rows().filter((row) => row.httpMethod === 'HL7_MLLP');
    expect(logged.map((row) => [row.actionIndex, row.actionId])).toEqual(
      expect.arrayContaining([[0, 'act_aaaaaaaaaaaa'], [1, 'act_bbbbbbbbbbbb']])
    );
    for (const row of rows()) if (Number.isFinite(row.actionIndex)) expect(row.actionId).toBe(integration.actions[row.actionIndex].id);
  });

  it('a single-destination integration logs its primaryActionId', async () => {
    mockFetch.mockResolvedValue({ status: 200, headers: { get: () => 'application/json' }, text: async () => '{}' });
    const integration = {
      id: 'integration-2', name: 'Single', orgId: 812, targetUrl: 'https://partner.example.test/hook', httpMethod: 'POST',
      primaryActionId: 'act_cccccccccccc', transformationMode: 'SCRIPT', transformation: { script: 'return payload;' },
    };
    await deliverToIntegration(integration, event('evt-2'), false, 0, null, 'trace-2', true);
    expect(rows().length).toBeGreaterThan(0);
    expect(rows().some((row) => row.actionId === 'act_cccccccccccc')).toBe(true);
  });

  it('a failed destination writes its dead letter with the actionId', async () => {
    mockApplyTransform.mockResolvedValue('MSH|^~\\&|GW|HIS|RIS|RAD|20260101010101||ORM^O01|MSG-2|P|2.3\r');
    mockSendMllpMessage.mockResolvedValue({ accepted: false, ack: { code: 'AE', messageControlId: 'MSG-2', errorMessage: 'no' }, rawAck: 'x', requestBytes: 1, responseBytes: 1 });
    const integration = { id: 'integration-3', name: 'Partner', orgId: 812, actions: [hl7('act_dddddddddddd', 'Only')] };
    await deliverToIntegration(integration, event('evt-3'), false, 0, null, 'trace-3', true);
    expect(createDLQEntry).toHaveBeenCalled();
    const entry = createDLQEntry.mock.calls[0][0];
    expect(entry.actionId ?? entry.metadata?.actionId).toBe('act_dddddddddddd');
    expect(entry.metadata.actionIndex).toBe(0);
  });
});
