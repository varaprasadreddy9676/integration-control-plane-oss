'use strict';

/**
 * What a signed-in user may save and for how long a session lasts, through the real routes,
 * sign-in check and storage layer on a throwaway MongoDB (STAGE_MONGO_TEST_URI).
 */

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
const DB_NAME = `access_guards_${process.pid}_${Date.now()}`;
if (TEST_URI) {
  const uri = new URL(TEST_URI);
  uri.pathname = `/${DB_NAME}`;
  process.env.MONGODB_URI = uri.href;
  process.env.MONGODB_DATABASE = DB_NAME;
}
// Made up on each run.
const made = () => `W-w1${require('crypto').randomBytes(9).toString('hex')}`;
const SOURCE_WORD = made();
const FIRST_WORD = made();
const OTHER_WORD = made();
const NEW_WORD = made();
const OLD_WORD = made();
const CHANGED_WORD = made();
process.env.JWT_SECRET = made() + made();
process.env.API_KEY = made() + made();
process.env.GATEWAY_SECRET_KEY = 'a'.repeat(64);

const mockWorker = { scheduleJob: jest.fn(), unscheduleJob: jest.fn() };
const mockRunSource = jest.fn(async () => [{ id: 1 }]);
const mockTestConnection = jest.fn(async () => ({ success: true }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn(), setDb: jest.fn(), closeLogStreams: jest.fn() }));
jest.mock('../../src/processor/scheduled-job-worker', () => ({ getScheduledJobWorker: () => mockWorker }));
jest.mock('../../src/services/data-source-executor', () => ({
  ...jest.requireActual('../../src/services/data-source-executor'),
  executeDataSource: mockRunSource,
}));
jest.mock('../../src/services/event-source-tester', () => ({ testConnection: mockTestConnection, describeTable: jest.fn() }));

const crypto = require('crypto');
const { execFileSync } = require('child_process');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const express = require('express');
const request = require('supertest');

const MASK = '********';

describeMongo('saving and access', () => {
  let mongodb;
  let auth;
  let db;
  let app;
  let users;
  let config;

  const raw = async (collection, filter = {}) => (await db.command({ find: collection, filter })).cursor.firstBatch;
  const token = (user, claims = {}, issuedAt = Math.floor(Date.now() / 1000)) =>
    jwt.sign({ sub: String(user._id), email: user.email, role: user.role, orgId: user.orgId, iat: issuedAt, ...claims }, config.security.jwtSecret, { expiresIn: '1h' });
  const as = (user, method, url, given = token(user)) => request(app)[method](url).set('authorization', `Bearer ${given}`);

  beforeAll(async () => {
    config = require('../../src/config');
    mongodb = require('../../src/mongodb');
    auth = require('../../src/middleware/auth');
    await mongodb.connect();
    db = await mongodb.getDbSafe();
    app = express();
    app.use(express.json());
    app.use('/users', require('../../src/routes/users'));
    app.get('/who', auth, (req, res) => res.json({ role: req.user.role, orgId: req.orgId || null }));
    app.use(auth);
    app.use('/admin', require('../../src/routes/admin'));
    app.use('/scheduled-jobs', require('../../src/routes/scheduled-jobs'));
    app.use('/inbound', require('../../src/routes/integrations'));
    app.use('/outbound', require('../../src/routes/outbound-integrations'));
    app.use('/bulk', require('../../src/routes/bulk'));
    app.use('/history', require('../../src/routes/integration-history'));
    app.use('/connection-profiles', require('../../src/routes/connection-profiles'));
    app.use('/event-sources', require('../../src/routes/event-sources'));
    app.use(require('../../src/middleware/error-handler'));
  }, 60000);

  afterAll(async () => {
    if (db) await db.dropDatabase();
    if (mongodb) await mongodb.close();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    auth.clearUserStatusCache();
    for (const name of ['users', 'api_keys', 'integration_configs', 'integration_revisions', 'integration_drafts', 'event_source_configs', 'integration_templates', 'connection_profiles', 'audit_logs']) {
      await db.collection(name).deleteMany({});
    }
    users = {};
    for (const [key, role, orgId] of [['root', 'SUPER_ADMIN', null], ['admin', 'ADMIN', 1], ['editor', 'ORG_ADMIN', 1], ['other', 'ORG_ADMIN', 2]]) {
      const doc = { email: `${key}@example.com`, role, orgId, isActive: true, passwordHash: await bcrypt.hash(OLD_WORD, 4) };
      users[key] = { ...doc, _id: (await db.collection('users').insertOne(doc)).insertedId };
    }
  });

  const stored = (_id) => db.collection('integration_configs').findOne({ _id });
  const addJob = async (fields = {}) => {
    const doc = {
      name: 'Nightly', direction: 'SCHEDULED', orgId: 1, isActive: true, schedule: { type: 'INTERVAL', intervalMs: 60000 },
      dataSource: { type: 'SQL', query: 'SELECT 1' }, targetUrl: 'https://example.com/in', createdAt: new Date(0), updatedAt: new Date(), ...fields,
    };
    return (await db.collection('integration_configs').insertOne(doc)).insertedId;
  };

  describe('a save never moves a record to another organization', () => {
    const FOREIGN = { orgId: 2, direction: 'OUTBOUND', createdAt: 'x', createdBy: 'x' };

    it('scheduled jobs', async () => {
      const id = await addJob();
      await as(users.editor, 'put', `/scheduled-jobs/${id}`).send({ name: 'Renamed', ...FOREIGN, 'orgId.x': 1 }).expect(200);
      expect(await stored(id)).toMatchObject({ name: 'Renamed', orgId: 1, direction: 'SCHEDULED', createdAt: new Date(0) });
    });

    it('inbound integrations', async () => {
      const { insertedId } = await db.collection('integration_configs').insertOne({ name: 'In', type: 'T', direction: 'INBOUND', orgId: 1, targetUrl: 'https://example.com', createdAt: new Date(0) });
      await as(users.editor, 'put', `/inbound/${insertedId}`).send({ name: 'Renamed', type: 'T', targetUrl: 'https://example.com', ...FOREIGN }).expect(200);
      expect(await stored(insertedId)).toMatchObject({ name: 'Renamed', orgId: 1, direction: 'INBOUND', createdAt: new Date(0) });
    });

    it('outbound integrations, one by one and in bulk', async () => {
      const { insertedId } = await db.collection('integration_configs').insertOne({ name: 'Out', type: 'T', eventType: 'T', direction: 'OUTBOUND', orgId: 1, httpMethod: 'POST', targetUrl: 'https://example.com', createdAt: new Date(0) });
      const change = { ...FOREIGN, direction: 'SCHEDULED' };
      await as(users.editor, 'put', `/outbound/${insertedId}`).send({ name: 'Renamed', ...change });
      expect(await stored(insertedId)).toMatchObject({ name: 'Renamed', orgId: 1, direction: 'OUTBOUND', createdAt: new Date(0) });
      await as(users.editor, 'put', '/bulk/outbound-integrations').send({ updates: [{ id: String(insertedId), name: 'Again', ...change }], validateFirst: false });
      expect(await stored(insertedId)).toMatchObject({ name: 'Again', orgId: 1, direction: 'OUTBOUND' });
    });

    it('drafts', async () => {
      const id = await addJob({ dataSource: { type: 'API', url: 'https://example.com' } });
      await as(users.editor, 'put', `/scheduled-jobs/${id}/draft`).send({ changes: { name: 'Draft', orgId: 2, direction: 'OUTBOUND' }, clearedPaths: ['orgId', 'direction'] }).expect(200);
      await as(users.editor, 'post', `/scheduled-jobs/${id}/draft/publish`).send({});
      expect(await stored(id)).toMatchObject({ name: 'Draft', orgId: 1, direction: 'SCHEDULED' });
    });

    it('connection profiles', async () => {
      const { insertedId } = await db.collection('connection_profiles').insertOne({ name: 'P', slug: 'p', orgId: 1, createdAt: new Date(0) });
      await as(users.editor, 'put', `/connection-profiles/${insertedId}`).send({ name: 'Q', orgId: null, _id: 'x', createdAt: 'x' });
      const profile = await db.collection('connection_profiles').findOne({ _id: insertedId });
      expect(profile).toMatchObject({ orgId: 1, createdAt: new Date(0) });
    });
  });

  describe('scheduled jobs and the databases of the gateway', () => {
    const base = { name: 'J', schedule: { type: 'INTERVAL', intervalMs: 60000 }, targetUrl: 'https://example.com', isActive: false };
    const own = { type: 'SQL', host: 'db.example.com', username: 'u', query: 'SELECT 1' };
    const api = { type: 'API', url: 'https://example.com' };
    const gatewayMongo = { type: 'mongodb ', connectionString: `mongodb://localhost:${new URL(process.env.MONGODB_URI).port || 27017}/x`, collection: 'mine', pipeline: [] };
    const restricted = {
      'a SQL source without a host': { dataSource: { type: 'mysql', query: 'SELECT 1' } },
      'the read-only check off': { dataSource: { ...own, allowUnsafeQuery: true } },
      SQL_WRITE: { dataSource: api, destinationType: 'sql_write', destination: { query: 'UPDATE x SET a=1' } },
      MONGODB_WRITE: { dataSource: api, destinationType: 'MONGODB_WRITE', destination: { collection: 'mine' } },
      "the gateway's MongoDB by address": { dataSource: gatewayMongo },
    };

    it.each(Object.entries(restricted))('only a super admin creates a job with %s', async (_name, fields) => {
      for (const user of [users.editor, users.admin]) {
        const refused = await as(user, 'post', '/scheduled-jobs?orgId=1').send({ ...base, ...fields }).expect(403);
        expect(refused.body.error).toMatch(/super admin/);
      }
      expect(await raw('integration_configs')).toHaveLength(0);
      await as(users.root, 'post', '/scheduled-jobs?orgId=1').send({ ...base, ...fields }).expect(201);
    });

    it.each(Object.entries(restricted))('an editor cannot change a job to %s, also through a draft', async (_name, fields) => {
      const id = await addJob({ dataSource: api, isActive: false });
      await as(users.editor, 'put', `/scheduled-jobs/${id}`).send({ ...fields, isActive: true }).expect(403);
      await as(users.editor, 'put', `/scheduled-jobs/${id}/draft`).send({ changes: fields }).expect(200);
      await as(users.editor, 'post', `/scheduled-jobs/${id}/draft/publish`).send({}).expect(403);
      await as(users.editor, 'put', `/outbound/${id}`).send(fields);
      const after = await stored(id);
      expect(after.dataSource).toEqual(api);
      expect(after.destinationType || 'HTTP_API').toBe('HTTP_API');
    });

    it('an ordinary job of an editor is unaffected', async () => {
      const created = await as(users.editor, 'post', '/scheduled-jobs').send({ ...base, dataSource: own }).expect(201);
      await as(users.editor, 'put', `/scheduled-jobs/${created.body._id}`).send({ dataSource: { ...own, query: 'SELECT 2' } }).expect(200);
    });

    it('refuses the collections of the gateway for everyone', async () => {
      for (const fields of [
        { dataSource: api, destinationType: 'MONGODB_WRITE', destination: { collection: 'users' } },
        { dataSource: { ...gatewayMongo, collection: 'users' } },
        { dataSource: { ...gatewayMongo, pipeline: [{ $lookup: { from: 'gateway_secrets', as: 'x' } }] } },
        { dataSource: { ...gatewayMongo, collection: 'integration_configs_plaintext_backup_2026' } },
      ]) {
        const refused = await as(users.root, 'post', '/scheduled-jobs?orgId=1').send({ ...base, ...fields }).expect(400);
        expect(refused.body.error).toMatch(/belongs to the gateway/);
      }
    });

    it('an existing job keeps its settings while its other fields are edited', async () => {
      const id = await addJob({ destinationType: 'MONGODB_WRITE', destination: { collection: 'users' } });
      const form = { name: 'New name', isActive: true, dataSource: { type: 'SQL', query: 'SELECT 1', host: '' }, destinationType: 'MONGODB_WRITE', destination: { collection: 'users', operation: 'insert' } };
      await as(users.editor, 'put', `/scheduled-jobs/${id}`).send(form).expect(200);
      await as(users.editor, 'put', `/scheduled-jobs/${id}`).send({ isActive: false }).expect(200);
      await as(users.editor, 'put', `/scheduled-jobs/${id}`).send({ dataSource: { type: 'SQL', query: 'SELECT 2' } }).expect(403);
      await as(users.editor, 'put', `/scheduled-jobs/${id}`).send({ 'dataSource.query': 'SELECT 2' }).expect(400);
      expect(await stored(id)).toMatchObject({ name: 'New name', isActive: false, dataSource: { query: 'SELECT 1' } });
    });

    it('testing a data source follows the same rule', async () => {
      const url = '/scheduled-jobs/test-datasource';
      await as(users.editor, 'post', url).send({ dataSource: { type: 'SQL', query: 'SELECT 1' } }).expect(403);
      expect(mockRunSource).not.toHaveBeenCalled();
      await as(users.root, 'post', `${url}?orgId=1`).send({ dataSource: { type: 'SQL', query: 'SELECT 1' } }).expect(200);
      await as(users.editor, 'post', url).send({ dataSource: own }).expect(200);
    });

    it('restoring an earlier version follows the same rule', async () => {
      const id = await addJob();
      await as(users.root, 'put', `/scheduled-jobs/${id}?orgId=1`).send({ dataSource: own }).expect(200);
      await as(users.editor, 'post', `/history/${id}/revisions/1/restore`).send({}).expect(403);
      await as(users.root, 'post', `/history/${id}/revisions/1/restore?orgId=1`).send({}).expect(200);
    });

    it('knows every collection the gateway uses', () => {
      const fs = require('fs');
      const { SYSTEM_COLLECTIONS } = require('../../src/services/scheduled-job-guard');
      const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
      const used = files(path.join(__dirname, '../../src')).filter((f) => f.endsWith('.js')).flatMap((file) =>
        [...fs.readFileSync(file, 'utf8').matchAll(/(?:collection|getCollection)\(\s*['"`]([A-Za-z_.]+)['"`]|COLLECTION\w*\s*=\s*['"]([a-z_]+)['"]|collection:\s*['"]([a-z_]+)['"]/g)].map((m) => m[1] || m[2] || m[3]));
      expect(used.length).toBeGreaterThan(100);
      expect([...new Set(used)].filter((name) => !SYSTEM_COLLECTIONS.has(name))).toEqual([]);
    });
  });

  describe('event source passwords', () => {
    const mapping = { id: 'id', orgId: 'org', eventType: 'type', payload: 'body' };
    const source = { type: 'mysql', config: { useSharedPool: false, host: 'db.example.com', user: 'reader', password: SOURCE_WORD, database: 'app', table: 'events', columnMapping: mapping } };

    it('are stored encrypted, shown masked, kept on save and readable to every reader', async () => {
      const saved = await as(users.editor, 'put', '/event-sources/1').send(source).expect(200);
      expect(JSON.stringify(await raw('event_source_configs'))).not.toContain(SOURCE_WORD);
      const shown = [saved.body, (await as(users.editor, 'get', '/event-sources/1')).body, (await as(users.editor, 'get', '/event-sources')).body[0], (await as(users.root, 'get', '/event-sources')).body[0]];
      for (const body of shown) expect(body.config).toMatchObject({ host: 'db.example.com', user: 'reader', password: MASK });

      await as(users.editor, 'put', '/event-sources/1').send({ type: 'mysql', config: { ...shown[1].config, table: 'events2' } }).expect(200);
      const { listActiveConfigs, getConfigForOrg } = require('../../src/data/event-sources');
      expect((await listActiveConfigs())[0].config).toMatchObject({ password: SOURCE_WORD, table: 'events2', columnMapping: mapping });
      expect((await getConfigForOrg(1)).config.password).toBe(SOURCE_WORD);
      expect((await db.collection('event_source_configs').aggregate([{ $match: { orgId: 1 } }]).toArray())[0].config.password).toBe(SOURCE_WORD);

      await as(users.editor, 'post', '/event-sources/test?orgId=1').send({ type: 'mysql', config: shown[1].config }).expect(200);
      expect(mockTestConnection).toHaveBeenCalledWith('mysql', expect.objectContaining({ password: SOURCE_WORD }));
      expect(JSON.stringify(await raw('audit_logs'))).not.toContain(SOURCE_WORD);
    });

    it('a mask with nothing stored behind it is refused, not saved', async () => {
      const masked = { ...source, config: { ...source.config, password: MASK } };
      await as(users.editor, 'put', '/event-sources/1').send(masked).expect(400);
      await as(users.editor, 'post', '/event-sources/test?orgId=1').send(masked).expect(400);
      expect(await raw('event_source_configs')).toHaveLength(0);
    });

    it('the source manager starts with the real password, does not restart for encryption, and never reports settings', async () => {
      const { DeliveryWorkerManager } = require('../../src/processor/delivery-worker-manager');
      await db.collection('organizations').insertOne({ orgId: 1, name: 'One' });
      // A row from before encryption.
      await db.command({ insert: 'event_source_configs', documents: [{ orgId: 1, isActive: true, updatedAt: new Date(), ...source }] });
      const manager = new DeliveryWorkerManager();
      const created = [];
      manager._createAdapter = (orgId, type, given) => {
        created.push(given);
        return { start: async () => {}, stop: async () => {}, getName: () => 'source' };
      };
      await manager._syncAdapters();
      const script = path.join(__dirname, '../../src/scripts/encrypt-integration-secrets.js');
      await db.command({ insert: 'integration_templates', documents: [{ orgId: 1, name: 'T', authConfig: { apiKey: 'template-key' } }] });
      const run = (...args) => execFileSync(process.execPath, [script, ...args], { env: process.env, encoding: 'utf8' });
      expect(run()).toMatch(/Dry run complete/);
      expect(JSON.stringify(await raw('event_source_configs'))).toContain(SOURCE_WORD);
      run('--commit');
      const stored = JSON.stringify([await raw('event_source_configs'), await raw('integration_templates')]);
      expect(stored).not.toContain(SOURCE_WORD);
      expect(stored).not.toContain('template-key');
      expect((await require('../../src/data/template-crud').listCustomTemplates(1))[0].authConfig.apiKey).toBe('template-key');
      expect(run('--commit')).not.toMatch(/Backup/);

      await manager._syncAdapters();
      expect(created).toHaveLength(1);
      expect(created[0].password).toBe(SOURCE_WORD);
      const status = JSON.stringify(await manager.getStatus());
      expect(status).not.toContain(SOURCE_WORD);
      expect(status).not.toContain('configHash');

      await db.collection('event_source_configs').updateOne({ orgId: 1 }, { $set: { 'config.password': 'next' } });
      await manager._syncAdapters();
      expect(created[1].password).toBe('next');
      await db.collection('organizations').deleteMany({});
    });
  });

  it('the signing salt of generated headers is masked and encrypted', async () => {
    const { maskIntegrationSecrets } = require('../../src/utils/integration-secrets');
    const auth1 = { headers: {}, dynamicHeaders: { key: 'tenant', salt: 's4lt', nonceHeader: 'n' } };
    await db.collection('integration_configs').insertOne({ orgId: 1, outgoingAuthConfig: auth1 });
    expect(JSON.stringify(await raw('integration_configs'))).not.toContain('s4lt');
    const read = await db.collection('integration_configs').findOne({ orgId: 1 });
    expect(read.outgoingAuthConfig).toEqual(auth1);
    expect(maskIntegrationSecrets(read).outgoingAuthConfig.dynamicHeaders).toEqual({ key: 'tenant', salt: MASK, nonceHeader: 'n' });
  });

  describe('super admin accounts', () => {
    it('an admin cannot create one, become one or change one', async () => {
      const root = `/admin/users/${users.root._id}`;
      const attempts = [
        ['post', '/admin/users', { email: 'n@example.com', password: FIRST_WORD, role: 'SUPER_ADMIN' }],
        ['post', '/admin/users', { email: 'n@example.com', password: FIRST_WORD, role: ['SUPER_ADMIN'], orgId: 1 }],
        ['put', `/admin/users/${users.admin._id}`, { role: 'SUPER_ADMIN' }],
        ['put', root, { email: 'mine@example.com' }],
        ['put', root, { role: 'VIEWER', orgId: 1 }],
        ['patch', `${root}/disable`, { isActive: false }],
        ['post', `${root}/reset-password`, { password: OTHER_WORD }],
        ['put', `/users/${users.root._id}`, { isActive: false }],
        ['put', `/users/${users.root._id}/role`, { role: 'VIEWER' }],
        ['put', `/users/${users.root._id}/password`, { newPassword: OTHER_WORD }],
        ['delete', `/users/${users.root._id}`, {}],
      ];
      for (const [method, url, body] of attempts) {
        const res = await as(users.admin, method, url).send(body);
        expect([url, res.status]).toEqual([url, 403]);
      }
      await as(users.admin, 'put', `/users/${users.editor._id}/role`).send({ role: ['SUPER_ADMIN'] }).expect(400);
      expect(await db.collection('users').countDocuments({ role: 'SUPER_ADMIN' })).toBe(1);
      expect(await db.collection('users').findOne({ _id: users.root._id })).toEqual(users.root);
    });

    it('an admin still manages other accounts, and a super admin everything', async () => {
      await as(users.admin, 'post', '/admin/users').send({ email: 'n@example.com', password: FIRST_WORD, role: 'ORG_ADMIN', orgId: 1 }).expect(201);
      await as(users.admin, 'post', `/admin/users/${users.editor._id}/reset-password`).send({ password: NEW_WORD }).expect(200);
      await as(users.root, 'post', '/admin/users').send({ email: 'r2@example.com', password: FIRST_WORD, role: 'SUPER_ADMIN' }).expect(201);
      expect(JSON.stringify(await raw('audit_logs'))).not.toContain('$2');
    });
  });

  describe('access ends with the account', () => {
    const who = async (user, given) => (await as(user, 'get', '/who', given)).body;
    const past = () => Math.floor(Date.now() / 1000) - 600;

    it('a role or organization change applies to sessions already open', async () => {
      const session = token(users.admin);
      expect(await who(users.admin, session)).toEqual({ role: 'ADMIN', orgId: 1 });
      await db.collection('users').updateOne({ _id: users.admin._id }, { $set: { role: 'VIEWER', orgId: 2 } });
      auth.clearUserStatusCache();
      expect(await who(users.admin, session)).toEqual({ role: 'VIEWER', orgId: 2 });
    });

    it('a password reset ends open sessions; a new sign-in in the same second works', async () => {
      const session = token(users.editor, {}, past());
      await as(users.admin, 'post', `/admin/users/${users.editor._id}/reset-password`).send({ password: NEW_WORD }).expect(200);
      auth.clearUserStatusCache();
      await as(users.editor, 'get', '/who', session).expect(401);
      await as(users.editor, 'get', '/who', token(users.editor)).expect(200);
      const { passwordChangedAt } = await db.collection('users').findOne({ _id: users.editor._id });
      await as(users.editor, 'get', '/who', token(users.editor, {}, Math.floor(passwordChangedAt.getTime() / 1000))).expect(200);
    });

    it('someone changing their own password stays signed in here and is signed out elsewhere', async () => {
      const here = token(users.editor, {}, past());
      const elsewhere = token(users.editor, {}, past() - 5);
      await as(users.editor, 'put', `/users/${users.editor._id}/password`, here).send({ currentPassword: OLD_WORD, newPassword: CHANGED_WORD }).expect(200);
      auth.clearUserStatusCache();
      await as(users.editor, 'get', '/who', here).expect(200);
      await as(users.editor, 'get', '/who', elsewhere).expect(401);
      const root = token(users.root, {}, past());
      await as(users.root, 'post', `/admin/users/${users.root._id}/reset-password`, root).send({ password: NEW_WORD }).expect(200);
      auth.clearUserStatusCache();
      await as(users.root, 'get', '/who', root).expect(200);
    });

    it('accounts that never changed their password keep old sessions', async () => {
      await as(users.editor, 'get', '/who', token(users.editor, {}, past())).expect(200);
    });

    it('impersonation keeps the role and organization it was issued for', async () => {
      const session = token(users.root, { role: 'ORG_ADMIN', orgId: 2, impersonated: true, impersonatedBy: String(users.root._id) }, past());
      await db.collection('users').updateOne({ _id: users.root._id }, { $set: { passwordChangedAt: new Date() } });
      expect(await who(users.root, session)).toEqual({ role: 'ORG_ADMIN', orgId: 2 });
    });

    it('personal keys follow their owner; keys for partner systems do not', async () => {
      const key = async (value, record) => {
        await db.collection('api_keys').insertOne({ keyHash: crypto.createHash('sha256').update(value).digest('hex'), revokedAt: null, ...record });
        return async () => (await request(app).get('/who').set('x-api-key', value)).body;
      };
      const demoted = await key('k1', { role: 'ADMIN', orgId: 1, createdBy: String(users.other._id) });
      const partner = await key('k2', { role: 'API_KEY', orgId: 7, createdBy: String(users.other._id) });
      const impersonating = await key('k3', { role: 'ORG_ADMIN', orgId: 5, createdBy: String(users.root._id) });
      const scoped = await key('k4', { role: 'SUPER_ADMIN', orgId: 9, createdBy: String(users.root._id) });
      expect(await demoted()).toEqual({ role: 'ORG_ADMIN', orgId: 2 });
      expect(await partner()).toEqual({ role: 'API_KEY', orgId: 7 });
      expect(await impersonating()).toEqual({ role: 'ORG_ADMIN', orgId: 5 });
      expect(await scoped()).toEqual({ role: 'SUPER_ADMIN', orgId: 9 });
    });
  });
});
