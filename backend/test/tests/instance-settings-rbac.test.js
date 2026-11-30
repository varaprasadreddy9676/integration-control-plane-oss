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
