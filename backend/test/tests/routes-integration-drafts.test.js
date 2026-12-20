'use strict';

const express = require('express');
const request = require('supertest');
const { ObjectId } = require('mongodb');

const mockDraftService = {
  getDraftState: jest.fn(),
  saveDraft: jest.fn(),
  discardDraft: jest.fn(),
  simulateDraft: jest.fn(),
  reviewDraft: jest.fn(),
  publishDraft: jest.fn(),
  rebaseDraft: jest.fn(),
};

jest.mock('../../src/services/integration-draft-service', () => mockDraftService);
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/config', () => ({
  api: { basePrefix: '/api/v1' },
  security: { jwtSecret: 'test-secret', allowHosts: [] },
  worker: {},
  sending: { paused: false },
}));
jest.mock('../../src/middleware/audit', () => ({
  auditIntegration: {
    created: jest.fn(),
    updated: jest.fn(),
    deleted: jest.fn(),
  },
}));
jest.mock('../../src/data', () => ({
  getIntegration: jest.fn(),
  getOrgIntegration: jest.fn(),
  updateIntegration: jest.fn(),
}));

const outboundRouter = require('../../src/routes/outbound-integrations');

function app(user = { id: 'u1', role: 'INTEGRATION_EDITOR' }, orgId = 7) {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => {
    req.user = user;
    req.orgId = orgId;
    next();
  });
  a.use('/outbound-integrations', outboundRouter);
  a.use((err, _req, res, _next) => {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'ERROR' });
  });
  return a;
}

const id = new ObjectId().toString();

beforeEach(() => {
  jest.clearAllMocks();
});

describe('outbound integration draft routes', () => {
  it('returns draft state for viewers and editors, and blocks viewers from saving or publishing', async () => {
    mockDraftService.getDraftState.mockResolvedValue({ liveRevision: 4, draft: null });
    const viewRes = await request(app({ id: 'v1', role: 'VIEWER' })).get(`/outbound-integrations/${id}/draft`);
    expect(viewRes.status).toBe(200);
    expect(viewRes.body.liveRevision).toBe(4);

    const editAttempt = await request(app({ id: 'v1', role: 'VIEWER' }))
      .put(`/outbound-integrations/${id}/draft`)
      .send({ changes: { name: 'Nope' } });
    expect(editAttempt.status).toBe(403);

    const deleteAttempt = await request(app({ id: 'v1', role: 'VIEWER' })).delete(`/outbound-integrations/${id}/draft`);
    expect(deleteAttempt.status).toBe(403);
  });

  it('allows INTEGRATION_EDITOR to discard a draft (uses integration:edit, not integration:delete)', async () => {
    mockDraftService.discardDraft.mockResolvedValue({ discarded: true });
    const res = await request(app({ id: 'e1', role: 'INTEGRATION_EDITOR' })).delete(`/outbound-integrations/${id}/draft`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ discarded: true });
  });

  it('returns 409 on publish conflict with three-way comparison', async () => {
    mockDraftService.publishDraft.mockResolvedValue({
      conflict: true,
      code: 'PUBLISH_CONFLICT',
      error: 'Live integration changed',
      baseRevision: 4,
      liveRevision: 5,
      threeWay: { baseRevision: 4, liveRevision: 5, fields: [], hasConflicts: true },
    });

    const res = await request(app()).post(`/outbound-integrations/${id}/draft/publish`).send({ expectedRevision: 4 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('PUBLISH_CONFLICT');
    expect(res.body.threeWay.liveRevision).toBe(5);
  });

  it('returns 422 when publish is blocked by a failing or missing check', async () => {
    const err = Object.assign(new Error('Failing check blocks publish'), { statusCode: 422, code: 'CHECK_FAILED' });
    mockDraftService.publishDraft.mockRejectedValue(err);
    const res = await request(app()).post(`/outbound-integrations/${id}/draft/publish`).send({ expectedRevision: 4 });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('CHECK_FAILED');
  });
});
