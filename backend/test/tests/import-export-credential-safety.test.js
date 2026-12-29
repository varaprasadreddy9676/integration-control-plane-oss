'use strict';

/**
 * An exported integration always masks credentials (the UI hardcodes
 * includeSensitive: false). Importing that file must never save the mask
 * itself as a credential, and "update existing" must actually find the
 * existing integration instead of silently creating a duplicate — both were
 * broken: getIntegrationById(req.orgId, id) passed the wrong argument to a
 * one-parameter function, so `id` was discarded and the lookup used orgId as
 * the ObjectId. That meant "update via import" always fell through to
 * "create new", and the masked auth config (e.g. a CUSTOM_HEADERS API key,
 * never masked at all before this fix) was stored as the literal credential.
 */

const express = require('express');
const request = require('supertest');

const SECRET_MASK = '********';

const stored = {
  id: 'int-1',
  _id: 'int-1',
  orgId: 1,
  name: 'Lab Orders',
  type: 'LAB_ORDER',
  targetUrl: 'https://partner.example.com/hook',
  httpMethod: 'POST',
  isActive: true,
  outgoingAuthType: 'CUSTOM_HEADERS',
  outgoingAuthConfig: { headers: { 'X-Api-Key': 'real-secret-key' } },
  timeoutMs: 10000,
  retryCount: 3,
};

jest.mock('../../src/data', () => ({
  getIntegrationById: jest.fn(),
  getIntegrationByTypeAndDirection: jest.fn(),
  listIntegrations: jest.fn().mockResolvedValue([]),
  listEventTypes: jest.fn().mockResolvedValue([]),
  createIntegration: jest.fn(),
  updateIntegration: jest.fn(),
}));
jest.mock('../../src/data/templates', () => ({
  getAllTemplates: jest.fn().mockResolvedValue([]),
  getTemplateById: jest.fn(),
  createIntegrationFromTemplate: jest.fn(),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/middleware/audit', () => ({
  auditData: { imported: jest.fn().mockResolvedValue(undefined), exported: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../src/services/audit-logger', () => ({
  logAudit: jest.fn().mockResolvedValue(undefined),
  ACTION_TYPES: { DATA_EXPORTED: 'data_exported' },
  RESOURCE_TYPES: { INTEGRATION: 'integration' },
}));

const data = require('../../src/data');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 'user-1', role: 'ORG_ADMIN', orgId: 1 };
    req.orgId = 1;
    next();
  });
  app.use('/api/v1/import-export', require('../../src/routes/import-export'));
  return app;
}

describe('exporting an integration masks every credential field, not just a fixed list', () => {
  it('masks CUSTOM_HEADERS values (previously not masked at all)', async () => {
    data.listIntegrations.mockResolvedValue([stored]);
    const res = await request(buildApp()).get('/api/v1/import-export/outbound-integrations.json');
    expect(res.status).toBe(200);
    const exported = res.body.integrations[0];
    expect(exported.authConfig.headers['X-Api-Key']).toBe(SECRET_MASK);
    expect(exported.authConfig.headers['X-Api-Key']).not.toContain('real-secret-key');
  });

  it('rejects the legacy includeSensitive export option', async () => {
    data.listIntegrations.mockResolvedValue([stored]);
    const res = await request(buildApp()).get('/api/v1/import-export/outbound-integrations.json?includeSensitive=true');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SENSITIVE_EXPORT_DISABLED');
    expect(JSON.stringify(res.body)).not.toContain('real-secret-key');
    expect(require('../../src/services/audit-logger').logAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'data_exported', success: false, metadata: expect.objectContaining({ denied: true }),
    }));
  });
});

describe('importing a masked export', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    data.getIntegrationById.mockResolvedValue(stored);
    data.updateIntegration.mockImplementation(async (_org, _id, patch) => ({ ...stored, ...patch, id: 'int-1' }));
    data.createIntegration.mockImplementation(async (_org, payload) => ({ ...payload, id: 'int-new' }));
  });

  const importPayload = (overrides = {}) => ({
    importData: {
      integrations: [
        {
          id: 'int-1',
          name: 'Lab Orders',
          eventType: 'LAB_ORDER',
          targetUrl: 'https://partner.example.com/hook',
          httpMethod: 'POST',
          authType: 'CUSTOM_HEADERS',
          authConfig: { headers: { 'X-Api-Key': SECRET_MASK } },
          ...overrides,
        },
      ],
    },
    options: { updateExisting: true, continueOnError: true },
  });

  it('finds the existing integration by id — updateExisting is no longer a no-op', async () => {
    await request(buildApp()).post('/api/v1/import-export/outbound-integrations.json').send(importPayload());
    expect(data.getIntegrationById).toHaveBeenCalledWith('int-1');
    expect(data.updateIntegration).toHaveBeenCalledTimes(1);
    expect(data.createIntegration).not.toHaveBeenCalled();
  });

  it('keeps the stored credential instead of saving the literal mask', async () => {
    await request(buildApp()).post('/api/v1/import-export/outbound-integrations.json').send(importPayload());
    const patch = data.updateIntegration.mock.calls[0][2];
    expect(patch.outgoingAuthConfig.headers['X-Api-Key']).toBe('real-secret-key');
  });

  it('a real (non-masked) value in the import still overwrites the stored one', async () => {
    await request(buildApp())
      .post('/api/v1/import-export/outbound-integrations.json')
      .send(importPayload({ authConfig: { headers: { 'X-Api-Key': 'rotated-key' } } }));
    const patch = data.updateIntegration.mock.calls[0][2];
    expect(patch.outgoingAuthConfig.headers['X-Api-Key']).toBe('rotated-key');
  });

  it('creating new (no existing integration) strips the mask instead of storing it, and flags it', async () => {
    data.getIntegrationById.mockResolvedValue(null);
    const res = await request(buildApp())
      .post('/api/v1/import-export/outbound-integrations.json')
      .send(importPayload({ id: undefined }));
    const payload = data.createIntegration.mock.calls[0][1];
    expect(payload.outgoingAuthConfig.headers).not.toHaveProperty('X-Api-Key');
    expect(res.body.results.successful[0].needsCredentials).toBe(true);
  });

  it('does not let one org pull another org\'s integration into the "existing" branch', async () => {
    data.getIntegrationById.mockResolvedValue({ ...stored, orgId: 2 });
    await request(buildApp()).post('/api/v1/import-export/outbound-integrations.json').send(importPayload());
    expect(data.createIntegration).toHaveBeenCalledTimes(1);
    expect(data.updateIntegration).not.toHaveBeenCalled();
  });
});

describe('an integration with actions (email, SMS, HL7, HTTP) survives export and import', () => {
  const mail = {
    name: 'Send EMAIL',
    kind: 'COMMUNICATION',
    communicationConfig: { channel: 'EMAIL', provider: 'SMTP', smtp: { host: 'mail.example.com', username: 'clinic', password: 'real-smtp-password' } },
    stages: [{ id: 'tell', name: 'Tell the desk', hook: 'on_failure', runner: { type: 'script', config: { code: 'return null;' } } }],
  };
  const withActions = { ...stored, id: 'int-2', _id: 'int-2', targetUrl: undefined, actions: [mail] };

  beforeEach(() => {
    jest.clearAllMocks();
    data.getIntegrationById.mockResolvedValue(withActions);
    data.updateIntegration.mockImplementation(async (_org, _id, patch) => ({ ...withActions, ...patch, id: 'int-2' }));
    data.createIntegration.mockImplementation(async (_org, payload) => ({ ...payload, id: 'int-new' }));
  });

  it('exports the actions with credentials masked and each action\'s stage scripts left out', async () => {
    data.listIntegrations.mockResolvedValue([withActions]);
    const res = await request(buildApp()).get('/api/v1/import-export/outbound-integrations.json');
    const [action] = res.body.integrations[0].actions;
    expect(action.communicationConfig.smtp.password).toBe(SECRET_MASK);
    expect(action.communicationConfig.smtp.host).toBe('mail.example.com');
    expect(action.stages[0].runner.config).toEqual({ codeOmitted: true, codeLength: 'return null;'.length });
  });

  it('rejects sensitive export for actions and stage scripts', async () => {
    data.listIntegrations.mockResolvedValue([withActions]);
    const res = await request(buildApp()).get('/api/v1/import-export/outbound-integrations.json?includeSensitive=true');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SENSITIVE_EXPORT_DISABLED');
    expect(JSON.stringify(res.body)).not.toContain('real-smtp-password');
  });

  it('imports it without a target URL, restoring the stored secret and script into the update', async () => {
    const exported = {
      id: 'int-2',
      name: 'Lab Orders',
      eventType: 'LAB_ORDER',
      actions: [
        {
          ...mail,
          communicationConfig: { ...mail.communicationConfig, smtp: { ...mail.communicationConfig.smtp, password: SECRET_MASK } },
          stages: [{ ...mail.stages[0], runner: { type: 'script', config: { codeOmitted: true, codeLength: 12 } } }],
        },
      ],
    };
    const res = await request(buildApp())
      .post('/api/v1/import-export/outbound-integrations.json')
      .send({ importData: { integrations: [exported] }, options: { updateExisting: true, continueOnError: true } });
    expect(res.status).toBe(200);
    const patch = data.updateIntegration.mock.calls[0][2];
    expect(patch.actions[0].communicationConfig.smtp.password).toBe('real-smtp-password');
    expect(patch.actions[0].stages[0].runner.config.code).toBe('return null;');
  });
});

describe('exports preserve non-secret behavior and refuse missing scripts on import', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    data.getIntegrationById.mockResolvedValue(null);
    data.createIntegration.mockImplementation(async (_org, payload) => ({ ...payload, id: 'int-new' }));
  });

  it('exports script, timing, scheduling, scope, conditions and response rules while masking secrets', async () => {
    data.listIntegrations.mockResolvedValue([
      {
        ...stored,
        actionDelayMs: 500,
        circuitBreakerThreshold: 7,
        circuitRecoveryTimeMs: 60000,
        scope: 'ENTITY_ONLY',
        excludedOrgUnits: [42],
        deliveryMode: 'DELAYED',
        schedulingConfig: { delaySeconds: 120 },
        conditionConfig: { rules: [{ field: 'status', op: 'eq', value: 'READY' }] },
        resourceType: 'APPOINTMENT',
        cancelOnEvents: ['APPOINTMENT_CANCELLED'],
        responseRules: [{ match: 'body.ok === true', outcome: 'SUCCESS' }],
        transformationMode: 'SCRIPT',
        transformation: { mode: 'SCRIPT', script: 'return { ok: true };' },
        signingSecret: 'never-export-this',
      },
    ]);
    const res = await request(buildApp()).get('/api/v1/import-export/outbound-integrations.json');
    expect(res.status).toBe(200);
    const exported = res.body.integrations[0];
    expect(exported.transformation).toEqual({ mode: 'SCRIPT', script: 'return { ok: true };' });
    expect(exported.actionDelayMs).toBe(500);
    expect(exported.circuitBreakerThreshold).toBe(7);
    expect(exported.circuitRecoveryTimeMs).toBe(60000);
    expect(exported.scope).toBe('ENTITY_ONLY');
    expect(exported.excludedOrgUnits).toEqual([42]);
    expect(exported.deliveryMode).toBe('DELAYED');
    expect(exported.schedulingConfig).toEqual({ delaySeconds: 120 });
    expect(exported.conditionConfig).toEqual({ rules: [{ field: 'status', op: 'eq', value: 'READY' }] });
    expect(exported.resourceType).toBe('APPOINTMENT');
    expect(exported.cancelOnEvents).toEqual(['APPOINTMENT_CANCELLED']);
    expect(exported.responseRules).toEqual([{ match: 'body.ok === true', outcome: 'SUCCESS' }]);
    expect(exported.authConfig.headers['X-Api-Key']).toBe(SECRET_MASK);
    expect(JSON.stringify(exported)).not.toContain('never-export-this');
  });

  it('refuses a script-mode record without a script in both validate and import', async () => {
    const importData = {
      integrations: [
        {
          name: 'Broken script flow',
          eventType: 'LAB_ORDER',
          targetUrl: 'https://partner.example.com/hook',
          transformationMode: 'SCRIPT',
          transformation: { mode: 'SCRIPT', hasScript: true, scriptLength: 20 },
        },
      ],
    };
    const validateRes = await request(buildApp()).post('/api/v1/import-export/validate').send({ importData });
    expect(validateRes.status).toBe(200);
    expect(validateRes.body.valid).toBe(false);
    expect(validateRes.body.errors[0]).toMatch(/Broken script flow.*script/i);

    const importRes = await request(buildApp())
      .post('/api/v1/import-export/outbound-integrations.json')
      .send({ importData, options: { continueOnError: true } });
    expect(importRes.status).toBe(200);
    expect(importRes.body.results.summary.failed).toBe(1);
    expect(importRes.body.results.failed[0].name).toBe('Broken script flow');
    expect(importRes.body.results.failed[0].error).toMatch(/script/i);
    expect(data.createIntegration).not.toHaveBeenCalled();
  });

  it('accepts an older export without the newly exported optional fields', async () => {
    const res = await request(buildApp())
      .post('/api/v1/import-export/outbound-integrations.json')
      .send({
        importData: {
          integrations: [
            {
              name: 'Old export',
              eventType: 'PATIENT_CREATED',
              targetUrl: 'https://partner.example.com/hook',
              authType: 'BASIC_AUTH',
            },
          ],
        },
        options: { activateImported: false },
      });
    expect(res.status).toBe(200);
    expect(res.body.results.summary.successful).toBe(1);
    expect(data.createIntegration).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ type: 'PATIENT_CREATED', outgoingAuthType: 'BASIC', isActive: false })
    );
  });
});
