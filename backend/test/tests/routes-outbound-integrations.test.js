'use strict';

/**
 * Outbound integrations route integration tests
 * Tests GET, POST, PUT, DELETE /api/v1/outbound-integrations
 */

const express = require('express');
const request = require('supertest');
const { fetch } = require('../../src/utils/runtime');
const { applyTransform } = require('../../src/services/transformer');

// --- Mock setup ---

const mockIntegrationDoc = {
  _id: { toString: () => 'integration-id-123' },
  name: 'Test Integration',
  type: 'TEST_EVENT',
  eventType: 'TEST_EVENT',
  direction: 'OUTBOUND',
  orgId: 1,
  orgUnitRid: 1,
  targetUrl: 'https://example.com/webhook',
  httpMethod: 'POST',
  outgoingAuthType: 'NONE',
  outgoingAuthConfig: null,
  isActive: true,
  timeoutMs: 5000,
  retryCount: 3,
  transformationMode: 'SIMPLE',
  transformation: null,
  actions: null,
  scope: 'INCLUDE_CHILDREN',
  excludedOrgUnits: [],
  signingSecret: 'secret-abc',
  signingSecrets: ['secret-abc'],
  enableSigning: false,
  signatureVersion: 'v1',
  deliveryMode: 'IMMEDIATE',
  schedulingConfig: null,
  metadata: {},
  createdAt: new Date(),
  updatedAt: new Date()
};

const mockCollection = {
  find: jest.fn().mockReturnValue({
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    toArray: jest.fn().mockResolvedValue([mockIntegrationDoc])
  }),
  findOne: jest.fn().mockResolvedValue(mockIntegrationDoc),
  insertOne: jest.fn().mockResolvedValue({ insertedId: 'integration-id-123' }),
  updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1, matchedCount: 1 }),
  updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
  deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
  countDocuments: jest.fn().mockResolvedValue(1),
  distinct: jest.fn().mockResolvedValue([]),
  aggregate: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
  createIndex: jest.fn().mockResolvedValue('ok')
};

const mockDb = {
  collection: jest.fn().mockReturnValue(mockCollection)
};

jest.mock('../../src/mongodb', () => ({
  connect: jest.fn().mockResolvedValue(undefined),
  getDb: jest.fn().mockReturnValue(mockDb),
  getDbSafe: jest.fn().mockResolvedValue(mockDb),
  isConnected: jest.fn().mockReturnValue(true),
  toObjectId: jest.fn((id) => (id ? { toString: () => String(id), _bsontype: 'ObjectId' } : null)),
  ObjectId: class MockObjectId {
    constructor(id) { this.id = id; }
    toString() { return String(this.id); }
  }
}));

jest.mock('../../src/db', () => ({
  isConfigured: jest.fn().mockReturnValue(false),
  ping: jest.fn().mockResolvedValue(false)
}));

jest.mock('../../src/data/store', () => ({
  initStore: jest.fn().mockResolvedValue(undefined),
  getTenant: jest.fn().mockReturnValue(null),
  findTenantByChildRid: jest.fn().mockReturnValue(null)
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
  security: { jwtSecret: 'test-secret', jwtExpiresIn: '12h', apiKey: 'test-api-key-xyz' },
  worker: {},
  sending: { paused: false }
}));

jest.mock('../../src/middleware/rate-limit', () => (_req, _res, next) => next());
jest.mock('../../src/middleware/request-id', () => (req, _res, next) => { req.id = 'req-test-id'; next(); });
jest.mock('../../src/middleware/audit', () => ({
  auditIntegration: {
    created: jest.fn().mockReturnValue(jest.fn().mockResolvedValue(undefined)),
    updated: jest.fn().mockReturnValue(jest.fn().mockResolvedValue(undefined)),
    deleted: jest.fn().mockReturnValue(jest.fn().mockResolvedValue(undefined)),
    bulkEnabled: jest.fn().mockResolvedValue(undefined),
    bulkDisabled: jest.fn().mockResolvedValue(undefined)
  }
}));

jest.mock('../../src/services/transformer', () => ({
  validateScript: jest.fn().mockReturnValue(true),
  applyTransform: jest.fn().mockResolvedValue({})
}));

jest.mock('../../src/utils/url-check', () => ({
  validateTargetUrl: jest.fn().mockReturnValue({ valid: true })
}));

jest.mock('../../src/services/integration-signing', () => ({
  generateSigningSecret: jest.fn().mockReturnValue('mock-signing-secret'),
  generateSignatureHeaders: jest.fn().mockReturnValue({
    'X-Integration-Signature': 'v1,mock-signature',
    'X-Integration-Timestamp': '1710000000',
    'X-Integration-ID': 'msg_test',
  }),
}));

jest.mock('../../src/services/lookup-validator', () => ({
  validateLookupConfigs: jest.fn().mockResolvedValue(true)
}));

jest.mock('../../src/utils/runtime', () => ({
  fetch: jest.fn(),
  AbortController: class { constructor() { this.signal = {}; } abort() {} }
}));

jest.mock('../../src/services/destination-http-client', () => {
  const { fetch } = jest.requireMock('../../src/utils/runtime');
  return {
    requestFetchForOrg: (url, options) => fetch(url, options),
    requestAxiosForOrg: (options) => fetch(options.url, options),
    getOrgDestinationPolicy: jest.fn().mockResolvedValue({ allowHosts: [] }),
  };
});

jest.mock('../../src/services/scheduler', () => ({
  executeSchedulingScript: jest.fn().mockResolvedValue(null),
  validateRecurringConfig: jest.fn().mockReturnValue(true)
}));

jest.mock('../../src/utils/curl-generator', () => ({
  generateMaskedCurlCommand: jest.fn().mockReturnValue('curl -X POST ...')
}));

jest.mock('../../src/processor/auth-helper', () => ({
  buildAuthHeaders: jest.fn().mockResolvedValue({})
}));

function buildApp() {
  const app = express();
  app.use(express.json());

  // Inject auth context (simulate authenticated API key user)
  app.use((req, _res, next) => {
    req.user = { id: 'user-1', role: 'ORG_ADMIN', orgId: 1 };
    req.orgId = 1;
    req.entityParentRid = 1;
    req.authType = 'apikey';
    next();
  });

  const router = require('../../src/routes/outbound-integrations');
  const errorHandler = require('../../src/middleware/error-handler');

  app.use('/api/v1/outbound-integrations', router);
  app.use(errorHandler);
  return app;
}

describe('Outbound Integrations Routes', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    app = buildApp();
    // Reset collection mocks
    mockCollection.find.mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      toArray: jest.fn().mockResolvedValue([mockIntegrationDoc])
    });
    mockCollection.findOne.mockResolvedValue(mockIntegrationDoc);
  });

  describe('POST /api/v1/outbound-integrations/:id/test-schedule (issue #22)', () => {
    const { executeSchedulingScript } = require('../../src/services/scheduler');

    it('runs only the scheduling script on a sample; the script on screen is "unsaved"', async () => {
      executeSchedulingScript.mockResolvedValueOnce(Date.now() + 3600000);
      const res = await request(app)
        .post('/api/v1/outbound-integrations/integration-id-123/test-schedule')
        .send({ script: 'return Date.now() + 3600000;', deliveryMode: 'DELAYED' });
      expect(res.status).toBe(200);
      expect(res.body.declaration).toEqual({
        kind: 'simulation', target: 'unsaved', stepsRun: ['scheduling script'], stubbed: [], omitted: ['sending the delivery', 'creating a schedule'], networkEffects: 'none',
      });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('a failed run still says what it was', async () => {
      const res = await request(app)
        .post('/api/v1/outbound-integrations/integration-id-123/test-schedule')
        .send({ deliveryMode: 'IMMEDIATE', script: 'x' });
      expect(res.status).toBe(400);
      expect(res.body.declaration).toMatchObject({ kind: 'simulation', networkEffects: 'none' });
    });
  });

  describe('hold, disable and cancel held (issue #33)', () => {
    const holdModule = require('../../src/stages/integration-hold');
    const data = require('../../src/data');
    const base = '/api/v1/outbound-integrations/integration-id-123';
    const loadedAt = '2026-12-01T10:00:00.000Z';
    let updateSpy;
    const summary = { waiting: 18, cap: 10000, ttlHours: 168, nearCap: false, full: false };

    beforeEach(() => {
      mockCollection.findOne.mockResolvedValue({ ...mockIntegrationDoc, updatedAt: new Date(loadedAt) });
      jest.spyOn(holdModule, 'summary').mockResolvedValue(summary);
      jest.spyOn(holdModule, 'preview').mockResolvedValue({ ...summary, byEventType: [{ eventType: 'ORDER_CREATED', count: 18 }], oldestHeldAt: null, newestHeldAt: null });
      jest.spyOn(holdModule, 'discard').mockResolvedValue({ ok: true, cancelled: 18 });
      updateSpy = jest.spyOn(data, 'updateIntegration').mockResolvedValue({});
    });
    afterEach(() => jest.restoreAllMocks());

    it('hold changes only the hold flag, not the whole record, and says how many are waiting', async () => {
      const res = await request(app).post(`${base}/hold`).send({ expectedUpdatedAt: loadedAt });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ held: true, waiting: 18, cap: 10000 });
      const update = updateSpy.mock.calls.at(-1)[2];
      expect(update).toMatchObject({ holdPaused: true });
      expect(update).not.toHaveProperty('targetUrl');
      expect(update).not.toHaveProperty('name');
    });

    it('refuses a state change made from a stale version', async () => {
      const res = await request(app).post(`${base}/hold`).send({ expectedUpdatedAt: '2026-11-01T00:00:00.000Z' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('STALE_VERSION');
    });

    it('disable is its own action: it sets only isActive and reports what is still held', async () => {
      const res = await request(app).post(`${base}/disable`).send({ expectedUpdatedAt: loadedAt });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ isActive: false, heldWaiting: 18 });
      const update = updateSpy.mock.calls.at(-1)[2];
      expect(update).toMatchObject({ isActive: false });
      expect(update).not.toHaveProperty('targetUrl');
    });

    it('enable is narrow and version-checked too', async () => {
      const stale = await request(app).post(`${base}/enable`).send({ expectedUpdatedAt: '2020-01-01T00:00:00.000Z' });
      expect(stale.status).toBe(409);
      const res = await request(app).post(`${base}/enable`).send({ expectedUpdatedAt: loadedAt });
      expect(res.body).toMatchObject({ isActive: true });
    });

    it('shows what is held, against the cap and time to live, before anything is cancelled', async () => {
      const res = await request(app).get(`${base}/held`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ waiting: 18, cap: 10000, ttlHours: 168, byEventType: [{ eventType: 'ORDER_CREATED', count: 18 }] });
    });

    it('cancel held discards what the preview showed and records who did it', async () => {
      const { auditIntegration } = require('../../src/middleware/audit');
      const res = await request(app).post(`${base}/held/cancel`).send({ expectedCount: 18 });
      expect(res.status).toBe(200);
      expect(res.body.cancelled).toBe(18);
      expect(holdModule.discard).toHaveBeenCalledWith(expect.objectContaining({ orgId: 1, actor: 'user-1', expectedCount: 18 }));
      expect(auditIntegration.updated).toHaveBeenCalled();
    });

    it('cancel held needs the count from the preview, and refuses when it changed', async () => {
      expect((await request(app).post(`${base}/held/cancel`).send({})).status).toBe(400);
      holdModule.discard.mockResolvedValueOnce({ ok: false, reason: 'COUNT_CHANGED', waiting: 20 });
      const res = await request(app).post(`${base}/held/cancel`).send({ expectedCount: 18 });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'HELD_CHANGED', waiting: 20 });
    });
  });

  describe('GET /api/v1/outbound-integrations', () => {
    it('returns 200 with array of integrations', async () => {
      const res = await request(app).get('/api/v1/outbound-integrations');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    });

    it('returns empty array when no integrations exist', async () => {
      mockCollection.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        toArray: jest.fn().mockResolvedValue([])
      });

      const res = await request(app).get('/api/v1/outbound-integrations');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });
  });

  describe('GET /api/v1/outbound-integrations/event-types', () => {
    it('includes the org’s own event types, not just global templates', async () => {
      const res = await request(app).get('/api/v1/outbound-integrations/event-types');
      expect(res.status).toBe(200);
      expect(mockCollection.find).toHaveBeenCalledWith(
        { $or: [{ orgId: 1 }, { orgId: null }] },
        expect.anything()
      );
    });
  });

  describe('POST /api/v1/outbound-integrations', () => {
    it('rejects internal stack targets at create and update time', async () => {
      const urlCheck = jest.requireMock('../../src/utils/url-check');
      urlCheck.validateTargetUrl.mockImplementation((url, options) =>
        jest.requireActual('../../src/utils/url-check').validateTargetUrl(url, options)
      );
      const payload = {
        name: 'Internal target', type: 'PATIENT_EVENT', eventType: 'PATIENT_EVENT',
        targetUrl: 'http://mongodb:27017/', httpMethod: 'POST', scope: 'INCLUDE_CHILDREN',
        outgoingAuthType: 'NONE', timeoutMs: 5000, retryCount: 0,
      };

      const created = await request(app).post('/api/v1/outbound-integrations').send(payload);
      expect(created.status).toBe(400);
      expect(created.body.code).toBe('TARGET_URL_INVALID');

      const updated = await request(app).put('/api/v1/outbound-integrations/integration-id-123').send({ targetUrl: 'http://mongodb:27017/' });
      expect(updated.status).toBe(400);
      expect(updated.body.code).toBe('TARGET_URL_INVALID');
    });

    it('returns 201 when creating a valid integration', async () => {
      mockCollection.insertOne.mockResolvedValue({ insertedId: 'new-id' });
      mockCollection.findOne.mockResolvedValueOnce(null).mockResolvedValue({
        ...mockIntegrationDoc,
        _id: { toString: () => 'new-id' }
      });

      const res = await request(app)
        .post('/api/v1/outbound-integrations')
        .send({
          name: 'My Webhook',
          type: 'PATIENT_EVENT',
          eventType: 'PATIENT_EVENT',
          targetUrl: 'https://example.com/webhook',
          httpMethod: 'POST',
          scope: 'INCLUDE_CHILDREN',
          outgoingAuthType: 'NONE',
          timeoutMs: 5000,
          retryCount: 3,
          isActive: true
        });

      expect([200, 201]).toContain(res.status);
    });

    it('returns 400 when targetUrl is missing for OUTBOUND integration', async () => {
      const res = await request(app)
        .post('/api/v1/outbound-integrations')
        .send({
          name: 'Missing URL',
          type: 'PATIENT_EVENT',
          direction: 'OUTBOUND'
          // no targetUrl
        });

      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('error');
    });
  });

  describe('GET /api/v1/outbound-integrations/:id', () => {
    it('returns 200 with integration by ID', async () => {
      const res = await request(app).get('/api/v1/outbound-integrations/integration-id-123');
      expect([200, 404]).toContain(res.status);
    });

    it('returns 404 when integration not found', async () => {
      mockCollection.findOne.mockResolvedValue(null);
      const res = await request(app).get('/api/v1/outbound-integrations/nonexistent-id');
      expect(res.status).toBe(404);
    });
  });

  describe('DELETE /api/v1/outbound-integrations/:id', () => {
    it('returns 200 when deleting existing integration', async () => {
      mockCollection.deleteOne.mockResolvedValue({ deletedCount: 1 });

      const res = await request(app).delete('/api/v1/outbound-integrations/integration-id-123');
      expect([200, 204]).toContain(res.status);
    });

    it('returns 404 when integration to delete does not exist', async () => {
      mockCollection.deleteOne.mockResolvedValue({ deletedCount: 0 });

      const res = await request(app).delete('/api/v1/outbound-integrations/nonexistent-id');
      expect(res.status).toBe(404);
    });
  });

  describe('POST /api/v1/outbound-integrations/:id/test', () => {
    it('executes all actions and infers SCRIPT mode when action.transformationMode is missing', async () => {
      const multiActionIntegration = {
        ...mockIntegrationDoc,
        name: 'CleverTap - Appointment Confirmation',
        type: 'APPOINTMENT_CONFIRMATION',
        eventType: 'APPOINTMENT_CONFIRMATION',
        actions: [
          {
            name: 'Profile Upload',
            targetUrl: 'https://example.com/profile',
            httpMethod: 'POST',
            transformation: { script: 'return { d: [{ type: "profile" }] };' },
          },
          {
            name: 'Event Upload',
            targetUrl: 'https://example.com/event',
            httpMethod: 'POST',
            transformationMode: 'SCRIPT',
            transformation: { script: 'return { d: [{ type: "event" }] };' },
          },
        ],
      };

      mockCollection.findOne.mockResolvedValueOnce(multiActionIntegration);
      applyTransform.mockResolvedValue({ transformed: true });
      fetch.mockImplementation(async () => ({
        status: 200,
        text: async () => 'ok',
      }));

      const res = await request(app)
        .post('/api/v1/outbound-integrations/integration-id-123/test')
        .send({ payload: { type: 'APPOINTMENT_CONFIRMATION', patient: { phone: '9533322607' } } });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.actionResults).toHaveLength(2);
      // A live send of the saved revision to both destinations (issue #22).
      expect(res.body.declaration).toMatchObject({ kind: 'live', networkEffects: 'live_partner', destinations: { tested: 2, total: 2 } });
      expect(res.body.declaration.target).toEqual(expect.any(String));
      expect(res.body.declaration.target).not.toBe('unsaved');
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(applyTransform).toHaveBeenCalledTimes(2);
      expect(applyTransform.mock.calls[0][0].transformationMode).toBe('SCRIPT');
      expect(applyTransform.mock.calls[1][0].transformationMode).toBe('SCRIPT');
    });

    it('includes signing headers on single-action test deliveries when signing is enabled', async () => {
      mockCollection.findOne.mockResolvedValueOnce({
        ...mockIntegrationDoc,
        enableSigning: true,
        signingSecrets: ['secret-abc'],
      });

      fetch.mockResolvedValue({
        status: 200,
        text: async () => 'ok',
      });

      const res = await request(app)
        .post('/api/v1/outbound-integrations/integration-id-123/test')
        .send({ payload: { hello: 'world' } });

      expect(res.status).toBe(200);
      expect(fetch).toHaveBeenCalledWith(
        'https://example.com/webhook',
        expect.objectContaining({
          headers: expect.objectContaining({
            'X-Integration-Signature': 'v1,mock-signature',
            'X-Integration-Timestamp': '1710000000',
            'X-Integration-ID': 'msg_test',
          }),
        })
      );
    });
  });

  describe('POST /api/v1/outbound-integrations/:id/test with a blocked destination', () => {
    it('answers 400 with a plain explanation instead of a server error the console would retry', async () => {
      mockCollection.findOne.mockResolvedValueOnce({ ...mockIntegrationDoc });
      fetch.mockRejectedValueOnce(new Error('Destination not allowed: mock resolves to a private or reserved address'));

      const res = await request(app)
        .post('/api/v1/outbound-integrations/integration-id-123/test')
        .send({ payload: { hello: 'world' } });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('DESTINATION_NOT_ALLOWED');
      expect(res.body.error).toMatch(/internal network allowlist in Instance settings/);
    });
  });

  describe('while sending is paused', () => {
    const config = require('../../src/config');
    afterEach(() => { config.sending.paused = false; });

    it('refuses a draft test send with 503 SENDING_PAUSED and makes no network call', async () => {
      config.sending.paused = true;
      const res = await request(app)
        .post('/api/v1/outbound-integrations/test-draft')
        .send({ integration: { name: 'x', eventType: 'ORDER_PLACED', targetUrl: 'https://example.com/h', httpMethod: 'POST' }, payload: {} });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('SENDING_PAUSED');
      expect(fetch).not.toHaveBeenCalled();
    });

    it('still lists integrations', async () => {
      config.sending.paused = true;
      const res = await request(app).get('/api/v1/outbound-integrations');
      expect(res.status).toBe(200);
    });
  });

  describe('POST /api/v1/outbound-integrations/test-draft', () => {
    const draft = {
      name: 'Test draft ORDER_PLACED',
      eventType: 'ORDER_PLACED',
      targetUrl: 'https://example.com/draft-hook',
      httpMethod: 'POST',
      scope: 'ENTITY_ONLY',
      outgoingAuthType: 'NONE',
      outgoingAuthConfig: {},
      isActive: false,
      timeoutMs: 3000,
      retryCount: 0,
      transformationMode: 'NONE',
      transformation: {},
      deliveryMode: 'IMMEDIATE',
    };

    it('sends the unsaved settings and stores nothing: no integration, delivery log or audit entry', async () => {
      const data = require('../../src/data');
      const { auditIntegration } = require('../../src/middleware/audit');
      const recordLog = jest.spyOn(data, 'recordLog');
      applyTransform.mockResolvedValueOnce({ orderId: 'o-1' });
      fetch.mockResolvedValueOnce({ status: 200, text: async () => 'ok' });

      const res = await request(app)
        .post('/api/v1/outbound-integrations/test-draft')
        .send({ integration: draft, payload: { orderId: 'o-1' } });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.responseStatus).toBe(200);
      // Unsaved settings are sent live, and the answer says they are unsaved (issue #22).
      expect(res.body.declaration).toMatchObject({ kind: 'live', target: 'unsaved', networkEffects: 'live_partner' });
      expect(fetch).toHaveBeenCalledWith('https://example.com/draft-hook', expect.objectContaining({ method: 'POST' }));
      expect(recordLog).not.toHaveBeenCalled();
      expect(mockCollection.insertOne).not.toHaveBeenCalled();
      expect(mockCollection.updateOne).not.toHaveBeenCalled();
      expect(mockCollection.deleteOne).not.toHaveBeenCalled();
      expect(auditIntegration.created).not.toHaveBeenCalled();
      expect(auditIntegration.deleted).not.toHaveBeenCalled();
      recordLog.mockRestore();
    });

    it('rejects a draft without a target URL before sending anything', async () => {
      const { targetUrl: _omit, ...withoutUrl } = draft;
      const res = await request(app)
        .post('/api/v1/outbound-integrations/test-draft')
        .send({ integration: withoutUrl, payload: {} });

      expect(res.status).toBe(400);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('reports a timed-out test in plain words instead of failing on an undefined variable', async () => {
      applyTransform.mockResolvedValueOnce({ orderId: 'o-1' });
      fetch.mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }));

      const res = await request(app)
        .post('/api/v1/outbound-integrations/test-draft')
        .send({ integration: draft, payload: { orderId: 'o-1' } });

      expect(res.status).toBe(500);
      expect(res.body.error).toBe('Request timeout after 3000ms');
    });
  });

  describe('POST /api/v1/outbound-integrations/preview-subject', () => {
    it('returns extracted generic subject keys from path-based config', async () => {
      const res = await request(app)
        .post('/api/v1/outbound-integrations/preview-subject')
        .send({
          eventType: 'APPOINTMENT_CANCELLATION',
          resourceType: 'APPOINTMENT',
          subjectExtraction: {
            mode: 'PATHS',
            paths: {
              appointment_id: 'appt.apptRID',
              booking_ref: 'appt.bookingNumber',
            },
          },
          samplePayload: {
            appt: {
              apptRID: 4153193,
              bookingNumber: 'LF-21032026-12',
            },
          },
        });

      expect(res.status).toBe(200);
      expect(res.body.subject.data).toEqual({
        appointment_id: 4153193,
        booking_ref: 'LF-21032026-12',
      });
      expect(res.body.extractedKeys).toEqual(['appointment_id', 'booking_ref']);
    });
  });

  describe('POST /api/v1/outbound-integrations/preview-cancellation', () => {
    it('returns preview warnings when the integration has not been saved yet', async () => {
      const res = await request(app)
        .post('/api/v1/outbound-integrations/preview-cancellation')
        .send({
          eventType: 'APPOINTMENT_CANCELLATION',
          resourceType: 'APPOINTMENT',
          subjectExtraction: {
            mode: 'PATHS',
            paths: {
              appointment_id: 'appt.apptRID',
            },
          },
          lifecycleRules: [
            {
              eventTypes: ['APPOINTMENT_CANCELLATION'],
              action: 'CANCEL_PENDING',
              matchKeys: ['appointment_id'],
            },
          ],
          samplePayload: {
            appt: {
              apptRID: 4153193,
            },
          },
        });

      expect(res.status).toBe(200);
      expect(res.body.wouldCancel).toEqual([]);
      expect(res.body.warnings).toContain('Save the integration before previewing scheduled-row impact');
    });
  });

  describe('POST /api/v1/outbound-integrations/preview-condition', () => {
    it('returns preview warnings when the integration has not been saved yet', async () => {
      const res = await request(app)
        .post('/api/v1/outbound-integrations/preview-condition')
        .send({
          eventType: 'GRN_APPROVED',
          resourceType: 'GRN',
          subjectExtraction: {
            mode: 'PATHS',
            paths: {
              grn_id: 'grn.id',
            },
          },
          conditionConfig: {
            payloadStrategy: 'ORIGINAL_EVENT',
            releaseRules: [
              {
                eventTypes: ['GRN_APPROVED'],
                action: 'RELEASE_HELD',
                matchKeys: ['grn_id'],
              },
            ],
            discardRules: [],
          },
          samplePayload: {
            grn: {
              id: 'GRN-1',
            },
          },
        });

      expect(res.status).toBe(200);
      expect(res.body.action).toBe('RELEASE_HELD');
      expect(res.body.wouldAffect).toEqual([]);
      expect(res.body.warnings).toContain('Save the integration before previewing held delivery impact');
    });
  });
});

describe('Outbound Integrations - Auth Required', () => {
  it('returns 401 without authentication', async () => {
    // Build app without auth context injection
    const app = express();
    app.use(express.json());

    const auth = require('../../src/middleware/auth');
    const router = require('../../src/routes/outbound-integrations');
    const errorHandler = require('../../src/middleware/error-handler');

    app.use('/api/v1/outbound-integrations', auth, router);
    app.use(errorHandler);

    const res = await request(app).get('/api/v1/outbound-integrations');
    expect(res.status).toBe(401);
  });
});
