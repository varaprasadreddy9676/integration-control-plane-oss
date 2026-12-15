'use strict';

const express = require('express');
const request = require('supertest');
const { createFakeDb } = require('../support/fake-mongo-db');

let mockDb;
jest.mock('../../src/mongodb', () => ({ getDb: () => mockDb }));
jest.mock('../../src/middleware/auth', () => ({ requireRole: (roles) => (req, res, next) => (roles.includes(req.headers['x-role']) ? next() : res.status(403).json({ error: 'forbidden' })) }));
jest.mock('../../src/logger', () => ({ log: jest.fn() }));

const { createBackupsRouter } = require('../../src/routes/backups');

function app(scheduler) {
  const a = express(); a.use(express.json());
  a.use('/backups', createBackupsRouter({ getScheduler: () => scheduler }));
  a.use((err, req, res, _next) => res.status(err.statusCode || 500).json({ error: err.message }));
  return a;
}
const scheduler = () => ({ status: async () => ({ running: false, nextRunAt: null, lastResult: null }), arm: jest.fn(async () => {}), start: jest.fn(() => ({ started: true, done: Promise.resolve() })) });

describe('backups routes', () => {
  beforeEach(() => { mockDb = createFakeDb(); mockDb.collection('backup_settings').findOne = async () => null; });

  it('is for super admins only', async () => {
    await request(app(scheduler())).get('/backups').set('x-role', 'ADMIN').expect(403);
    await request(app(scheduler())).post('/backups/run').set('x-role', 'ADMIN').expect(403);
  });

  it('returns settings, status and recent runs', async () => {
    await mockDb.collection('backup_runs').insertOne({ _id: 'r1', status: 'ok', startedAt: new Date() });
    const res = await request(app(scheduler())).get('/backups').set('x-role', 'SUPER_ADMIN').expect(200);
    expect(res.body.settings.enabled).toBe(false);
    expect(res.body.destinationTypes).toEqual(['local']);
    expect(res.body.runs[0].status).toBe('ok');
  });

  it('saves settings and re-arms the timer; rejects bad ones in plain words', async () => {
    const sch = scheduler();
    await request(app(sch)).put('/backups/settings').set('x-role', 'SUPER_ADMIN').send({ enabled: true, timeOfDay: '03:15' }).expect(200);
    expect(sch.arm).toHaveBeenCalled();
    const bad = await request(app(sch)).put('/backups/settings').set('x-role', 'SUPER_ADMIN').send({ timeOfDay: '99:99' }).expect(400);
    expect(bad.body.error).toMatch(/02:30/);
  });

  it('starts a run (202) and refuses a second at the same time (409)', async () => {
    const sch = scheduler();
    await request(app(sch)).post('/backups/run').set('x-role', 'SUPER_ADMIN').expect(202);
    sch.start = jest.fn(() => ({ started: false, done: Promise.resolve() }));
    await request(app(sch)).post('/backups/run').set('x-role', 'SUPER_ADMIN').expect(409);
  });

  it('tests a destination without saving it', async () => {
    const res = await request(app(scheduler())).post('/backups/test-destination').set('x-role', 'SUPER_ADMIN').send({ destination: { type: 'local', path: require('os').tmpdir() } }).expect(200);
    expect(res.body.ok).toBe(true);
  });
});
