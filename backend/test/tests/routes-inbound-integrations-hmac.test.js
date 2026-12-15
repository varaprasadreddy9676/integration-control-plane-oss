'use strict';

const express = require('express');
const request = require('supertest');

const mockFindOne = jest.fn();
const mockDedupeInsert = jest.fn().mockResolvedValue({ insertedId: 'dedupe-1' });
const mockRecordLog = jest.fn();
const mockAxios = jest.fn();

jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn().mockResolvedValue({
    collection: jest.fn(() => ({
      findOne: mockFindOne,
      insertOne: mockDedupeInsert,
    })),
  }),
}));

jest.mock('../../src/data', () => ({
  recordLog: (...args) => mockRecordLog(...args),
}));

jest.mock('../../src/config', () => ({
  logging: {},
  sending: { paused: false },
}));

jest.mock('../../src/processor/auth-helper', () => ({
  buildAuthHeaders: jest.fn().mockResolvedValue({}),
  clearCachedToken: jest.fn(),
}));

jest.mock('../../src/services/transformer', () => ({
  applyTransform: jest.fn(async (_integration, payload) => payload),
  hasResponseTransform: (rt) => Boolean(rt),
  applyResponseTransform: jest.fn(async (_integration, payload) => payload),
  truncateForTrace: jest.fn((data) => data),
}));

jest.mock('../../src/logger', () => ({
  log: jest.fn(),
}));

jest.mock('../../src/utils/execution-logger', () => ({
  createExecutionLogger: jest.fn(() => ({
    start: jest.fn().mockResolvedValue(undefined),
    addStep: jest.fn().mockResolvedValue(undefined),
    updateStatus: jest.fn().mockResolvedValue(undefined),
    fail: jest.fn().mockResolvedValue(undefined),
    success: jest.fn().mockResolvedValue(undefined),
  })),
}));

jest.mock('../../src/services/communication/adapter-registry', () => ({}));
jest.mock('../../src/services/lookup-validator', () => ({
  validateLookupConfigs: jest.fn(),
}));
jest.mock('../../src/services/communication/sender-routing', () => ({
  isSenderRoutingEnabled: jest.fn(() => false),
  resolveSenderRoute: jest.fn(),
}));
jest.mock('../../src/services/request-policy', () => ({
  normalizeRateLimit: jest.fn((value) => value),
  normalizeRequestPolicy: jest.fn((value) => value),
  validateRequestPolicy: jest.fn(() => null),
  evaluateInboundRequestPolicy: jest.fn(async () => ({
    allowed: true,
    headers: null,
    metadata: {},
  })),
}));

jest.mock('axios', () => mockAxios);
jest.mock('../../src/services/destination-http-client', () => ({
  requestAxiosForOrg: (options) => mockAxios(options),
}));

const {
  generateSigningSecret,
  generateSignatureHeaders,
} = require('../../src/services/integration-signing');
const inboundRouter = require('../../src/routes/integrations');

function createApp() {
  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf, encoding) => {
        req.rawBody = buf.length > 0 ? buf.toString(encoding || 'utf8') : '';
      },
    })
  );
  app.use((req, _res, next) => {
    req.id = 'req-hmac-test';
    next();
  });
  app.post('/api/v1/public/integrations/:type', inboundRouter.parseInboundRuntimeRequest, inboundRouter.handleInboundRuntime);
  return app;
}

describe('inbound integrations HMAC auth', () => {
  const payload = { orderId: 'ord-1001', total: 99.5 };
  const secret = generateSigningSecret();

  beforeEach(() => {
    jest.clearAllMocks();
    mockFindOne.mockResolvedValue({
      _id: { toString: () => 'integration-123' },
      name: 'Inbound HMAC',
      type: 'ORDER_CREATED',
      direction: 'INBOUND',
      isActive: true,
      orgId: 84,
      httpMethod: 'POST',
      targetUrl: 'https://example.com/upstream',
      outgoingAuthType: 'NONE',
      requestTransformation: { mode: 'SCRIPT', script: '' },
      responseTransformation: { mode: 'SCRIPT', script: '' },
      retryCount: 1,
      inboundAuthType: 'HMAC',
      inboundAuthConfig: {
        secret,
      },
    });
    mockAxios.mockResolvedValue({
      status: 200,
      data: { ok: true },
      headers: { 'content-type': 'application/json' },
    });
    mockRecordLog.mockResolvedValue('log-1');
  });

  it('rejects requests with an invalid HMAC signature', async () => {
    const app = createApp();
    const rawBody = JSON.stringify(payload);
    const headers = generateSignatureHeaders(secret, 'msg-1', Math.floor(Date.now() / 1000), rawBody);

    const response = await request(app)
      .post('/api/v1/public/integrations/ORDER_CREATED?orgId=84')
      .set('X-Integration-ID', headers['X-Integration-ID'])
      .set('X-Integration-Timestamp', headers['X-Integration-Timestamp'])
      .set('X-Integration-Signature', headers['X-Integration-Signature'])
      .send({ ...payload, total: 100 });

    expect(response.status).toBe(401);
    expect(response.body.error).toBe('AUTHENTICATION_FAILED');
    expect(mockAxios).not.toHaveBeenCalled();
  });

  it('accepts valid HMAC-signed requests and forwards them upstream', async () => {
    const app = createApp();
    const rawBody = JSON.stringify(payload);
    const headers = generateSignatureHeaders(secret, 'msg-2', Math.floor(Date.now() / 1000), rawBody);

    const response = await request(app)
      .post('/api/v1/public/integrations/ORDER_CREATED?orgId=84')
      .set('X-Integration-ID', headers['X-Integration-ID'])
      .set('X-Integration-Timestamp', headers['X-Integration-Timestamp'])
      .set('X-Integration-Signature', headers['X-Integration-Signature'])
      .send(payload);

    expect(response.status).toBe(200);
    expect(mockAxios).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        url: 'https://example.com/upstream',
        data: payload,
      })
    );
  });
});

describe('inbound integrations API key auth', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // The console saves the key as `apiKey` (shared auth form), not `value`/`key`.
    mockFindOne.mockResolvedValue({
      _id: { toString: () => 'integration-456' },
      name: 'Inbound API key',
      type: 'CUSTOMER_LOOKUP',
      direction: 'INBOUND',
      isActive: true,
      orgId: 84,
      httpMethod: 'POST',
      targetUrl: 'https://example.com/upstream',
      outgoingAuthType: 'NONE',
      retryCount: 1,
      inboundAuthType: 'API_KEY',
      inboundAuthConfig: { headerName: 'X-API-Key', apiKey: 'lookup-secret' },
    });
    mockAxios.mockResolvedValue({ status: 200, data: { ok: true }, headers: { 'content-type': 'application/json' } });
    mockRecordLog.mockResolvedValue('log-2');
  });

  it('accepts the key saved by the console', async () => {
    const response = await request(createApp())
      .post('/api/v1/public/integrations/CUSTOMER_LOOKUP?orgId=84')
      .set('X-API-Key', 'lookup-secret')
      .send({ customerId: 'C-42' });

    expect(response.status).toBe(200);
    expect(mockAxios).toHaveBeenCalled();
  });

  it('logs the URL the caller actually used, including /public', async () => {
    await request(createApp())
      .post('/api/v1/public/integrations/CUSTOMER_LOOKUP?orgId=84')
      .set('X-API-Key', 'lookup-secret')
      .send({ customerId: 'C-42' });

    await new Promise((resolve) => setImmediate(resolve));
    expect(mockRecordLog).toHaveBeenCalledWith(
      84,
      expect.objectContaining({
        requestUrl: '/api/v1/public/integrations/CUSTOMER_LOOKUP?orgId=84',
        requestMethod: 'POST',
      })
    );
  });

  it('accepts the gateway’s own internal calls (alert channels) without the integration key', async () => {
    const { INTERNAL_CALL_HEADER, internalCallToken } = require('../../src/utils/internal-call');
    const response = await request(createApp())
      .post('/api/v1/public/integrations/CUSTOMER_LOOKUP?orgId=84')
      .set(INTERNAL_CALL_HEADER, internalCallToken())
      .send({ type: 'INTEGRATION_DELIVERY_FAILING' });
    expect(response.status).toBe(200);
  });

  it('rejects a forged internal-call token', async () => {
    const { INTERNAL_CALL_HEADER } = require('../../src/utils/internal-call');
    const response = await request(createApp())
      .post('/api/v1/public/integrations/CUSTOMER_LOOKUP?orgId=84')
      .set(INTERNAL_CALL_HEADER, 'guess')
      .send({});
    expect(response.status).toBe(401);
  });

  it('rejects a wrong key', async () => {
    const response = await request(createApp())
      .post('/api/v1/public/integrations/CUSTOMER_LOOKUP?orgId=84')
      .set('X-API-Key', 'nope')
      .send({ customerId: 'C-42' });

    expect(response.status).toBe(401);
    expect(mockAxios).not.toHaveBeenCalled();
  });
});
