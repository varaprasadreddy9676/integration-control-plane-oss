'use strict';

jest.mock('../../src/services/audit-logger', () => ({ ...jest.requireActual('../../src/services/audit-logger'), logAudit: jest.fn(async () => {}) }));

const express = require('express');
const request = require('supertest');
const auth = require('../../src/middleware/auth');
const mongodb = require('../../src/mongodb');
const router = require('../../src/routes/instance-settings');
const settings = require('../../src/services/instance-settings');
const backupCrypto = require('../../src/utils/instance-backup-crypto');
const { logAudit } = require('../../src/services/audit-logger');

describe('instance settings access control', () => {
  afterEach(() => { jest.restoreAllMocks(); logAudit.mockClear(); });

  test('rejects non-super-admin users before reading global settings', async () => {
    const app = express();
    app.use((req, _res, next) => { req.user = { id: 'admin-1', role: 'ADMIN' }; next(); });
    app.use(router);
    const response = await request(app).get('/');
    expect(response.status).toBe(403);
  });

  test('blocks tenant administrators from exporting cross-organization data before database access', async () => {
    const getDb = jest.spyOn(mongodb, 'getDb');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 'org-admin-1', role: 'ORG_ADMIN', orgId: 17 }; next(); });
    app.use(router);
    const response = await request(app).post('/backup/export').send({ passphrase: 'long-enough-proof-passphrase' });
    expect(response.status).toBe(403);
    expect(getDb).not.toHaveBeenCalled();
  });

  test('allows super admins to manage providers and refuses organization admins', async () => {
    const rows = [];
    const audits = [];
    const db = { collection(name) {
      if (name === 'admin_audit') return { insertOne: async (doc) => audits.push(doc) };
      if (name === 'sso_providers') return {
        find: () => ({ toArray: async () => rows }),
        findOne: async ({ _id }) => rows.find((row) => row._id === _id) || null,
        replaceOne: async ({ _id }, doc) => { const index = rows.findIndex((row) => row._id === _id); if (index < 0) rows.push(doc); else rows[index] = doc; },
        deleteOne: async ({ _id }) => { const index = rows.findIndex((row) => row._id === _id); if (index < 0) return { deletedCount: 0 }; rows.splice(index, 1); return { deletedCount: 1 }; },
      };
      return { find: () => ({ toArray: async () => [] }) };
    } };
    const getDb = jest.spyOn(mongodb, 'getDb').mockReturnValue(db);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 'root-1', email: 'root@example.test', role: req.header('x-role') || 'SUPER_ADMIN' }; next(); });
    app.use(router);
    const orgAdmin = await request(app).get('/providers').set('x-role', 'ORG_ADMIN');
    expect(orgAdmin.status).toBe(403);
    expect(rows).toHaveLength(0);
    const created = await request(app).post('/providers').send({ type: 'google', label: 'Continue with Google', clientId: 'client', clientSecret: 'private', enabled: true });
    expect(created.status).toBe(201);
    expect(created.body.provider.clientSecret).toBe('********');
    expect(rows[0].clientSecret).not.toContain('private');
    const updated = await request(app).put(`/providers/${created.body.provider.id}`).send({ ...created.body.provider, label: 'Google', clientSecret: '********' });
    expect(updated.body.provider.clientSecret).toBe('********');
    expect(audits).toHaveLength(2);
    expect((await request(app).delete(`/providers/${created.body.provider.id}`)).status).toBe(204);
    expect(rows).toHaveLength(0);
    // Each change also reaches the record the Audit log page reads, without the client secret.
    expect(logAudit.mock.calls.map(([entry]) => entry.metadata.change)).toEqual(['added', 'updated', 'removed']);
    expect(logAudit.mock.calls[2][0]).toMatchObject({ resourceId: created.body.provider.id, metadata: { label: 'Google' } });
    expect(JSON.stringify(logAudit.mock.calls)).not.toContain('private');
    getDb.mockRestore();
  });

  test('returns a clean error for a wrong backup passphrase', async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 'root-1', role: 'SUPER_ADMIN' }; next(); });
    app.use(router);
    const response = await request(app).post('/backup/preview').send({ passphrase: 'incorrect phrase', backup: { format: 'icp-instance-backup-encrypted-v1', salt: Buffer.alloc(16).toString('base64'), iv: Buffer.alloc(12).toString('base64'), tag: Buffer.alloc(16).toString('base64'), data: '' } });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/passphrase is wrong or the backup is damaged/);
  });
});

describe('saving and loading instance settings', () => {
  const PASSPHRASE = 'throwaway backup passphrase';
  let store;
  let app;

  beforeEach(() => {
    settings.clearCache();
    logAudit.mockClear();
    store = { organizations: [{ _id: 'org-1', name: 'Old name' }], integration_configs: [{ _id: 'int-1', name: 'Old integration' }], instance_settings: [], instance_settings_history: [], admin_audit: [] };
    const collection = (name) => {
      const rows = store[name];
      const put = (_id, doc) => { const at = rows.findIndex((row) => row._id === _id); if (at < 0) rows.push(doc); else rows[at] = doc; };
      return {
        find: () => ({ toArray: async () => rows }),
        findOne: async ({ _id }) => rows.find((row) => row._id === _id) || null,
        countDocuments: async ({ _id }) => rows.filter((row) => _id.$in.includes(row._id)).length,
        replaceOne: async ({ _id }, doc) => put(_id, doc),
        updateOne: async ({ _id }, { $set }) => put(_id, { _id, ...$set }),
        deleteOne: async ({ _id }) => { store[name] = rows.filter((row) => row._id !== _id); },
        insertOne: async (doc) => rows.push(doc),
      };
    };
    jest.spyOn(mongodb, 'getDb').mockReturnValue({ collection });
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 'root-1', email: 'root@example.test', role: 'SUPER_ADMIN', orgId: 17 }; next(); });
    app.use(router);
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ error: error.message }));
  });
  afterEach(() => { jest.restoreAllMocks(); settings.clearCache(); });

  const file = (values) => backupCrypto.encryptBackup({
    format: 'icp-instance-backup-v1',
    settings: values,
    organizations: [{ id: 'org-1', name: 'New name' }, { id: 'org-2', name: 'Added' }],
    integrations: [{ id: 'int-1', name: 'New integration' }],
  }, PASSPHRASE);

  test('loads a file, reports what it did, and records it for the Audit log page', async () => {
    const backup = await file({ stagePoolSize: 7, smtpPassword: 'never-loaded', unknownKey: 1 });
    const response = await request(app).post('/backup/restore').send({ passphrase: PASSPHRASE, backup, confirm: true });
    expect(response.status).toBe(200);
    expect(response.body.summary).toEqual({ organizationsCreated: 1, organizationsOverwritten: 1, integrationsCreated: 0, integrationsOverwritten: 1, settingsOverwritten: 1 });
    expect(store.organizations.map((row) => row.name)).toEqual(['New name', 'Added']);
    expect(store.instance_settings).toEqual([expect.objectContaining({ _id: 'stagePoolSize', value: 7 })]);
    expect(store.admin_audit).toHaveLength(1);
    expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ resourceId: 'settings-file', metadata: expect.objectContaining({ integrationsOverwritten: 1 }) }));
  });

  test('previews the server settings that would change, with old and new value', async () => {
    const current = settings.registry.stagePoolSize.default;
    const backup = await file({ stagePoolSize: current + 1, logLevel: settings.registry.logLevel.default });
    const response = await request(app).post('/backup/preview').send({ passphrase: PASSPHRASE, backup });
    expect(response.status).toBe(200);
    expect(response.body.summary).toMatchObject({ organizationsCreated: 1, organizationsOverwritten: 1, settings: 2 });
    expect(response.body.settingChanges).toEqual([{ key: 'stagePoolSize', label: settings.registry.stagePoolSize.label, from: current, to: current + 1 }]);
    expect(store.organizations[0].name).toBe('Old name');
  });

  test('changes nothing when the file holds a setting value this server cannot use', async () => {
    const backup = await file({ stagePoolSize: 0 });
    const response = await request(app).post('/backup/restore').send({ passphrase: PASSPHRASE, backup, confirm: true });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/must be a whole number from 1 to 128/);
    expect(store.organizations).toEqual([{ _id: 'org-1', name: 'Old name' }]);
  });

  test('records a saved setting for the Audit log page, never a secret, and for no organization', async () => {
    expect((await request(app).put('/rateLimitMaxRequests').send({ value: settings.registry.rateLimitMaxRequests.default })).status).toBe(200);
    expect((await request(app).put('/smtpPassword').send({ value: 'mail-secret-test' })).status).toBe(200);
    expect(store.admin_audit).toHaveLength(2);
    expect(logAudit).toHaveBeenCalledTimes(2);
    expect(logAudit.mock.calls[0][0]).toMatchObject({ action: 'settings_changed', resourceId: 'rateLimitMaxRequests', user: { email: 'root@example.test' } });
    expect(logAudit.mock.calls[0][0].user).not.toHaveProperty('orgId');
    expect(JSON.stringify(logAudit.mock.calls)).not.toContain('mail-secret-test');
  });
});
