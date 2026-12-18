'use strict';

// Issue #37, phase 1: GET /search. Permission-checked per result, tenant-isolated, masked,
// and nothing sensitive in URLs, logs or analytics.

const mockData = { integration_configs: [], execution_logs: [], event_audit: [] };
const mockAudit = jest.fn();
const mockFilters = [];

const mockMatches = (doc, filter) =>
  Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return cond.some((f) => mockMatches(doc, f));
    const value = doc[key];
    if (cond && typeof cond === 'object' && cond.$regex !== undefined) return new RegExp(cond.$regex, cond.$options || '').test(String(value ?? ''));
    if (cond && typeof cond === 'object' && cond.$in) return cond.$in.includes(value);
    return String(value) === String(cond);
  });
const mockCollection = (name) => ({
  find: (filter) => {
    mockFilters.push({ name, filter });
    let rows = mockData[name].filter((d) => mockMatches(d, filter));
    const cursor = { project: () => cursor, sort: () => cursor, limit: (n) => { rows = rows.slice(0, n); return cursor; }, toArray: async () => rows.map((r) => ({ ...r })) };
    return cursor;
  },
});
jest.mock('../../src/mongodb', () => ({ getDbSafe: async () => ({ collection: (name) => mockCollection(name) }), toObjectId: (id) => ({ objectIdOf: id, toString: () => id }) }));
jest.mock('../../src/services/audit-logger', () => ({ logAudit: (...args) => mockAudit(...args) }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const express = require('express');
const request = require('supertest');
const search = require('../../src/services/search');
const router = require('../../src/routes/search');
const errorHandler = require('../../src/middleware/error-handler');
const { safeRequestUrl } = jest.requireActual('../../src/logger');

const ALL = ['integration:view', 'scheduled:view', 'logs:view', 'event_catalogue:view'];
const user = (permissions, id = 'u1', orgId = 1) => ({ id, role: 'CUSTOM', orgId, permissions });

const appAs = (u, orgId = 1) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = u; req.orgId = orgId; next(); });
  app.use('/search', router);
  app.use(errorHandler);
  return app;
};

const seed = () => {
  mockData.integration_configs = [
    { _id: 'int-1', orgId: 1, name: 'Orders to Acme', type: 'ORDER_CREATED', direction: 'OUTBOUND', isActive: true, targetUrl: 'https://user:hunter2@acme.example/hook', outgoingAuthConfig: { token: 'tok-secret-1' } },
    { _id: 'job-1', orgId: 1, name: 'Nightly orders report', direction: 'SCHEDULED', isActive: true },
    { _id: 'int-2', orgId: 2, name: 'Orders to Other Org', type: 'ORDER_CREATED', direction: 'OUTBOUND', isActive: true },
    { _id: 'int-3', orgId: 1, name: 'Notify jane@example.com on orders', type: 'ORDER_CREATED', direction: 'OUTBOUND', isActive: true },
  ];
  mockData.execution_logs = [
    { _id: 'log-aaa111', orgId: 1, eventId: 'evt-1001', correlationId: 'corr-77', integrationName: 'Orders to Acme', status: 'FAILED', createdAt: new Date('2026-12-01'), originalPayload: { phone: '+15551234567' }, requestPayload: { to: 'jane@example.com' } },
    { _id: 'log-bbb222', orgId: 2, eventId: 'evt-2001', correlationId: 'corr-88', integrationName: 'Other', status: 'SUCCESS', createdAt: new Date('2026-12-01') },
  ];
  mockData.event_audit = [
    { _id: 'a1', orgId: 1, eventId: 'evt-1001', eventType: 'ORDER_CREATED', status: 'DELIVERED', receivedAt: new Date('2026-12-01'), payloadSummary: { patientRid: 42 } },
    { _id: 'a2', orgId: 2, eventId: 'evt-2001', eventType: 'ORDER_CREATED', status: 'DELIVERED', receivedAt: new Date('2026-12-01') },
  ];
};

describe('search (issue #37, phase 1)', () => {
  beforeEach(() => { seed(); mockAudit.mockClear(); search.resetLimiter(); });

  describe('finds records', () => {
    it('finds integrations, jobs, deliveries and events the caller may see', async () => {
      const res = await request(appAs(user(ALL))).get('/search?q=orders');
      expect(res.status).toBe(200);
      const kinds = res.body.results.map((r) => `${r.kind}:${r.id}`);
      expect(kinds).toEqual(expect.arrayContaining(['integration:int-1', 'job:job-1']));
      const byId = await request(appAs(user(ALL))).get('/search?q=evt-1001');
      expect(byId.body.results.map((r) => r.kind).sort()).toEqual(['delivery', 'event']);
      const byDelivery = await request(appAs(user(ALL))).get('/search?q=log-aaa111');
      expect(byDelivery.body.results).toEqual([expect.objectContaining({ kind: 'delivery', id: 'log-aaa111', link: '/logs/log-aaa111' })]);
    });

    it('needs a real term', async () => {
      expect((await request(appAs(user(ALL))).get('/search')).status).toBe(400);
      expect((await request(appAs(user(ALL))).get('/search?q=a')).status).toBe(400);
      expect((await request(appAs(user(ALL))).get(`/search?q=${'x'.repeat(65)}`)).status).toBe(400);
    });

    it('does not treat the term as a pattern', async () => {
      const res = await request(appAs(user(ALL))).get('/search?q=.*');
      expect(res.body.results).toEqual([]);
    });
  });

  describe('permission-checked per result', () => {
    it('returns only the kinds the caller has the permission for', async () => {
      const onlyIntegrations = await request(appAs(user(['integration:view']))).get('/search?q=orders');
      expect(new Set(onlyIntegrations.body.results.map((r) => r.kind))).toEqual(new Set(['integration']));
      const onlyLogs = await request(appAs(user(['logs:view']))).get('/search?q=evt-1001');
      expect(onlyLogs.body.results.map((r) => r.kind)).toEqual(['delivery']);
      const nothing = await request(appAs(user([]))).get('/search?q=orders');
      expect(nothing.body.results).toEqual([]);
    });

    it('says which kinds were searched, never which were skipped', async () => {
      const res = await request(appAs(user(['logs:view']))).get('/search?q=evt-1001');
      expect(res.body.searched).toEqual(['deliveries']);
    });
  });

  describe('tenant-isolated', () => {
    it('never returns another organization\'s records, by name, id or event id', async () => {
      for (const q of ['Other Org', 'int-2', 'evt-2001', 'log-bbb222', 'corr-88']) {
        const res = await request(appAs(user(ALL))).get(`/search?q=${encodeURIComponent(q)}`);
        expect(res.body.results).toEqual([]);
      }
    });

    it('answers for the caller\'s organization only', async () => {
      const res = await request(appAs(user(ALL, 'u9', 2), 2)).get('/search?q=orders');
      expect(res.body.results.map((r) => r.id)).toEqual(['int-2']);
    });
  });

  describe('masked', () => {
    const everything = async () => JSON.stringify((await request(appAs(user(ALL))).get('/search?q=orders')).body) +
      JSON.stringify((await request(appAs(user(ALL))).get('/search?q=evt-1001')).body);

    it('never returns payloads, recipients, credentials or target URLs', async () => {
      const text = await everything();
      for (const secret of ['hunter2', 'tok-secret-1', 'acme.example', '+15551234567', '42', 'originalPayload', 'requestPayload', 'targetUrl']) {
        expect(text).not.toContain(secret);
      }
    });

    it('masks an address or number that appears in a name', async () => {
      const res = await request(appAs(user(ALL))).get('/search?q=notify');
      expect(JSON.stringify(res.body)).not.toContain('jane@example.com');
      expect(res.body.results[0].title).toBe('Notify [masked] on orders');
    });

    it('a restricted caller sees no values at all', async () => {
      const res = await request(appAs(user(['dashboard:view']))).get('/search?q=orders');
      expect(res.body.results).toEqual([]);
      expect(JSON.stringify(res.body)).not.toMatch(/Acme|evt-1001/);
    });
  });

  describe('nothing sensitive in links, URLs, logs or analytics', () => {
    it('links hold only the record id, never the search term', async () => {
      const res = await request(appAs(user(ALL))).get('/search?q=Orders%20to%20Acme');
      for (const result of res.body.results) {
        expect(result.link).toMatch(/^\/[a-z-]+\/[A-Za-z0-9_-]+$/);
        expect(result.link.toLowerCase()).not.toContain('orders');
        expect(result.link).not.toContain('?');
      }
    });

    it('the term is kept out of the request log line', () => {
      const logged = safeRequestUrl({ originalUrl: '/api/v1/search?q=jane%40example.com&orgId=1' });
      expect(logged).not.toContain('jane');
      expect(logged).toContain('orgId=1');
    });

    it('the term is not echoed in the response', async () => {
      const res = await request(appAs(user(ALL))).get('/search?q=zzz-unlikely');
      expect(JSON.stringify(res.body)).not.toContain('zzz-unlikely');
    });

    it('the term is gone from the request by the time anything else could log it', async () => {
      const seen = [];
      const app = express();
      app.use((req, _res, next) => { req.user = user(ALL); req.orgId = 1; next(); });
      app.use((req, res, next) => { res.on('finish', () => seen.push(req.query, req.originalUrl, req.url)); next(); });
      app.use('/search', router);
      await request(app).get('/search?q=orders&orgId=1');
      expect(JSON.stringify(seen)).not.toContain('orders');
      expect(JSON.stringify(seen)).toContain('orgId=1');
    });

    it('also answers a POST body, so a client can keep the term out of the URL altogether', async () => {
      const res = await request(appAs(user(ALL))).post('/search').send({ q: 'orders' });
      expect(res.status).toBe(200);
      expect(res.body.results.length).toBeGreaterThan(0);
    });
  });

  describe('recipient and identifier lookups', () => {
    it.each(['jane@example.com', '+1 (555) 123-4567', '5551234567'])('does not search for the personal identifier %s, and logs that someone tried', async (term) => {
      const res = await request(appAs(user(ALL))).post('/search').send({ q: term });
      expect(res.status).toBe(200);
      expect(res.body.results).toEqual([]);
      expect(res.body.restricted).toMatchObject({ reason: 'IDENTIFIER_NOT_SEARCHABLE' });
      expect(mockAudit).toHaveBeenCalledTimes(1);
      const entry = mockAudit.mock.calls[0][0];
      expect(entry).toMatchObject({ action: 'search.sensitive_lookup', orgId: 1 });
      expect(JSON.stringify(entry)).not.toContain(term);
      expect(JSON.stringify(entry)).not.toMatch(/jane|5551234567/);
    });

    it('does not log ordinary searches as sensitive', async () => {
      await request(appAs(user(ALL))).get('/search?q=orders');
      expect(mockAudit).not.toHaveBeenCalled();
    });
  });

  describe('broad queries are limited', () => {
    it('a two-letter term only matches exact ids, not names', async () => {
      const res = await request(appAs(user(ALL))).get('/search?q=or');
      expect(res.body.results).toEqual([]);
      expect(res.body.limited).toBe(true);
    });

    it('caps each kind and the total', async () => {
      mockData.integration_configs = Array.from({ length: 30 }, (_, i) => ({ _id: `int-x${i}`, orgId: 1, name: `Orders batch ${i}`, direction: 'OUTBOUND', isActive: true }));
      const res = await request(appAs(user(ALL))).get('/search?q=orders');
      expect(res.body.results.length).toBeLessThanOrEqual(5);
    });

    it('slows a caller who searches too fast', async () => {
      const app = appAs(user(ALL));
      let last;
      for (let i = 0; i < 31; i += 1) last = await request(app).get('/search?q=orders');
      expect(last.status).toBe(429);
      expect((await request(appAs(user(ALL, 'someone-else'))).get('/search?q=orders')).status).toBe(200);
    });
  });

  it('refuses API keys and portal sessions', async () => {
    expect((await request(appAs({ id: 'k', role: 'API_KEY', orgId: 1 })).get('/search?q=orders')).status).toBe(403);
    expect((await request(appAs({ ...user(ALL), isPortalSession: true })).get('/search?q=orders')).status).toBe(403);
  });
});

describe('record ids', () => {
  it('matches a 24-character id as the stored ObjectId too, so a pasted delivery id is found', async () => {
    mockFilters.length = 0;
    search.resetLimiter();
    const id = '6b2501327383bc36f7a6c557';
    await search.runSearch({ orgId: 1, user: user(ALL), rawTerm: id });
    const logs = mockFilters.find((f) => f.name === 'execution_logs');
    const ids = logs.filter.$or.filter((clause) => '_id' in clause).map((clause) => clause._id);
    expect(ids).toContain(id);
    expect(ids.some((value) => value && value.objectIdOf === id)).toBe(true);
    expect(logs.filter.orgId).toBe(1);
  });
});
