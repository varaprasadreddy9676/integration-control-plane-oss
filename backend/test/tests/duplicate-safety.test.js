'use strict';

const express = require('express');
const request = require('supertest');
const { ObjectId } = require('mongodb');

// Mock dependencies before loading outbound-integrations router.
const mockData = {
  getIntegration: jest.fn(),
  addIntegration: jest.fn(),
};
const mockAudit = {
  duplicated: jest.fn().mockResolvedValue(undefined),
};

jest.mock('../../src/data', () => mockData);
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/config', () => ({
  api: { basePrefix: '/api/v1' },
  security: { jwtSecret: 'test-secret', allowHosts: [] },
  worker: {},
  sending: { paused: false },
}));
jest.mock('../../src/middleware/audit', () => ({
  auditIntegration: mockAudit,
}));

const { stripForDuplicate } = require('../../src/utils/strip-for-duplicate');
const { assignIdsOnCreate, isActionId } = require('../../src/utils/action-ids');
const outboundRouter = require('../../src/routes/outbound-integrations');

function makeApp(user = { id: 'u1', role: 'INTEGRATION_EDITOR' }, orgId = 7) {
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

const makeRichIntegration = () => ({
  id: new ObjectId().toString(),
  _id: new ObjectId(),
  orgId: 7,
  entityName: 'Example Clinic',
  name: 'Order webhook',
  type: 'orders.created',
  eventType: 'orders.created',
  direction: 'OUTBOUND',
  scope: 'ENTITY_ONLY',
  isActive: true,
  holdPaused: true,
  enableSigning: true,
  signingSecret: 'whsec_original_secret_value',
  signingSecrets: ['whsec_original_secret_value'],
  liveRevision: 4,
  idempotencyKey: 'idem-abc',
  idempotencyFingerprint: 'fp-abc',
  circuitState: 'OPEN',
  consecutiveFailures: 5,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-02T00:00:00Z'),
  primaryActionId: 'act_OldPrimary12',
  targetUrl: 'https://receiver.example.test/hook?api_key=super-secret-query&mode=fast',
  httpMethod: 'POST',
  outgoingAuthType: 'BEARER',
  outgoingAuthConfig: { token: 'bearer-live-secret', headerName: 'Authorization' },
  authConfig: { apiKey: 'legacy-api-key' },
  inboundAuthConfig: { secret: 'inbound-hmac-secret' },
  customHeaders: {
    'X-API-Key': 'custom-header-secret',
    'Content-Type': 'application/json',
  },
  recipients: ['ops@example.test', 'alerts@example.test'],
  toEmail: 'customer@example.test',
  ccEmails: ['manager@example.test'],
  bccEmails: ['audit@example.test'],
  phoneNumber: '+15550100100',
  transformationMode: 'SCRIPT',
  transformation: {
    script: 'return { email: payload.email, orderId: payload.orderId };',
    mappingDefinition: {
      version: 1,
      rows: [{ source: 'email', target: 'recipientEmail', helper: '' }],
    },
  },
  actions: [
    {
      id: 'act_OldAction123',
      name: 'Send HTTP',
      kind: 'HTTP',
      targetUrl: 'https://hooks.slack.com/services/T000/B000/REAL_SECRET_PART',
      outgoingAuthType: 'API_KEY',
      outgoingAuthConfig: { headerName: 'X-Token', apiKey: 'action-api-secret' },
      send: { to: 'person@example.test', cc: ['team@example.test'], body: 'Hello' },
    },
    {
      id: 'act_OldAction456',
      name: 'Send email',
      kind: 'COMMUNICATION',
      communicationConfig: {
        channel: 'EMAIL',
        provider: 'SMTP',
        smtp: {
          host: 'mail.example.test',
          port: 587,
          username: 'smtp-user',
          password: 'smtp-password',
          fromEmail: 'noreply@example.test',
        },
        senderRouting: { enabled: true, defaultProfileKey: 'primary-sender' },
      },
      send: { toEmails: ['patient@example.test'], phoneNumbers: ['+15550100200'] },
    },
  ],
  dataSource: {
    type: 'SQL',
    connectionString: 'mysql://dbuser:dbpass@db.example.test:3306/app',
    query: 'SELECT id FROM orders',
    headers: { Authorization: 'Bearer source-secret', Accept: 'application/json' },
  },
});

describe('stripForDuplicate', () => {
  it('forces inactive, unheld, unsigned state and strips identity/runtime metadata', () => {
    const original = makeRichIntegration();
    const copy = stripForDuplicate(original);

    expect(copy.isActive).toBe(false);
    expect(copy.holdPaused).toBe(false);
    expect(copy.enableSigning).toBe(false);
    expect(copy.id).toBeUndefined();
    expect(copy._id).toBeUndefined();
    expect(copy.entityName).toBeUndefined();
    expect(copy.createdAt).toBeUndefined();
    expect(copy.updatedAt).toBeUndefined();
    expect(copy.liveRevision).toBeUndefined();
    expect(copy.idempotencyKey).toBeUndefined();
    expect(copy.idempotencyFingerprint).toBeUndefined();
    expect(copy.circuitState).toBeUndefined();
    expect(copy.consecutiveFailures).toBeUndefined();
    expect(copy.signingSecret).toBeUndefined();
    expect(copy.signingSecrets).toBeUndefined();
  });

  it('never copies secrets in auth configs, headers, URLs, communication configs, or data sources', () => {
    const copy = stripForDuplicate(makeRichIntegration());
    const serialized = JSON.stringify(copy);

    expect(copy.outgoingAuthConfig).toEqual({});
    expect(copy.authConfig).toEqual({});
    expect(copy.inboundAuthConfig).toEqual({});
    expect(copy.outgoingAuthType).toBe('BEARER');

    // Secret values must not appear anywhere in the duplicate.
    for (const secret of [
      'bearer-live-secret',
      'legacy-api-key',
      'inbound-hmac-secret',
      'custom-header-secret',
      'super-secret-query',
      'REAL_SECRET_PART',
      'action-api-secret',
      'smtp-password',
      'dbpass',
      'source-secret',
      'whsec_original_secret_value',
      '********',
    ]) {
      expect(serialized).not.toContain(secret);
    }

    // URL query secret stripped while keeping non-secret query params.
    expect(copy.targetUrl).toBe('https://receiver.example.test/hook?mode=fast');
    // Secret-path webhook URL cleared entirely so no mask remains.
    expect(copy.actions[0].targetUrl).toBe('');
    // Non-secret custom header preserved, secret header cleared.
    expect(copy.customHeaders['Content-Type']).toBe('application/json');
    expect(copy.customHeaders['X-API-Key']).toBe('');
    // Data source connection string and secret header cleared.
    expect(copy.dataSource.connectionString).toBe('');
    expect(copy.dataSource.headers.Accept).toBe('application/json');
    expect(copy.dataSource.headers.Authorization).toBe('');
    // SMTP credentials cleared.
    expect(copy.actions[1].communicationConfig.smtp.password).toBe('');
    expect(copy.actions[1].communicationConfig.smtp.username).toBe('');
  });

  it('never copies recipients while preserving transformation mapping field names', () => {
    const copy = stripForDuplicate(makeRichIntegration());
    const serialized = JSON.stringify(copy);

    for (const recipient of [
      'ops@example.test',
      'alerts@example.test',
      'customer@example.test',
      'manager@example.test',
      'audit@example.test',
      '+15550100100',
      'person@example.test',
      'team@example.test',
      'patient@example.test',
      '+15550100200',
      'noreply@example.test',
      'primary-sender',
    ]) {
      expect(serialized).not.toContain(recipient);
    }

    expect(copy.recipients).toEqual([]);
    expect(copy.toEmail).toBe('');
    expect(copy.ccEmails).toEqual([]);
    expect(copy.bccEmails).toEqual([]);
    expect(copy.phoneNumber).toBe('');
    expect(copy.actions[0].send.to).toBe('');
    expect(copy.actions[0].send.cc).toEqual([]);
    expect(copy.actions[1].send.toEmails).toEqual([]);
    expect(copy.actions[1].send.phoneNumbers).toEqual([]);

    // Transformation script and mapping definition field references are kept intact.
    expect(copy.transformation.script).toContain('payload.email');
    expect(copy.transformation.mappingDefinition.rows[0].source).toBe('email');
    expect(copy.transformation.mappingDefinition.rows[0].target).toBe('recipientEmail');
  });

  it('strips destination ids so addIntegration assigns fresh permanent ids', () => {
    const original = makeRichIntegration();
    const copy = stripForDuplicate(original);

    expect(copy.primaryActionId).toBeUndefined();
    expect(copy.actions[0].id).toBeUndefined();
    expect(copy.actions[1].id).toBeUndefined();

    const withFreshIds = assignIdsOnCreate(copy);
    expect(isActionId(withFreshIds.actions[0].id)).toBe(true);
    expect(isActionId(withFreshIds.actions[1].id)).toBe(true);
    expect(withFreshIds.actions[0].id).not.toBe(original.actions[0].id);
    expect(withFreshIds.actions[1].id).not.toBe(original.actions[1].id);
  });
});

describe('POST /outbound-integrations/:id/duplicate', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('creates an inactive duplicate with no secrets, no recipients, and fresh destination ids', async () => {
    const original = makeRichIntegration();
    mockData.getIntegration.mockResolvedValue(original);
    mockData.addIntegration.mockImplementation(async (_orgId, payload) => {
      const assigned = assignIdsOnCreate(payload);
      return { ...assigned, id: 'dup-id-1', orgId: 7 };
    });

    const res = await request(makeApp())
      .post(`/outbound-integrations/${original.id}/duplicate`)
      .send({});

    expect(res.status).toBe(201);
    expect(mockData.addIntegration).toHaveBeenCalledTimes(1);
    const passed = mockData.addIntegration.mock.calls[0][1];
    expect(passed.name).toBe('Order webhook (Copy)');
    expect(passed.isActive).toBe(false);
    expect(passed.holdPaused).toBe(false);
    expect(passed.enableSigning).toBe(false);
    expect(passed.outgoingAuthConfig).toEqual({});
    expect(passed.recipients).toEqual([]);
    expect(passed.primaryActionId).toBeUndefined();
    expect(passed.actions[0].id).toBeUndefined();
    expect(passed.actions[1].id).toBeUndefined();

    // Returned document is inactive and has fresh permanent destination ids.
    expect(res.body.isActive).toBe(false);
    expect(isActionId(res.body.actions[0].id)).toBe(true);
    expect(res.body.actions[0].id).not.toBe(original.actions[0].id);
    expect(JSON.stringify(res.body)).not.toContain('bearer-live-secret');
    expect(JSON.stringify(res.body)).not.toContain('ops@example.test');
    expect(mockAudit.duplicated).toHaveBeenCalledTimes(1);
  });
});
