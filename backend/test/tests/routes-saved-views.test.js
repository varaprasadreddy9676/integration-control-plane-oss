'use strict';

const express = require('express');
const request = require('supertest');

const mockViews = { list: jest.fn(), get: jest.fn(), create: jest.fn(), update: jest.fn(), remove: jest.fn() };
jest.mock('../../src/data/saved-views', () => mockViews);

const router = require('../../src/routes/saved-views');
const errorHandler = require('../../src/middleware/error-handler');

const appAs = (user, orgId = 1) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; req.orgId = orgId; next(); });
  app.use('/saved-views', router);
  app.use(errorHandler);
  return app;
};

describe('saved views routes (issue #38)', () => {
  beforeEach(() => { jest.clearAllMocks(); mockViews.list.mockResolvedValue([]); mockViews.create.mockResolvedValue({ id: 'v1' }); });

  it('always scopes to the caller\'s own user and organization, ignoring any other in the request', async () => {
    await request(appAs({ id: 'u1', role: 'ORG_ADMIN', orgId: 1 })).get('/saved-views?list=logs&orgId=2');
    expect(mockViews.list).toHaveBeenCalledWith({ orgId: 1, userId: 'u1', list: 'logs' });
    await request(appAs({ id: 'u1', role: 'ORG_ADMIN', orgId: 1 })).post('/saved-views').send({ list: 'logs', name: 'x', orgId: 2, ownerId: 'u9' });
    expect(mockViews.create).toHaveBeenCalledWith(expect.objectContaining({ orgId: 1, userId: 'u1' }));
  });

  it('says whether the caller may share: an organization admin can, a viewer cannot', async () => {
    const admin = await request(appAs({ id: 'u1', role: 'ORG_ADMIN', orgId: 1 })).get('/saved-views?list=logs');
    const viewer = await request(appAs({ id: 'u2', role: 'VIEWER', orgId: 1 })).get('/saved-views?list=logs');
    expect(admin.body.canShare).toBe(true);
    expect(viewer.body.canShare).toBe(false);
  });

  it('passes the share permission to the store, so sharing is refused without it', async () => {
    await request(appAs({ id: 'u2', role: 'VIEWER', orgId: 1 })).post('/saved-views').send({ list: 'logs', name: 'x', shared: true });
    expect(mockViews.create).toHaveBeenCalledWith(expect.objectContaining({ canShare: false }));
  });

  it('needs a list, and does not serve API keys', async () => {
    expect((await request(appAs({ id: 'u1', role: 'ORG_ADMIN', orgId: 1 })).get('/saved-views')).status).toBe(400);
    expect((await request(appAs({ id: 'k1', role: 'API_KEY', orgId: 1 })).get('/saved-views?list=logs')).status).toBe(403);
  });
});
