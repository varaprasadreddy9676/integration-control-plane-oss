'use strict';

const express = require('express');
const request = require('supertest');
const { MongoClient } = require('mongodb');
const { createSetupRouter } = require('../../src/routes/setup');

const runMongoTest = process.env.STAGE_MONGO_TEST_URI ? describe : describe.skip;

runMongoTest('first-run setup with real MongoDB', () => {
  let client;
  let db;
  let app;

  beforeAll(async () => {
    client = new MongoClient(process.env.STAGE_MONGO_TEST_URI);
    await client.connect();
    db = client.db(`icp_setup_test_${process.pid}`);
    await db.dropDatabase();
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 'test-admin', role: 'SUPER_ADMIN' }; req.authType = 'jwt'; next(); });
    app.use('/api/v1/setup', createSetupRouter({ db: async () => db, setupCode: 'test-code' }));
  });

  afterAll(async () => {
    if (db) await db.dropDatabase();
    if (client) await client.close();
  });

  it('persists one first admin under parallel requests, then closes admin creation', async () => {
    const body = { name: 'First Admin', email: 'mongo-admin@example.com', password: 'StrongPassword1!' };
    const responses = await Promise.all([
      request(app).post('/api/v1/setup/admin').send(body),
      request(app).post('/api/v1/setup/admin').send(body),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await db.collection('users').countDocuments({})).toBe(1);
    expect(await db.collection('setup_audit').countDocuments({ action: 'first_admin_created' })).toBe(1);
    expect((await request(app).post('/api/v1/setup/admin').send(body)).status).toBe(409);
  });
});
