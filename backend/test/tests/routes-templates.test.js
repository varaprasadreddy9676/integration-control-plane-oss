'use strict';

/**
 * Templates route integration tests
 * Tests CRUD operations for /api/v1/templates
 */

const express = require('express');
const request = require('supertest');

const mockTemplateDoc = {
  _id: { toString: () => 'template-123' },
  id: 'custom_template-123',
  orgId: 1,
  name: 'Webhook Template',
  category: 'webhooks',
  eventType: 'order.created',
  targetUrl: 'https://example.com/webhook',
  httpMethod: 'POST',
  authType: 'NONE',
  headers: {},
  timeoutMs: 15000,
  retryCount: 3,
  isActive: true,
  createdAt: new Date()
};

jest.mock('../../src/mongodb', () => ({
  getDb: jest.fn(),
  getDbSafe: jest.fn(),
  isConnected: jest.fn(() => true)
}));

jest.mock('../../src/db', () => ({
  isConfigured: jest.fn(() => false),
  ping: jest.fn(async () => false)
}));

jest.mock('../../src/data/store', () => ({
  initStore: jest.fn(async () => {}),
  getTenant: jest.fn(() => null),
  findTenantByChildRid: jest.fn(() => null)
}));

jest.mock('../../src/logger', () => ({
  log: jest.fn(),
  logError: jest.fn(),
  requestLogger: (_req, _res, next) => next(),
  setDb: jest.fn(),
  closeLogStreams: jest.fn()
}));

jest.mock('../../src/config', () => ({
  api: { basePrefix: '/api/v1' },
  security: { jwtSecret: 'test-secret' },
  worker: {}
}));

jest.mock('../../src/middleware/rate-limit', () => (_req, _res, next) => next());
jest.mock('../../src/middleware/request-id', () => (req, _res, next) => { req.id = 'req-test-id'; next(); });

jest.mock('../../src/middleware/audit', () => ({
  auditTemplate: {
    created: jest.fn(async () => {}),
    updated: jest.fn(async () => {}),
    deleted: jest.fn(async () => {})
  }
}));

const mockDataModule = {
  listCustomTemplates: jest.fn(async () => [mockTemplateDoc]),
  getCustomTemplate: jest.fn(async () => mockTemplateDoc),
  createTemplate: jest.fn(async () => mockTemplateDoc),
  updateTemplate: jest.fn(async () => mockTemplateDoc),
  deleteTemplate: jest.fn(async () => true),
  addIntegration: jest.fn(async () => ({ id: 'integration-123' })),
  listIntegrations: jest.fn(async () => [])
};
jest.mock('../../src/data', () => mockDataModule);

const mockTemplatesModule = {
  getTemplateCategories: jest.fn(async () => ['webhooks', 'api']),
  getTemplatesByCategory: jest.fn(async () => [mockTemplateDoc]),
  validateTemplate: jest.fn(async () => ({ valid: true, template: mockTemplateDoc, warnings: [] })),
  createIntegrationFromTemplate: jest.fn(async () => ({ name: 'Integration' })),
  getAllTemplates: jest.fn(async () => [mockTemplateDoc]),
  getTemplateById: jest.fn(async () => mockTemplateDoc)
};
jest.mock('../../src/data/templates', () => mockTemplatesModule);

function buildApp() {
  const app = express();
  app.use(express.json());

  app.use((req, _res, next) => {
    req.orgId = 1;
    req.user = { id: 'test-org-admin', role: 'ORG_ADMIN', orgId: 1 };
    next();
  });

  const templatesRouter = require('../../src/routes/templates');
  const errorHandler = require('../../src/middleware/error-handler');

  app.use('/api/v1/templates', templatesRouter);
  app.use(errorHandler);
  return app;
}

describe('Templates Routes', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    app = buildApp();
  });

  describe('GET /api/v1/templates', () => {
    it('returns 200 with list of templates', async () => {
      const res = await request(app).get('/api/v1/templates');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('templates');
      expect(res.body).toHaveProperty('total');
      expect(Array.isArray(res.body.templates)).toBe(true);
    });

    it('filters by category', async () => {
      const res = await request(app).get('/api/v1/templates?category=webhooks');
      expect(res.status).toBe(200);
    });
  });

  describe('POST /api/v1/templates', () => {
    it('returns 201 when creating valid template', async () => {
      const res = await request(app)
        .post('/api/v1/templates')
        .send({
          name: 'New Template',
          category: 'webhooks',
          eventType: 'order.created',
          targetUrl: 'https://example.com',
          httpMethod: 'POST',
          authType: 'NONE'
        });

      expect(res.status).toBe(201);
      expect(res.body).toHaveProperty('message', 'Template created successfully');
      expect(res.body).toHaveProperty('template');
    });

    it('returns 400 when required fields missing', async () => {
      const res = await request(app)
        .post('/api/v1/templates')
        .send({ name: 'Incomplete' });

      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('error', 'Missing required fields');
      expect(res.body).toHaveProperty('required');
    });
  });

  describe('GET /api/v1/templates/:templateId', () => {
    it('returns 200 when template exists', async () => {
      const res = await request(app).get('/api/v1/templates/template-123');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('template');
    });

    it('returns 404 when template not found', async () => {
      mockDataModule.getCustomTemplate.mockResolvedValueOnce(null);
      const res = await request(app).get('/api/v1/templates/nonexistent');
      expect(res.status).toBe(404);
      expect(res.body).toHaveProperty('code', 'TEMPLATE_NOT_FOUND');
    });
  });

  describe('PUT /api/v1/templates/:templateId', () => {
    it('returns 200 when updating custom template without custom_ prefix', async () => {
      mockDataModule.getCustomTemplate.mockResolvedValueOnce({ ...mockTemplateDoc, id: '65f000000000000000000001', isCustom: true });
      const res = await request(app)
        .put('/api/v1/templates/65f000000000000000000001')
        .send({ name: 'Updated Template' });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('message', 'Template updated successfully');
    });

    it('returns 403 when trying to update built-in template', async () => {
      mockDataModule.getCustomTemplate.mockResolvedValueOnce({ ...mockTemplateDoc, id: 'builtin_123', isBuiltIn: true, isCustom: false });
      const res = await request(app)
        .put('/api/v1/templates/builtin_123')
        .send({ name: 'Updated' });

      expect(res.status).toBe(403);
      expect(res.body).toHaveProperty('code', 'FORBIDDEN');
    });

    it('returns 404 when custom template not found', async () => {
      mockDataModule.getCustomTemplate.mockResolvedValueOnce(null);
      const res = await request(app)
        .put('/api/v1/templates/65f000000000000000000999')
        .send({ name: 'Updated' });

      expect(res.status).toBe(404);
    });
  });

  describe('DELETE /api/v1/templates/:templateId', () => {
    it('returns 200 when deleting custom template without custom_ prefix', async () => {
      mockDataModule.getCustomTemplate.mockResolvedValueOnce({ ...mockTemplateDoc, id: '65f000000000000000000001', isCustom: true });
      const res = await request(app).delete('/api/v1/templates/65f000000000000000000001');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('message', 'Template deleted successfully');
    });

    it('returns 403 when trying to delete built-in template', async () => {
      mockDataModule.getCustomTemplate.mockResolvedValueOnce({ ...mockTemplateDoc, id: 'builtin_123', isBuiltIn: true, isCustom: false });
      const res = await request(app).delete('/api/v1/templates/builtin_123');
      expect(res.status).toBe(403);
    });

    it('returns 404 when custom template not found', async () => {
      mockDataModule.getCustomTemplate.mockResolvedValueOnce(null);
      const res = await request(app).delete('/api/v1/templates/65f000000000000000000999');
      expect(res.status).toBe(404);
    });
  });

  describe('inactive visibility and safe create defaults', () => {
    it('includes inactive templates in GET /api/v1/templates by default', async () => {
      mockDataModule.listCustomTemplates.mockResolvedValueOnce([
        { ...mockTemplateDoc, id: 't-on', isActive: true },
        { ...mockTemplateDoc, id: 't-off', isActive: false },
      ]);
      const res = await request(app).get('/api/v1/templates');
      expect(res.status).toBe(200);
      expect(res.body.templates.map((t) => t.id)).toEqual(['t-on', 't-off']);
    });

    it('creates integrations switched off from a template and normalizes legacy auth/event fields', async () => {
      mockDataModule.getCustomTemplate.mockResolvedValueOnce({
        ...mockTemplateDoc,
        authType: 'BASIC_AUTH',
        eventType: ['PATIENT_CREATED', 'PATIENT_UPDATED'],
      });
      const res = await request(app)
        .post('/api/v1/templates/65f000000000000000000001/create')
        .send({ name: 'Created from template' });

      expect(res.status).toBe(201);
      expect(res.body.message).toMatch(/turned off/i);
      expect(mockDataModule.addIntegration).toHaveBeenCalledWith(
        1,
        expect.objectContaining({
          isActive: false,
          outgoingAuthType: 'BASIC',
          eventType: 'PATIENT_CREATED',
        })
      );
    });
  });

  describe('template credentials', () => {
    const secretTemplate = {
      ...mockTemplateDoc,
      targetUrl: 'https://api.example.com/hook?token=url-secret',
      authType: 'BEARER',
      authConfig: { token: 'auth-secret' },
      headers: { Authorization: 'header-secret', 'X-Trace': 'plain' },
    };

    it('masks credentials when listing and reading templates', async () => {
      mockDataModule.listCustomTemplates.mockResolvedValueOnce([secretTemplate]);
      mockDataModule.getCustomTemplate.mockResolvedValueOnce(secretTemplate);
      const list = await request(app).get('/api/v1/templates');
      const one = await request(app).get('/api/v1/templates/custom_template-123');
      for (const body of [list.body, one.body]) {
        expect(JSON.stringify(body)).not.toMatch(/url-secret|auth-secret|header-secret/);
      }
      expect(one.body.template.headers['X-Trace']).toBe('plain');
    });

    it('keeps the stored credentials when a masked template is saved back', async () => {
      mockDataModule.getCustomTemplate.mockResolvedValueOnce(secretTemplate);
      const masked = (await request(app).get('/api/v1/templates/custom_template-123')).body.template;
      mockDataModule.getCustomTemplate.mockResolvedValueOnce(secretTemplate);
      const res = await request(app).put('/api/v1/templates/custom_template-123').send(masked);
      expect(res.status).toBe(200);
      const saved = mockDataModule.updateTemplate.mock.calls[0][2];
      expect(saved.targetUrl).toBe(secretTemplate.targetUrl);
      expect(saved.authConfig).toEqual(secretTemplate.authConfig);
      expect(saved.headers).toEqual(secretTemplate.headers);
    });

    it('creates an integration with the stored credentials from masked overrides', async () => {
      mockDataModule.getCustomTemplate.mockResolvedValue(secretTemplate);
      const masked = (await request(app).get('/api/v1/templates/custom_template-123')).body.template;
      const res = await request(app)
        .post('/api/v1/templates/custom_template-123/create')
        .send({ targetUrl: masked.targetUrl, outgoingAuthConfig: masked.authConfig });
      mockDataModule.getCustomTemplate.mockResolvedValue(mockTemplateDoc);
      expect(res.status).toBe(201);
      const created = mockDataModule.addIntegration.mock.calls[0][1];
      expect(created.targetUrl).toBe(secretTemplate.targetUrl);
      expect(created.outgoingAuthConfig).toEqual(secretTemplate.authConfig);
    });

    it('rejects a masked value with nothing stored behind it', async () => {
      const res = await request(app)
        .put('/api/v1/templates/custom_template-123')
        .send({ name: 'x', targetUrl: 'https://api.example.com/hook?token=********' });
      expect(res.status).toBe(400);
      expect(mockDataModule.updateTemplate).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/v1/templates/categories', () => {
    it('returns 200 with template categories', async () => {
      const res = await request(app).get('/api/v1/templates/categories');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('categories');
    });
  });
});
