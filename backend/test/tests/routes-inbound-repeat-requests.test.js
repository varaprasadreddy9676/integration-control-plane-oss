'use strict';

const express = require('express');
const request = require('supertest');

const mockFindOne = jest.fn();
const mockClaims = new Map();
const mockClaimCollection = {
  insertOne: async (row) => {
    if (mockClaims.has(row._id)) throw Object.assign(new Error('duplicate'), { code: 11000 });
    mockClaims.set(row._id, row);
  },
  updateOne: async (filter, change) => {
    const row = mockClaims.get(filter._id);
    if (!row || (filter.expiresAt && row.expiresAt > filter.expiresAt.$lte)) return { matchedCount: 0 };
    mockClaims.set(filter._id, { ...row, ...change.$set });
    return { matchedCount: 1 };
  },
  findOne: async ({ _id }) => mockClaims.get(_id) || null,
  deleteOne: async ({ _id }) => mockClaims.delete(_id),
};
const mockRecordLog = jest.fn();
const mockAxios = jest.fn();

jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn().mockResolvedValue({
    collection: jest.fn((name) => (name === 'inbound_request_dedup' ? mockClaimCollection : { findOne: mockFindOne })),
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

const inboundRouter = require('../../src/routes/integrations');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.id = 'req-repeat-test';
    next();
  });
  app.all('/in/:type', inboundRouter.parseInboundRuntimeRequest, inboundRouter.handleInboundRuntime);
  return app;
}

const integration = (overrides = {}) => ({
  _id: { toString: () => 'integration-123' },
  name: 'Inbound lookup',
  type: 'LOOKUP',
  direction: 'INBOUND',
  isActive: true,
  orgId: 84,
  httpMethod: 'POST',
  targetUrl: 'https://example.com/upstream',
  outgoingAuthType: 'NONE',
  inboundAuthType: 'NONE',
  requestTransformation: { mode: 'SCRIPT', script: '' },
  responseTransformation: { mode: 'SCRIPT', script: '' },
  retryCount: 0,
  ...overrides,
});
const answer = (status, data) => ({ status, data, headers: { 'content-type': 'application/json' } });
const post = (app, headers = {}) => request(app).post('/in/LOOKUP?orgId=84').set(headers).send({ patient: 'p-1' });

describe('repeated inbound requests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAxios.mockReset();
    mockClaims.clear();
    mockFindOne.mockResolvedValue(integration());
  });

  it("returns the partner's answer every time when the caller gave no request id", async () => {
    mockAxios.mockResolvedValueOnce(answer(200, { slot: 1 })).mockResolvedValueOnce(answer(200, { slot: 2 }));
    const app = createApp();
    expect((await post(app)).body).toMatchObject({ data: { slot: 1 } });
    expect((await post(app)).body).toMatchObject({ data: { slot: 2 } });
  });

  it('always answers a repeated read, even with an idempotency header', async () => {
    mockFindOne.mockResolvedValue(integration({ httpMethod: 'GET' }));
    mockAxios.mockResolvedValue(answer(200, { slot: 1 }));
    const app = createApp();
    const read = () => request(app).get('/in/LOOKUP?orgId=84&patient=p-1').set({ 'idempotency-key': 'k' });
    expect((await read()).body).toMatchObject({ data: { slot: 1 } });
    expect((await read()).body).toMatchObject({ data: { slot: 1 } });
    expect(mockAxios).toHaveBeenCalledTimes(2);
  });

  it('sends once when the caller repeats its idempotency key', async () => {
    mockAxios.mockResolvedValue(answer(200, { ok: true }));
    const app = createApp();
    await post(app, { 'idempotency-key': 'k' });
    expect((await post(app, { 'idempotency-key': 'k' })).body).toMatchObject({ deduplicated: true });
    expect(mockAxios).toHaveBeenCalledTimes(1);
  });

  it('lets the caller try again with the same key after a failure', async () => {
    mockAxios.mockResolvedValueOnce(answer(500, { down: true })).mockResolvedValueOnce(answer(200, { ok: true }));
    const app = createApp();
    expect((await post(app, { 'idempotency-key': 'k' })).status).toBeGreaterThanOrEqual(400);
    const second = await post(app, { 'idempotency-key': 'k' });
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ data: { ok: true } });
  });

  it('streams a partner file back to the caller', async () => {
    const { Readable } = require('stream');
    mockFindOne.mockResolvedValue(integration({ streamResponse: true }));
    mockAxios.mockResolvedValue({ status: 200, data: Readable.from(['file-content']), headers: { 'content-type': 'text/plain' } });
    const response = await post(createApp());
    expect(response.status).toBe(200);
    expect(response.text).toBe('file-content');
  });
});
