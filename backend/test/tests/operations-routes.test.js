'use strict';

// Issue #39 over HTTP: the activity list, scoping by person and organization, cancel, request tracking.

const express = require('express');
const request = require('supertest');

const mockRows = new Map();
const mockMatch = (doc, filter) =>
  Object.entries(filter).every(([key, cond]) => {
    const value = key.includes('.') ? key.split('.').reduce((o, k) => (o ? o[k] : undefined), doc) : doc[key];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if (cond.$in) return cond.$in.includes(value);
      if (cond.$lte) return value != null && value <= cond.$lte;
    }
    return value === cond;
  });
const mockCollection = {
  updateOne: async (filter, update, opts = {}) => {
    const doc = [...mockRows.values()].find((d) => mockMatch(d, filter));
    if (!doc) {
      if (opts.upsert && update.$setOnInsert) { mockRows.set(update.$setOnInsert._id, { ...update.$setOnInsert }); return { upsertedCount: 1 }; }
      return { modifiedCount: 0 };
    }
    Object.assign(doc, update.$set || {});
    return { modifiedCount: 1 };
  },
  updateMany: async (filter, update) => { for (const d of mockRows.values()) if (mockMatch(d, filter)) Object.assign(d, update.$set); return {}; },
  findOne: async (filter) => [...mockRows.values()].find((d) => mockMatch(d, filter)) || null,
  find: (filter) => {
    let rows = [...mockRows.values()].filter((d) => mockMatch(d, filter));
    const cursor = { sort: () => cursor, limit: (n) => { rows = rows.slice(0, n); return cursor; }, toArray: async () => rows };
    return cursor;
  },
};
jest.mock('../../src/mongodb', () => ({ getDbSafe: async () => ({ collection: () => mockCollection }) }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/stages/integration-hold-release-jobs', () => ({ get: jest.fn(), cancel: jest.fn() }));

const operations = require('../../src/data/operations');
const operationsRouter = require('../../src/routes/operations');
const { trackOperation } = require('../../src/middleware/track-operation');

const buildApp = (user, orgId = 1) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; req.orgId = orgId; next(); });
  app.use('/operations', operationsRouter);
  app.post('/bulk', trackOperation({ kind: 'bulk', label: () => 'Bulk: Create integrations' }), (req, res) => {
    if (req.body.reject) return res.status(400).json({ error: 'integrations must be an array' });
    if (req.body.crash) return res.status(500).json({ error: 'boom' });
    return res.json({ summary: { total: 3, successful: req.body.ok ?? 3, failed: 3 - (req.body.ok ?? 3) } });
  });
  return app;
};
const admin = { id: 'admin1', role: 'ORG_ADMIN' };
const member = { id: 'user1', role: 'ORG_USER' };

describe('operations routes (issue #39)', () => {
  beforeEach(() => mockRows.clear());

  it('is not available to API keys or without an organization', async () => {
    await request(buildApp({ id: 'api-key', role: 'API_KEY' })).get('/operations').expect(403);
    await request(buildApp(member, null)).get('/operations').expect(403);
  });

  it('shows a person their own activity, an administrator the organization\'s, never another organization\'s, and is not cached', async () => {
    await operations.start({ orgId: 1, kind: 'export', requestedBy: 'user1', state: 'running' });
    await operations.start({ orgId: 1, kind: 'export', requestedBy: 'someone-else', state: 'running' });
    await operations.start({ orgId: 2, kind: 'export', requestedBy: 'user1', state: 'running' });
    const mine = await request(buildApp(member)).get('/operations').expect(200);
    expect(mine.body.running).toHaveLength(1);
    expect(mine.headers['cache-control']).toBe('no-store');
    expect((await request(buildApp(admin)).get('/operations').expect(200)).body.running).toHaveLength(2);
  });

  it('cannot read or cancel another person\'s operation', async () => {
    const op = await operations.start({ orgId: 1, kind: 'export', requestedBy: 'someone-else', state: 'running' });
    await request(buildApp(member)).get(`/operations/${op.id}`).expect(404);
    await request(buildApp(member)).post(`/operations/${op.id}/cancel`).expect(404);
  });

  it('refuses to cancel what cannot be cancelled, and says so', async () => {
    const op = await operations.start({ orgId: 1, kind: 'bulk', requestedBy: 'user1', state: 'running' });
    const res = await request(buildApp(member)).post(`/operations/${op.id}/cancel`).expect(409);
    expect(res.body).toMatchObject({ code: 'NOT_CANCELLABLE', error: 'This kind of operation cannot be cancelled.' });
  });

  it('cancels a held-event release and reports how far it got', async () => {
    const releaseJobs = require('../../src/stages/integration-hold-release-jobs');
    require('../../src/services/operation-wiring');
    releaseJobs.cancel.mockResolvedValue(true);
    releaseJobs.get.mockResolvedValue({ done: 7 });
    const op = await operations.start({ orgId: 1, kind: 'held_release', requestedBy: 'user1', total: 20, state: 'running', scope: { integrationId: 'i1' } });
    const res = await request(buildApp(member)).post(`/operations/${op.id}/cancel`).expect(200);
    expect(res.body).toMatchObject({ cancelled: true, done: 7, total: 20 });
    expect(res.body.operation.message).toBe('Cancelled after 7 of 20. Work already done is not undone.');
  });

  describe('a batch request is recorded with how it really ended', () => {
    const finalState = async () => [...mockRows.values()].map((r) => r.state)[0];
    const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

    it('all items done → completed', async () => {
      await request(buildApp(member)).post('/bulk').send({}).expect(200);
      await settle();
      expect(await finalState()).toBe('completed');
    });
    it('some items failed → partially completed, with the counts', async () => {
      await request(buildApp(member)).post('/bulk').send({ ok: 2 }).expect(200);
      await settle();
      expect([...mockRows.values()][0]).toMatchObject({ state: 'partially_completed', done: 2, total: 3, message: '1 failed' });
    });
    it('a request refused before any work → not started, not "completed"', async () => {
      await request(buildApp(member)).post('/bulk').send({ reject: true }).expect(400);
      await settle();
      expect(await finalState()).toBe('not_started');
    });
    it('a server error → failed', async () => {
      await request(buildApp(member)).post('/bulk').send({ crash: true }).expect(500);
      await settle();
      expect(await finalState()).toBe('failed');
    });
    it('the record carries no request payload', async () => {
      await request(buildApp(member)).post('/bulk').send({ secret: 'token-abc' }).expect(200);
      await settle();
      expect(JSON.stringify([...mockRows.values()])).not.toContain('token-abc');
    });
  });
});
