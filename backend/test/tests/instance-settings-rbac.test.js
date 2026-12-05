'use strict';

const express = require('express');
const request = require('supertest');
const auth = require('../../src/middleware/auth');
const mongodb = require('../../src/mongodb');
const router = require('../../src/routes/instance-settings');

describe('instance settings access control', () => {
  afterEach(() => jest.restoreAllMocks());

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
