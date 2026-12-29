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
const mockFail = jest.fn().mockResolvedValue(undefined);
const mockSuccess = jest.fn().mockResolvedValue(undefined);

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
    fail: mockFail,
    success: mockSuccess,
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
    req.id = 'req-rules-test';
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
const rules = [{ bodyContains: 'Patient not found', outcome: 'SUCCESS', reason: 'No such patient at the partner' }];
const call = () => request(createApp()).post('/in/LOOKUP?orgId=84').send({ patient: 'p-1' });
const failedRows = () => mockRecordLog.mock.calls.filter((entry) => JSON.stringify(entry).includes('"FAILED"'));

describe('an inbound answer a response rule calls expected', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockClaims.clear();
  });

  it('is not recorded as an error, and the caller gets the same reply', async () => {
    mockFindOne.mockResolvedValue(integration({ responseRules: rules }));
    mockAxios.mockResolvedValue(answer(404, { message: 'Patient not found' }));

    const reply = await call();

    expect(reply.status).toBe(502);
    expect(reply.body).toMatchObject({ error: 'UPSTREAM_ERROR', details: { upstream: { status: 404 } } });
    expect(mockFail).not.toHaveBeenCalled();
    expect(mockSuccess).toHaveBeenCalledWith(expect.objectContaining({ response: expect.objectContaining({ statusCode: 404 }) }));
    expect(failedRows()).toHaveLength(0);
  });

  it('still records any other refusal as an error', async () => {
    mockFindOne.mockResolvedValue(integration({ responseRules: rules }));
    mockAxios.mockResolvedValue(answer(404, { message: 'No such address' }));

    const reply = await call();

    expect(reply.status).toBe(502);
    expect(mockFail).toHaveBeenCalled();
    expect(mockSuccess).not.toHaveBeenCalled();
  });

  it('works the same when the answer is streamed', async () => {
    const { Readable } = require('stream');
    mockFindOne.mockResolvedValue(integration({ responseRules: rules, streamResponse: true }));
    mockAxios.mockResolvedValue({ status: 400, data: Readable.from([Buffer.from('{"message":"Patient not found"}')]), headers: {} });

    const reply = await call();

    expect(reply.status).toBe(502);
    expect(mockFail).not.toHaveBeenCalled();
    expect(mockSuccess).toHaveBeenCalled();
  });
});
