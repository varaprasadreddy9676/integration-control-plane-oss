'use strict';

// Issue #22: each test endpoint answers with a declaration of what it really did.

const express = require('express');
const request = require('supertest');

const mockIntegration = {
  id: 'int-1', _id: 'int-1', orgId: 1, name: 'Two-destination integration', updatedAt: new Date('2026-12-01T10:00:00Z'),
  actions: [{ id: 'act_aaaaaaaaaaaa', name: 'Partner A' }, { id: 'act_bbbbbbbbbbbb', name: 'Partner B' }],
};

jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn(), toObjectId: jest.fn(), ObjectId: class {} }));
jest.mock('../../src/middleware/permission', () => ({ requirePermission: () => (_req, _res, next) => next() }));
jest.mock('../../src/middleware/portal-scope', () => ({
  isPortalScopedSession: () => false, assertIntegrationInScope: jest.fn(), assertViewAllowed: () => (_req, _res, next) => next(),
}));
jest.mock('../../src/services/audit-logger', () => ({ logAudit: jest.fn(async () => {}) }));
jest.mock('../../src/rbac/permissions', () => ({ userHasPermission: () => true }));
jest.mock('../../src/data/integrations', () => ({ getOrgIntegration: jest.fn(async () => mockIntegration) }));
jest.mock('../../src/stages/executor', () => ({
  executeDeps: () => ({}),
  executeStage: jest.fn(async ({ stage }) => ({ record: { stage: { id: stage.id }, outcome: 'ok', calls: [] }, decision: null, outcome: 'ok' })),
}));
jest.mock('../../src/stages/dry-run', () => ({
  runDryRun: jest.fn(async () => ({ outcome: 'ok', records: [{ stage: { id: 'before' } }, { stage: { id: 'after' } }] })),
}));
jest.mock('../../src/stages/redaction', () => ({
  effectiveRedaction: jest.fn(async () => ({ paths: [], keys: [] })),
  applyRedactionToStages: (stages) => stages,
}));

const stagesRouter = require('../../src/routes/stages');
const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.orgId = 1; req.user = { id: 'u1', role: 'ORG_ADMIN', orgId: 1 }; next(); });
app.use('/stages', stagesRouter);
app.use(require('../../src/middleware/error-handler'));

const script = { id: 'check', name: 'Check', hook: 'on_failure', runner: { type: 'script', config: { code: 'return null;' } } };

describe('POST /stages/test', () => {
  it('a single step with stubbed HTTP is a simulation of what is on screen: unsaved, no network', async () => {
    const res = await request(app).post('/stages/test').send({ stage: script });
    expect(res.status).toBe(200);
    expect(res.body.declaration).toEqual({
      kind: 'simulation', target: 'unsaved', stepsRun: ['check'], stubbed: ['http requests'], omitted: ['sending the delivery'], networkEffects: 'none',
    });
  });

  it('with live set it is a live test that reaches the partner, and nothing is stubbed', async () => {
    const res = await request(app).post('/stages/test').send({ stage: script, live: true });
    expect(res.body.declaration).toMatchObject({ kind: 'live', target: 'unsaved', stubbed: [], networkEffects: 'live_partner' });
  });

  it('a delivery dry run runs the saved steps of the saved revision, says which destinations, and sends nothing', async () => {
    const res = await request(app).post('/stages/test').send({ integrationId: 'int-1', delivery: true });
    expect(res.body.declaration).toEqual({
      kind: 'simulation',
      target: '2026-12-01T10:00:00.000Z',
      stepsRun: ['before', 'after'],
      stubbed: ['http requests'],
      omitted: ['sending the delivery'],
      networkEffects: 'none',
      destinations: { tested: 2, total: 2 },
    });
  });

  it('a dry run of one destination says "1 of 2"', async () => {
    const res = await request(app).post('/stages/test').send({ integrationId: 'int-1', delivery: true, actionIndex: 0 });
    expect(res.body.declaration.destinations).toEqual({ tested: 1, total: 2 });
  });

  it('a live dry run is declared live', async () => {
    const res = await request(app).post('/stages/test').send({ integrationId: 'int-1', delivery: true, live: true });
    expect(res.body.declaration).toMatchObject({ kind: 'live', networkEffects: 'live_partner', stubbed: [] });
  });
});
