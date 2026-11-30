'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn(), getDb: jest.fn(), toObjectId: jest.fn((id) => id) }));
jest.mock('../../src/logger', () => ({ log: jest.fn() }));
jest.mock('../../src/config', () => ({ security: { jwtSecret: 'test-jwt-secret', jwtExpiresIn: '1h' } }));

const mongodb = require('../../src/mongodb');
const { createSetupRouter, isLoopbackWithoutForwardingHeaders, passwordError } = require('../../src/routes/setup');

function collectionMock(collections) {
  return { collection: (name) => collections[name] };
}

function buildApp(db) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 'admin-id', role: 'SUPER_ADMIN', email: 'admin@example.com' };
    req.authType = 'jwt';
    next();
  });
  app.use('/api/v1/setup', createSetupRouter({ db: async () => db, setupCode: 'setup-code-for-test' }));
  return app;
}

describe('first-run setup routes', () => {
  it('requires setup code from non-loopback clients and ignores spoofed forwarded loopback headers', () => {
    expect(isLoopbackWithoutForwardingHeaders({ socket: { remoteAddress: '127.0.0.1' }, headers: {} })).toBe(true);
    expect(isLoopbackWithoutForwardingHeaders({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '127.0.0.1' } })).toBe(false);
    expect(isLoopbackWithoutForwardingHeaders({ socket: { remoteAddress: '::ffff:10.0.0.2' }, headers: {} })).toBe(false);
  });

  it('enforces password strength rules', () => {
    expect(passwordError('')).toBeTruthy();
    expect(passwordError('password')).toBeTruthy();
    expect(passwordError('Abcdefghij1!')).toBeNull();
  });

  it('does not let a forwarded loopback address bypass the setup code check', async () => {
    const users = { countDocuments: jest.fn().mockResolvedValue(0), insertOne: jest.fn() };
    const db = collectionMock({ users, organizations: { countDocuments: jest.fn().mockResolvedValue(0) } });
    const app = buildApp(db);
    const status = await request(app).get('/api/v1/setup/status').set('X-Forwarded-For', '127.0.0.1');
    expect(status.body.requiresSetupCode).toBe(true);
    const response = await request(app).post('/api/v1/setup/admin').set('X-Forwarded-For', '127.0.0.1').send({
      name: 'First Admin', email: 'admin@example.com', password: 'StrongPassword1!',
    });
    expect(response.status).toBe(401);
    expect(users.insertOne).not.toHaveBeenCalled();
  });

  it('lets only one parallel first admin insert win and closes setup after completion', async () => {
    let users = [];
    let setupLock = false;
    const collections = {
      users: {
        countDocuments: jest.fn(async () => users.length),
        insertOne: jest.fn(async (user) => { users.push({ ...user, _id: 'admin-id' }); return { insertedId: 'admin-id' }; }),
      },
      setup_locks: {
        insertOne: jest.fn(async () => {
          if (setupLock) { const error = new Error('duplicate'); error.code = 11000; throw error; }
          setupLock = true; return { insertedId: 'lock-id' };
        }),
      },
      setup_audit: { insertOne: jest.fn(async () => ({ insertedId: 'audit-id' })) },
      organizations: { countDocuments: jest.fn(async () => 0) },
      counters: { findOneAndUpdate: jest.fn(async () => ({ value: { sequence: 1 } })) },
    };
    const db = collectionMock(collections);
    mongodb.getDbSafe.mockResolvedValue(db);
    const app = buildApp(db);
    const payload = { name: 'First Admin', email: 'admin@example.com', password: 'StrongPassword1!' };
    const results = await Promise.all([
      request(app).post('/api/v1/setup/admin').send(payload),
      request(app).post('/api/v1/setup/admin').send(payload),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    expect(users).toHaveLength(1);
    const closed = await request(app).post('/api/v1/setup/admin').send(payload);
    expect(closed.status).toBe(409);
  });
});
