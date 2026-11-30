'use strict';

const express = require('express');
const request = require('supertest');

describe('examples API authorization and tenant boundaries', () => {
  let app;
  let getOrgIntegration;
  let addIntegration;
  let deliverToIntegration;
  let findOne;

  beforeEach(() => {
    jest.resetModules();
    process.env.DEMO_TARGET_ENABLED = 'true';
    findOne = jest.fn().mockResolvedValue(null);
    getOrgIntegration = jest.fn(async (orgId, id) => String(orgId) === '1' && id === 'inside-org' ? {
      id, name: 'Example: Simple webhook', type: 'gallery.simple', eventType: 'gallery.simple', direction: 'OUTBOUND',
      isActive: true, galleryExampleId: 'simple-webhook', targetUrl: 'http://demo.invalid/demo-target/echo',
    } : null);
    addIntegration = jest.fn(async (orgId, value) => ({ id: 'created-id', name: value.name, eventType: value.eventType, direction: value.direction, isActive: true }));
    deliverToIntegration = jest.fn(async () => ({ status: 'SUCCESS', logId: 'delivery-log-1' }));
    jest.doMock('../../src/mongodb', () => ({ getDbSafe: async () => ({ collection: () => ({ findOne }) }) }));
    jest.doMock('../../src/data/integrations', () => ({ getOrgIntegration, addIntegration }));
    jest.doMock('../../src/processor/delivery-engine', () => ({ deliverToIntegration }));
    jest.doMock('../../src/services/audit-logger', () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }));
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: 'user-1', role: req.header('x-role') || 'ORG_ADMIN', orgId: Number(req.header('x-org') || 1) };
      req.orgId = Number(req.header('x-org') || 1);
      next();
    });
    app.use('/api/v1/examples', require('../../src/routes/examples'));
  });

  afterAll(() => { delete process.env.DEMO_TARGET_ENABLED; });

  test('lists catalog without tenant-specific data', async () => {
    const response = await request(app).get('/api/v1/examples');
    expect(response.status).toBe(200);
    expect(response.body.examples).toHaveLength(10);
  });

  test('viewer cannot install', async () => {
    const response = await request(app).post('/api/v1/examples/simple-webhook/install').set('x-role', 'VIEWER');
    expect(response.status).toBe(403);
    expect(addIntegration).not.toHaveBeenCalled();
  });

  test('install is idempotent within the caller organization', async () => {
    findOne.mockResolvedValueOnce({ _id: { toString: () => 'inside-org' } });
    const response = await request(app).post('/api/v1/examples/simple-webhook/install');
    expect(response.status).toBe(200);
    expect(response.body.existing).toBe(true);
    expect(addIntegration).not.toHaveBeenCalled();
    expect(findOne).toHaveBeenCalledWith({ orgId: 1, galleryExampleId: 'simple-webhook' });
  });

  test('run cannot access an installation in another organization', async () => {
    const response = await request(app).post('/api/v1/examples/simple-webhook/run').set('x-org', '2').send({ integrationId: 'inside-org' });
    expect(response.status).toBe(404);
    expect(getOrgIntegration).toHaveBeenCalledWith(2, 'inside-org');
    expect(deliverToIntegration).not.toHaveBeenCalled();
  });

  test('run returns the real pipeline delivery log id', async () => {
    const response = await request(app).post('/api/v1/examples/simple-webhook/run').send({ integrationId: 'inside-org' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ logId: 'delivery-log-1', status: 'SUCCESS', traceUrl: '/logs/delivery-log-1' });
    expect(deliverToIntegration).toHaveBeenCalledTimes(1);
  });
});
