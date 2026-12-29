'use strict';

/**
 * Route-level pin for masked credentials: GET never returns them, and a PUT
 * that sends the mask back keeps the stored value instead of saving the mask.
 */

const express = require('express');
const request = require('supertest');

const mockStored = {
  id: 'int-1',
  _id: 'int-1',
  orgId: 1,
  name: 'Lab Orders',
  eventType: 'LAB_ORDER',
  targetUrl: 'https://partner.example.com/hook',
  httpMethod: 'POST',
  scope: 'ENTITY_ONLY',
  outgoingAuthType: 'BASIC',
  outgoingAuthConfig: { username: 'lab', password: 'real-password' },
  timeoutMs: 10000,
  retryCount: 3,
};

const mockDb = { collection: () => ({ findOne: async () => null, find: () => ({ toArray: async () => [] }) }) };

jest.mock('../../src/data', () => ({
  getIntegration: jest.fn(),
  getOrgIntegration: jest.fn(),
  updateIntegration: jest.fn(),
  addIntegration: jest.fn(),
  findIntegrationByIdempotencyKey: jest.fn(),
  getTenant: jest.fn(),
  listIntegrationsSummary: jest.fn(),
}));
jest.mock('../../src/data/integration-health', () => ({ integrationHealth: jest.fn() }));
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
  worker: {}
}));

jest.mock('../../src/middleware/rate-limit', () => (_req, _res, next) => next());
jest.mock('../../src/middleware/request-id', () => (req, _res, next) => { req.id = 'req-test-id'; next(); });
jest.mock('../../src/middleware/audit', () => ({
  auditIntegration: {
    created: jest.fn().mockReturnValue(jest.fn().mockResolvedValue(undefined)),
    updated: jest.fn().mockReturnValue(jest.fn().mockResolvedValue(undefined)),
    deleted: jest.fn().mockReturnValue(jest.fn().mockResolvedValue(undefined)),
    bulkEnabled: jest.fn().mockResolvedValue(undefined),
    bulkDisabled: jest.fn().mockResolvedValue(undefined),
    credentialsRevealed: jest.fn().mockResolvedValue(undefined)
  }
}));

jest.mock('../../src/services/auth-canary', () => ({ probeIntegration: jest.fn() }));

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


function buildApp(role = 'ORG_ADMIN') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 'user-1', role, orgId: 1 };
    req.orgId = 1;
    req.entityParentRid = 1;
    req.authType = 'apikey';
    next();
  });
  app.use('/api/v1/outbound-integrations', require('../../src/routes/outbound-integrations'));
  app.use(require('../../src/middleware/error-handler'));
  return app;
}

const data = require('../../src/data');

describe('outbound integration credentials over the API', () => {
  beforeEach(() => {
    data.getIntegration.mockReset().mockResolvedValue(mockStored);
    data.updateIntegration.mockReset().mockImplementation(async (_org, _id, body) => ({ ...mockStored, ...body }));
  });

  it('GET /:id masks the password', async () => {
    const res = await request(buildApp()).get('/api/v1/outbound-integrations/int-1');
    expect(res.status).toBe(200);
    expect(res.body.outgoingAuthConfig).toEqual({ username: 'lab', password: '********' });
  });

  it('PUT with the mask sent back keeps the stored password, and the response is masked', async () => {
    const res = await request(buildApp())
      .put('/api/v1/outbound-integrations/int-1')
      .send({ ...mockStored, name: 'Lab Orders v2', outgoingAuthConfig: { username: 'lab', password: '********' } });
    expect(res.status).toBe(200);
    expect(data.updateIntegration.mock.calls[0][2].outgoingAuthConfig.password).toBe('real-password');
    expect(res.body.outgoingAuthConfig.password).toBe('********');
  });

  it('PUT with a new password saves the new one', async () => {
    await request(buildApp())
      .put('/api/v1/outbound-integrations/int-1')
      .send({ ...mockStored, outgoingAuthConfig: { username: 'lab', password: 'rotated!' } });
    expect(data.updateIntegration.mock.calls[0][2].outgoingAuthConfig.password).toBe('rotated!');
  });

  describe('credentials inside the target URL', () => {
    const slack = { ...mockStored, targetUrl: 'https://hooks.slack.com/services/T00/B00/slack-token' };
    const masked = 'https://hooks.slack.com/services/T00/B00/********';
    beforeEach(() => data.getIntegration.mockReset().mockResolvedValue(slack));

    it('GET /:id hides the webhook token', async () => {
      const res = await request(buildApp()).get('/api/v1/outbound-integrations/int-1');
      expect(res.body.targetUrl).toBe(masked);
    });

    it('PUT with the masked URL keeps the real one', async () => {
      const res = await request(buildApp())
        .put('/api/v1/outbound-integrations/int-1')
        .send({ ...slack, targetUrl: masked, name: 'Renamed' });
      expect(res.status).toBe(200);
      expect(data.updateIntegration.mock.calls[0][2].targetUrl).toBe('https://hooks.slack.com/services/T00/B00/slack-token');
      expect(res.body.targetUrl).toBe(masked);
    });

    it('PUT refuses a masked URL it cannot match, instead of saving the mask', async () => {
      const res = await request(buildApp())
        .put('/api/v1/outbound-integrations/int-1')
        .send({ ...slack, targetUrl: 'https://api.example.com/h?token=********&sig=********' });
      expect(res.status).toBe(400);
      expect(data.updateIntegration).not.toHaveBeenCalled();
    });
  });

  it('GET /:id/credentials gives a super admin the real value, and audits it', async () => {
    const { auditIntegration } = require('../../src/middleware/audit');
    const res = await request(buildApp('SUPER_ADMIN')).get('/api/v1/outbound-integrations/int-1/credentials');
    expect(res.status).toBe(200);
    expect(res.body.outgoingAuthConfig.password).toBe('real-password');
    expect(auditIntegration.credentialsRevealed).toHaveBeenCalledWith(expect.anything(), 'int-1', 'Lab Orders');
  });

  it('GET /:id/credentials also gives the headers exactly as a send builds them', async () => {
    const { buildAuthHeaders } = require('../../src/processor/auth-helper');
    buildAuthHeaders.mockResolvedValueOnce({ Authorization: 'Bearer fetched-token' });
    const res = await request(buildApp('SUPER_ADMIN')).get('/api/v1/outbound-integrations/int-1/credentials');
    expect(res.status).toBe(200);
    expect(res.body.authHeaders).toEqual({ Authorization: 'Bearer fetched-token' });
  });

  it('GET /:id/credentials is refused to everyone else', async () => {
    const res = await request(buildApp('ORG_ADMIN')).get('/api/v1/outbound-integrations/int-1/credentials');
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain('real-password');
  });

  it('GET /:id/credentials never reveals stored credentials to a VIEWER', async () => {
    require('../../src/middleware/audit').auditIntegration.credentialsRevealed.mockClear();
    const res = await request(buildApp('VIEWER')).get('/api/v1/outbound-integrations/int-1/credentials');
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain('real-password');
    expect(require('../../src/middleware/audit').auditIntegration.credentialsRevealed).not.toHaveBeenCalled();
  });
});

describe('POST /outbound-integrations — one contract, defaults, idempotency', () => {
  const minimal = {
    name: 'Lab Orders',
    eventType: 'LAB_ORDER',
    targetUrl: 'https://partner.example.com/hook',
  };

  beforeEach(() => {
    data.addIntegration.mockReset().mockImplementation(async (_orgId, body) => ({ id: 'int-new', ...body }));
    data.findIntegrationByIdempotencyKey.mockReset().mockResolvedValue(undefined);
  });

  it('creates with defaults for the fields a developer did not send', async () => {
    const res = await request(buildApp()).post('/api/v1/outbound-integrations').send(minimal);

    expect(res.status).toBe(201);
    expect(data.addIntegration.mock.calls[0][1]).toMatchObject({
      name: 'Lab Orders',
      targetUrl: 'https://partner.example.com/hook',
      httpMethod: 'POST',
      outgoingAuthType: 'NONE',
      timeoutMs: 30000,
      retryCount: 3,
      scope: 'INCLUDE_CHILDREN',
      isActive: true,
    });
  });

  it('maps a v2 deliveries payload onto the fields storage reads', async () => {
    const res = await request(buildApp())
      .post('/api/v1/outbound-integrations')
      .send({
        name: 'Orders',
        eventType: 'ORDER_CREATED',
        deliveries: [{ target: { url: 'https://fulfilment.example.test/orders', method: 'PUT', authType: 'BEARER' } }],
      });

    expect(res.status).toBe(201);
    expect(data.addIntegration.mock.calls[0][1]).toMatchObject({
      targetUrl: 'https://fulfilment.example.test/orders',
      httpMethod: 'PUT',
      outgoingAuthType: 'BEARER',
    });
  });

  it('names the field that is wrong instead of a generic message', async () => {
    const res = await request(buildApp()).post('/api/v1/outbound-integrations').send({ name: 'Only a name' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.fields).toMatchObject({
      eventType: 'Event type is required',
      targetUrl: 'Target URL is required',
    });
    expect(data.addIntegration).not.toHaveBeenCalled();
  });

  it('returns the first integration when the same Idempotency-Key is retried', async () => {
    data.findIntegrationByIdempotencyKey.mockResolvedValue({ id: 'int-first', name: 'Lab Orders', orgId: 1 });

    const res = await request(buildApp())
      .post('/api/v1/outbound-integrations')
      .set('Idempotency-Key', 'create-1')
      .send(minimal);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe('int-first');
    expect(data.addIntegration).not.toHaveBeenCalled();
  });

  it('stores the key so the retry can find it', async () => {
    await request(buildApp()).post('/api/v1/outbound-integrations').set('Idempotency-Key', 'create-2').send(minimal);

    expect(data.addIntegration.mock.calls[0][1].idempotencyKey).toBe('create-2');
    expect(data.addIntegration.mock.calls[0][1].idempotencyFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses a used Idempotency-Key for a different request', async () => {
    data.findIntegrationByIdempotencyKey.mockResolvedValue({
      id: 'int-first',
      name: 'Lab Orders',
      orgId: 1,
      idempotencyFingerprint: 'fingerprint-of-another-request',
    });

    const res = await request(buildApp())
      .post('/api/v1/outbound-integrations')
      .set('Idempotency-Key', 'create-3')
      .send(minimal);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(data.addIntegration).not.toHaveBeenCalled();
  });

  it('answers with the winner when two retries race past the first check', async () => {
    data.findIntegrationByIdempotencyKey
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: 'int-winner', name: 'Lab Orders', orgId: 1 });
    data.addIntegration.mockRejectedValueOnce(Object.assign(new Error('E11000 duplicate key'), { code: 11000 }));

    const res = await request(buildApp())
      .post('/api/v1/outbound-integrations')
      .set('Idempotency-Key', 'create-4')
      .send(minimal);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe('int-winner');
    expect(res.body.idempotencyFingerprint).toBeUndefined();
  });
});

describe('POST /outbound-integrations/:id/canary — the auth canary', () => {
  const canary = require('../../src/services/auth-canary');

  beforeEach(() => {
    data.getOrgIntegration.mockReset().mockResolvedValue(mockStored);
    canary.probeIntegration.mockReset().mockResolvedValue({
      outcome: 'credential-refused',
      statusCode: 401,
      durationMs: 40,
      message: 'The partner refused the credential (401/403). Rotate it or check the auth type.',
      record: { calls: [{ method: 'HEAD', statusCode: 401 }], logs: [] },
    });
  });

  it('probes the integration and returns the outcome with its record', async () => {
    const res = await request(buildApp()).post('/api/v1/outbound-integrations/int-1/canary');

    expect(res.status).toBe(200);
    // The organisation and then the integration's id: it once looked the organisation number up as an id.
    expect(data.getOrgIntegration).toHaveBeenCalledWith(1, 'int-1');
    expect(res.body).toMatchObject({ outcome: 'credential-refused', statusCode: 401 });
    expect(canary.probeIntegration).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: 1, integration: mockStored })
    );
    expect(res.body.record.calls[0]).toMatchObject({ method: 'HEAD', statusCode: 401 });
  });

  it('answers 404 for an integration the org does not have', async () => {
    data.getOrgIntegration.mockReset().mockResolvedValue(null);

    const res = await request(buildApp()).post('/api/v1/outbound-integrations/nope/canary');

    expect(res.status).toBe(404);
    expect(canary.probeIntegration).not.toHaveBeenCalled();
  });
});

describe('GET /outbound-integrations/health', () => {
  const health = require('../../src/data/integration-health');

  beforeEach(() => {
    data.listIntegrationsSummary.mockReset().mockResolvedValue([
      { id: 'int-1', name: 'Lab Orders' },
      { id: 'int-2', name: 'Visits' },
    ]);
    health.integrationHealth.mockReset().mockResolvedValue([
      { integrationId: 'int-1', status: 'failing', attempts24h: 4, failures24h: 3, reason: '3 of 4 failed.' },
      { integrationId: 'int-2', status: 'ok', attempts24h: 2, failures24h: 0, reason: null },
    ]);
  });

  it('answers health for the caller\'s integrations', async () => {
    const res = await request(buildApp()).get('/api/v1/outbound-integrations/health');

    expect(res.status).toBe(200);
    expect(health.integrationHealth).toHaveBeenCalledWith(1);
    expect(res.body.integrations).toHaveLength(2);
    expect(res.body.integrations[0]).toMatchObject({ integrationId: 'int-1', status: 'failing' });
  });

  it('drops a row for an integration the caller does not have', async () => {
    health.integrationHealth.mockResolvedValue([
      { integrationId: 'int-1', status: 'ok' },
      { integrationId: 'someone-else', status: 'failing' },
    ]);

    const res = await request(buildApp()).get('/api/v1/outbound-integrations/health');

    expect(res.body.integrations.map((row) => row.integrationId)).toEqual(['int-1']);
  });

  it('answers an empty list when there are no integrations', async () => {
    data.listIntegrationsSummary.mockResolvedValue([]);
    health.integrationHealth.mockResolvedValue([]);

    const res = await request(buildApp()).get('/api/v1/outbound-integrations/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ unit: 'partner_accepted', integrations: [] });
  });
});
