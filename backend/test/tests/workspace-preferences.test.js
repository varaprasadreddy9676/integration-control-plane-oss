'use strict';

/**
 * Workspace preferences tests (Issue #27)
 * Keyed by (userId, orgId, view) — two users, two organizations, no leakage.
 */

const express = require('express');
const request = require('supertest');

// In-memory MongoDB collection double backed by a real Map keyed by _id
const docs = new Map();
let seq = 1;

function matchesFilter(doc, filter = {}) {
  return Object.entries(filter).every(([key, value]) => doc[key] === value);
}

const mockCollection = {
  findOne: jest.fn(async (filter) => {
    for (const doc of docs.values()) {
      if (matchesFilter(doc, filter)) return { ...doc };
    }
    return null;
  }),
  find: jest.fn((filter = {}) => ({
    sort: jest.fn(() => ({
      toArray: jest.fn(async () =>
        Array.from(docs.values())
          .filter((doc) => matchesFilter(doc, filter))
          .map((doc) => ({ ...doc }))
      ),
    })),
    toArray: jest.fn(async () =>
      Array.from(docs.values())
        .filter((doc) => matchesFilter(doc, filter))
        .map((doc) => ({ ...doc }))
    ),
  })),
  findOneAndUpdate: jest.fn(async (filter, update, options = {}) => {
    let existing = null;
    for (const doc of docs.values()) {
      if (matchesFilter(doc, filter)) {
        existing = doc;
        break;
      }
    }

    if (!existing && !options.upsert) {
      return { value: null };
    }

    const next = existing ? { ...existing } : { _id: `pref_${seq++}`, ...filter };
    if (update.$setOnInsert && !existing) {
      Object.assign(next, update.$setOnInsert);
    }
    if (update.$set) {
      Object.assign(next, update.$set);
    }
    docs.set(next._id, next);
    return { value: { ...next } };
  }),
  deleteOne: jest.fn(async (filter) => {
    for (const [id, doc] of docs.entries()) {
      if (matchesFilter(doc, filter)) {
        docs.delete(id);
        return { deletedCount: 1 };
      }
    }
    return { deletedCount: 0 };
  }),
  deleteMany: jest.fn(async (filter) => {
    let deletedCount = 0;
    for (const [id, doc] of docs.entries()) {
      if (matchesFilter(doc, filter)) {
        docs.delete(id);
        deletedCount += 1;
      }
    }
    return { deletedCount };
  }),
};

jest.mock('../../src/mongodb', () => ({
  getDb: jest.fn(() => ({ collection: () => mockCollection })),
  getDbSafe: jest.fn(async () => ({ collection: () => mockCollection })),
  isConnected: jest.fn(() => true),
  toObjectId: jest.fn((v) => v),
}));

jest.mock('../../src/logger', () => ({
  log: jest.fn(),
  logError: jest.fn(),
}));

const { ForbiddenError, UnauthorizedError } = require('../../src/utils/errors');

function buildApp() {
  const workspacePreferencesRouter = require('../../src/routes/workspace-preferences');
  const app = express();
  app.use(express.json());

  // Simulate authenticated user + org middleware matching auth.js contract
  app.use((req, _res, next) => {
    const userId = req.header('x-test-user-id');
    const role = req.header('x-test-user-role') || 'ORG_USER';
    const userOrgId = req.header('x-test-user-org-id') ? Number(req.header('x-test-user-org-id')) : null;
    const queryOrgId = req.query.orgId ? Number(req.query.orgId) : null;

    if (!userId) {
      return next(new UnauthorizedError('Authentication required'));
    }

    req.user = {
      id: userId,
      email: `${userId}@example.com`,
      role,
      orgId: userOrgId,
    };

    if (role !== 'SUPER_ADMIN' && role !== 'ADMIN') {
      if (queryOrgId && userOrgId && queryOrgId !== userOrgId) {
        return next(new ForbiddenError('You do not have access to this organization'));
      }
      if (userOrgId) req.orgId = userOrgId;
    } else if (queryOrgId) {
      req.orgId = queryOrgId;
    } else if (userOrgId) {
      req.orgId = userOrgId;
    }

    return next();
  });

  app.use('/api/v1/workspace-preferences', workspacePreferencesRouter);
  app.use((err, _req, res, _next) => {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'ERROR' });
  });
  return app;
}

describe('workspace preferences: two users, two organizations, no leakage', () => {
  beforeEach(() => {
    docs.clear();
    seq = 1;
    jest.clearAllMocks();
  });

  it('isolates preferences across two users in the same organization and across two organizations for the same user', async () => {
    const app = buildApp();

    // User A saves preferences in Org 101 for view "logs"
    const saveUserAOrg101 = await request(app)
      .put('/api/v1/workspace-preferences/logs?orgId=101')
      .set('x-test-user-id', 'user-alpha')
      .set('x-test-user-role', 'SUPER_ADMIN')
      .send({
        filters: { status: 'FAILED', direction: 'OUTBOUND', dateRangePreset: 'last7d' },
        columns: {
          visibility: { eventType: true, direction: false },
          order: ['createdAt', 'integrationName', 'status'],
          widths: { integrationName: 240 },
        },
        inspector: { size: 58, section: 'response' },
        recentlyViewed: [
          {
            id: 'del-101-1',
            type: 'delivery',
            title: 'Orders webhook delivery',
            path: '/logs/del-101-1',
            viewedAt: '2026-12-18T10:00:00.000Z',
          },
        ],
      });

    expect(saveUserAOrg101.status).toBe(200);
    expect(saveUserAOrg101.body.preferences.filters).toEqual({
      status: 'FAILED',
      direction: 'OUTBOUND',
      dateRangePreset: 'last7d',
    });

    // User B in the SAME Org 101 must NOT see User A's preferences
    const readUserBOrg101 = await request(app)
      .get('/api/v1/workspace-preferences/logs?orgId=101')
      .set('x-test-user-id', 'user-beta')
      .set('x-test-user-role', 'ORG_USER')
      .set('x-test-user-org-id', '101');

    expect(readUserBOrg101.status).toBe(200);
    expect(readUserBOrg101.body.preferences).toEqual({
      filters: {},
      columns: { visibility: {}, order: [], widths: {} },
      inspector: {},
      recentlyViewed: [],
    });

    // User A switches to Org 202 — must NOT see Org 101's preferences
    const readUserAOrg202 = await request(app)
      .get('/api/v1/workspace-preferences/logs?orgId=202')
      .set('x-test-user-id', 'user-alpha')
      .set('x-test-user-role', 'SUPER_ADMIN');

    expect(readUserAOrg202.status).toBe(200);
    expect(readUserAOrg202.body.preferences).toEqual({
      filters: {},
      columns: { visibility: {}, order: [], widths: {} },
      inspector: {},
      recentlyViewed: [],
    });

    // User B saves different preferences in Org 101; User A saves different preferences in Org 202
    await request(app)
      .put('/api/v1/workspace-preferences/logs?orgId=101')
      .set('x-test-user-id', 'user-beta')
      .set('x-test-user-role', 'ORG_USER')
      .set('x-test-user-org-id', '101')
      .send({
        filters: { status: 'SUCCESS' },
        inspector: { size: 42, section: 'request' },
      });

    await request(app)
      .put('/api/v1/workspace-preferences/logs?orgId=202')
      .set('x-test-user-id', 'user-alpha')
      .set('x-test-user-role', 'SUPER_ADMIN')
      .send({
        filters: { status: 'RETRYING' },
        columns: { visibility: { eventType: false }, order: ['status', 'createdAt'], widths: { status: 140 } },
        recentlyViewed: [
          {
            id: 'del-202-9',
            type: 'delivery',
            title: 'Billing sync delivery',
            path: '/logs/del-202-9',
            viewedAt: '2026-12-18T11:00:00.000Z',
          },
        ],
      });

    // Re-read all three scopes and verify strict isolation
    const verifyA101 = await request(app)
      .get('/api/v1/workspace-preferences/logs?orgId=101')
      .set('x-test-user-id', 'user-alpha')
      .set('x-test-user-role', 'SUPER_ADMIN');
    const verifyB101 = await request(app)
      .get('/api/v1/workspace-preferences/logs?orgId=101')
      .set('x-test-user-id', 'user-beta')
      .set('x-test-user-role', 'ORG_USER')
      .set('x-test-user-org-id', '101');
    const verifyA202 = await request(app)
      .get('/api/v1/workspace-preferences/logs?orgId=202')
      .set('x-test-user-id', 'user-alpha')
      .set('x-test-user-role', 'SUPER_ADMIN');

    expect(verifyA101.body.preferences.filters).toEqual({ status: 'FAILED', direction: 'OUTBOUND', dateRangePreset: 'last7d' });
    expect(verifyA101.body.preferences.recentlyViewed.map((r) => r.id)).toEqual(['del-101-1']);

    expect(verifyB101.body.preferences.filters).toEqual({ status: 'SUCCESS' });
    expect(verifyB101.body.preferences.inspector).toEqual({ size: 42, section: 'request' });
    expect(verifyB101.body.preferences.recentlyViewed).toEqual([]);

    expect(verifyA202.body.preferences.filters).toEqual({ status: 'RETRYING' });
    expect(verifyA202.body.preferences.recentlyViewed.map((r) => r.id)).toEqual(['del-202-9']);
  });

  it('ignores spoofed userId in request body and denies org-bound users reading/writing another org', async () => {
    const app = buildApp();

    // User A attempts to write while supplying a spoofed userId for User B
    await request(app)
      .put('/api/v1/workspace-preferences/logs?orgId=101')
      .set('x-test-user-id', 'user-alpha')
      .set('x-test-user-role', 'ORG_ADMIN')
      .set('x-test-user-org-id', '101')
      .send({
        userId: 'user-beta',
        filters: { status: 'FAILED' },
      });

    // User B still sees empty preferences
    const resB = await request(app)
      .get('/api/v1/workspace-preferences/logs?orgId=101')
      .set('x-test-user-id', 'user-beta')
      .set('x-test-user-role', 'ORG_USER')
      .set('x-test-user-org-id', '101');
    expect(resB.body.preferences.filters).toEqual({});

    // Org-bound user for Org 101 cannot access Org 202 via query or body
    const crossOrgQuery = await request(app)
      .get('/api/v1/workspace-preferences/logs?orgId=202')
      .set('x-test-user-id', 'user-beta')
      .set('x-test-user-role', 'ORG_USER')
      .set('x-test-user-org-id', '101');
    expect(crossOrgQuery.status).toBe(403);

    const crossOrgBody = await request(app)
      .put('/api/v1/workspace-preferences/logs')
      .set('x-test-user-id', 'user-beta')
      .set('x-test-user-role', 'ORG_USER')
      .set('x-test-user-org-id', '101')
      .send({ orgId: 202, filters: { status: 'FAILED' } });
    expect(crossOrgBody.status).toBe(403);
  });

  it('strips secrets, payloads, credentials, and recipient values from saved preferences and recentlyViewed', async () => {
    const app = buildApp();

    const res = await request(app)
      .put('/api/v1/workspace-preferences/logs?orgId=101')
      .set('x-test-user-id', 'user-alpha')
      .set('x-test-user-role', 'ORG_ADMIN')
      .set('x-test-user-org-id', '101')
      .send({
        filters: {
          status: 'FAILED',
          secret: 'super-secret-value',
          password: 'password123',
          apiKey: 'ak_live_123456',
          credentials: { username: 'admin' },
          payload: { patient: 'Alice' },
          recipient: 'person@example.com',
          email: 'person@example.com',
          phone: '+15550109999',
          clientIp: '192.0.2.44',
          search: 'person@example.com',
        },
        recentlyViewed: [
          {
            id: 'int-1',
            type: 'integration',
            title: 'Partner webhook',
            subtitle: 'Contact person@example.com',
            path: '/integrations/int-1?token=secret-token&email=person@example.com',
            viewedAt: '2026-12-18T12:00:00.000Z',
          },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.preferences.filters).toEqual({ status: 'FAILED' });
    expect(res.body.preferences.recentlyViewed[0].path).toBe('/integrations/int-1');
    expect(res.body.preferences.recentlyViewed[0].subtitle).not.toContain('person@example.com');
  });

  it('appends and deduplicates recently viewed items per (userId, orgId, view)', async () => {
    const app = buildApp();

    await request(app)
      .post('/api/v1/workspace-preferences/integrations/recent?orgId=101')
      .set('x-test-user-id', 'user-alpha')
      .set('x-test-user-role', 'ORG_ADMIN')
      .set('x-test-user-org-id', '101')
      .send({
        id: 'int-1',
        type: 'integration',
        title: 'Orders webhook',
        path: '/integrations/int-1',
      });

    const res2 = await request(app)
      .post('/api/v1/workspace-preferences/integrations/recent?orgId=101')
      .set('x-test-user-id', 'user-alpha')
      .set('x-test-user-role', 'ORG_ADMIN')
      .set('x-test-user-org-id', '101')
      .send({
        id: 'int-2',
        type: 'integration',
        title: 'Invoices webhook',
        path: '/integrations/int-2',
      });

    expect(res2.status).toBe(200);
    expect(res2.body.preferences.recentlyViewed.map((i) => i.id)).toEqual(['int-2', 'int-1']);

    // Viewing int-1 again moves it to the top without duplicating
    const res3 = await request(app)
      .post('/api/v1/workspace-preferences/integrations/recent?orgId=101')
      .set('x-test-user-id', 'user-alpha')
      .set('x-test-user-role', 'ORG_ADMIN')
      .set('x-test-user-org-id', '101')
      .send({
        id: 'int-1',
        type: 'integration',
        title: 'Orders webhook',
        path: '/integrations/int-1',
      });

    expect(res3.status).toBe(200);
    expect(res3.body.preferences.recentlyViewed.map((i) => i.id)).toEqual(['int-1', 'int-2']);
  });
});
