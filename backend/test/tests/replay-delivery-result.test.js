'use strict';

// Issue #17: a single-destination delivery tells its caller what the partner did (responseStatus),
// and whether the request may have reached the partner when the answer was lost (outcomeUnknown).
// Mock preamble copied from destination-ids-writers.test.js.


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


describe('delivery result for replay', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeliveryKeys.clear();
    mockCreateExecutionLogger.mockImplementation((options) => ({
      executionLogId: options?.executionLogId || 'exec-log-1',
      start: (...args) => mockStart(...args), addStep: (...args) => mockAddStep(...args),
      updateStatus: (...args) => mockUpdateStatus(...args), success: (...args) => mockSuccess(...args), fail: (...args) => mockFail(...args),
    }));
    mockApplyTransform.mockImplementation(async (_integration, payload) => payload);
    mockCheckCircuitState.mockResolvedValue({ isOpen: false, state: 'CLOSED', reason: null });
    mockRecordLog.mockImplementation(async (_orgId, payload) => payload?.id || 'exec-log-1');
    mockStart.mockResolvedValue('trace-1'); mockAddStep.mockResolvedValue(undefined); mockUpdateStatus.mockResolvedValue(undefined);
    mockSuccess.mockResolvedValue(undefined); mockFail.mockResolvedValue(undefined);
    checkRateLimit.mockResolvedValue({ allowed: true, remaining: 10, resetAt: new Date().toISOString(), retryAfter: 0 });
  });

  const action = { id: 'act_aaaaaaaaaaaa', name: 'Partner', targetUrl: 'https://partner.example.test/hook', httpMethod: 'POST', transformationMode: 'SCRIPT', transformation: { script: 'return payload;' } };
  const integration = { id: 'integration-1', name: 'Partner feed', orgId: 812, actions: [action, { ...action, id: 'act_bbbbbbbbbbbb', name: 'Other' }] };
  const event = { id: 'evt-1', event_type: 'ORDER_CREATED', payload: { orderId: 'ORD-1' }, attempt_count: 0, orgId: 812 };
  const send = () => deliverSingleAction(integration, action, event, 0, 0, 'trace-1', null, { triggerType: 'REPLAY' });
  const reply = (status) => ({ status, headers: { get: () => 'application/json' }, text: async () => '{}' });

  it('carries what the partner answered', async () => {
    mockFetch.mockResolvedValue(reply(200));
    expect(await send()).toMatchObject({ status: 'SUCCESS', responseStatus: 200 });
    mockFetch.mockResolvedValue(reply(422));
    expect(await send()).toMatchObject({ responseStatus: 422 });
    expect((await send()).status).not.toBe('SUCCESS');
  });

  it('a timeout after the request was sent is an unknown outcome', async () => {
    mockFetch.mockRejectedValue(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }));
    expect(await send()).toMatchObject({ outcomeUnknown: true });
  });

  it('a connection reset is an unknown outcome', async () => {
    mockFetch.mockRejectedValue(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
    expect(await send()).toMatchObject({ outcomeUnknown: true });
  });

  it('a refused connection never reached the partner: no answer, not unknown', async () => {
    mockFetch.mockRejectedValue(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
    const result = await send();
    expect(result.outcomeUnknown).toBeFalsy();
    expect(result).toMatchObject({ noAnswer: true });
  });
});
