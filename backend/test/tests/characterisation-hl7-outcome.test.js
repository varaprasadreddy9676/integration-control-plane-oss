'use strict';

// HL7 acknowledgements used to be stored as made-up HTTP codes (200 / 422). Issue #19: they are a
// partner outcome with the ACK code as evidence, and no HTTP status. Mock preamble copied from delivery-engine.test.js.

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

describe('delivery-engine', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeliveryKeys.clear();
    // Mirrors the real ExecutionLogger: executionLogId reflects whatever was
    // passed in (a retry's existing log id), falling back to a freshly
    // "created" one otherwise — same as every prior test in this file assumed.
    mockCreateExecutionLogger.mockImplementation((options) => ({
      executionLogId: options?.executionLogId || 'exec-log-1',
      start: (...args) => mockStart(...args),
      addStep: (...args) => mockAddStep(...args),
      updateStatus: (...args) => mockUpdateStatus(...args),
      success: (...args) => mockSuccess(...args),
      fail: (...args) => mockFail(...args),
    }));
    mockApplyTransform.mockImplementation(async (_integration, payload) => payload);
    mockIsTransformationSkipped.mockImplementation((value) => Boolean(value?.__integrationControlPlaneSkip__));
    mockGetTransformationSkipReason.mockImplementation((value) => value?.reason || null);
    mockCheckCircuitState.mockResolvedValue({ isOpen: false, state: 'CLOSED', reason: null });
    // Mirrors the real recordLog: updating by id returns that same id back
    // (data/logs.js `return existingLogId.toString();`), not a fresh one.
    mockRecordLog.mockImplementation(async (_orgId, payload) => payload?.id || 'exec-log-1');
    mockStart.mockResolvedValue('trace-1');
    mockAddStep.mockResolvedValue(undefined);
    mockUpdateStatus.mockResolvedValue(undefined);
    mockSuccess.mockResolvedValue(undefined);
    mockFail.mockResolvedValue(undefined);
    mockSendMllpMessage.mockResolvedValue({
      accepted: true,
      ack: {
        code: 'AA',
        messageControlId: 'MSG-1',
        errorMessage: null,
        raw: 'MSH|^~\\&|RIS|RAD|GW|HIS|20260101010101||ACK^O01|ACK-1|P|2.3\rMSA|AA|MSG-1|OK\r',
      },
      rawAck: 'MSH|^~\\&|RIS|RAD|GW|HIS|20260101010101||ACK^O01|ACK-1|P|2.3\rMSA|AA|MSG-1|OK\r',
      requestBytes: 100,
      responseBytes: 80,
    });
  });


  const ok = { allowed: true, remaining: 10, resetAt: new Date().toISOString(), retryAfter: 0 };
  const hl7Integration = {
    id: 'integration-hl7',
    name: 'Partner HL7',
    orgId: 812,
    actions: [
      {
        kind: 'HL7_MLLP',
        name: 'Send order',
        hl7Config: { host: 'hl7.partner.example.test', port: 2575 },
        transformationMode: 'SCRIPT',
        transformation: { script: 'return payload;' },
      },
    ],
  };
  const event = (id) => ({ id, event_type: 'ORDER_CREATED', payload: { orderId: 'ORD-1' }, attempt_count: 0, orgId: 812 });
  const loggedRow = () => mockRecordLog.mock.calls.map((c) => c[1]).find((row) => row.httpMethod === 'HL7_MLLP');

  it('an accepted ACK (AA): partner accepted, evidence is the ACK code, no HTTP status', async () => {
    checkRateLimit.mockResolvedValue(ok);
    mockApplyTransform.mockResolvedValue('MSH|^~\\&|GW|HIS|RIS|RAD|20260101010101||ORM^O01|MSG-1|P|2.3\r');
    await deliverToIntegration(hl7Integration, event('evt-aa'), false, 0, null, 'trace-aa', true);
    expect(loggedRow()).toMatchObject({ status: 'SUCCESS', gatewayOutcome: 'sent', partnerOutcome: 'accepted', partnerEvidence: { kind: 'hl7_ack', ackCode: 'AA' } });
    expect(loggedRow().responseStatus ?? null).toBeNull();
  });

  it('a rejected ACK (AE): partner rejected with ackCode AE, errorCode HL7_ACK_REJECTED, no HTTP status', async () => {
    checkRateLimit.mockResolvedValue(ok);
    mockApplyTransform.mockResolvedValue('MSH|^~\\&|GW|HIS|RIS|RAD|20260101010101||ORM^O01|MSG-2|P|2.3\r');
    mockSendMllpMessage.mockResolvedValue({
      accepted: false,
      ack: { code: 'AE', messageControlId: 'MSG-2', errorMessage: 'Missing patient id' },
      rawAck: 'MSH|^~\\&|RIS|RAD|GW|HIS|20260101010101||ACK^O01|ACK-2|P|2.3\rMSA|AE|MSG-2|Missing patient id\r',
      requestBytes: 100,
      responseBytes: 90,
    });
    await deliverToIntegration(hl7Integration, event('evt-ae'), false, 0, null, 'trace-ae', true);
    expect(loggedRow()).toMatchObject({ status: 'FAILED', errorCode: 'HL7_ACK_REJECTED', gatewayOutcome: 'sent', partnerOutcome: 'rejected', partnerEvidence: { kind: 'hl7_ack', ackCode: 'AE' } });
    expect(loggedRow().responseStatus ?? null).toBeNull();
  });
});
