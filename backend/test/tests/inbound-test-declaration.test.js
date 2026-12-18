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

const mockAdapterSend = jest.fn();
jest.mock('../../src/services/communication/adapter-registry', () => ({ send: (...args) => mockAdapterSend(...args) }));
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
const { ObjectId } = require('mongodb');

const ID = new ObjectId().toHexString();
const app = require('express')();
app.use(require('express').json());
app.use((req, _res, next) => { req.id = 'req-test'; req.orgId = 84; req.user = { id: 'u1', role: 'ORG_ADMIN', orgId: 84 }; next(); });
app.use('/api/v1/inbound-integrations', inboundRouter);

const base = {
  _id: new ObjectId(ID), name: 'Inbound', type: 'ORDER_CREATED', direction: 'INBOUND', isActive: true, orgId: 84,
  httpMethod: 'POST', targetUrl: 'https://example.com/upstream', outgoingAuthType: 'NONE',
  updatedAt: new Date('2026-12-02T08:00:00Z'),
};

// Issue #22: the inbound test sends a real request with the saved settings; the answer says so.
describe('POST /inbound-integrations/:id/test declaration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAxios.mockResolvedValue({ status: 200, data: { ok: true }, headers: {} });
  });

  it('an HTTP integration: a live request with the saved revision, no stages, one destination', async () => {
    mockFindOne.mockResolvedValue(base);
    const res = await request(app).post(`/api/v1/inbound-integrations/${ID}/test`).send({ a: 1 });
    expect(res.status).toBe(200);
    expect(res.body.declaration).toEqual({
      kind: 'live', target: '2026-12-02T08:00:00.000Z', stepsRun: ['send'], stubbed: [], omitted: ['stages'], networkEffects: 'live_partner',
    });
  });

  it('a communication integration takes the first action only, and says "1 of 2"', async () => {
    mockFindOne.mockResolvedValue({
      ...base,
      actions: [
        { name: 'Email', communicationConfig: { channel: 'EMAIL', provider: 'SMTP', smtp: {} } },
        { name: 'SMS', communicationConfig: { channel: 'SMS', provider: 'MSG91', msg91: {} } },
      ],
    });
    mockAdapterSend.mockResolvedValue({ messageId: 'm-1' });
    const res = await request(app).post(`/api/v1/inbound-integrations/${ID}/test`).send({ a: 1 });
    expect(res.status).toBe(200);
    expect(mockAdapterSend).toHaveBeenCalledTimes(1);
    expect(res.body.declaration).toMatchObject({
      kind: 'live', networkEffects: 'live_partner', omitted: ['stages', 'other destinations'], destinations: { tested: 1, total: 2 },
    });
  });
});
