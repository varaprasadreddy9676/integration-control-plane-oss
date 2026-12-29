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
const scheduler = () => ({
  status: async () => ({ running: false, nextRunAt: null, lastResult: null }),
  arm: jest.fn(async () => {}),
  start: jest.fn(() => ({ started: true, done: Promise.resolve() })),
  restorePoints: jest.fn(async () => [{ name: 'baseline-1.icpbackup.gz', bytes: 5 }]),
  startRestore: jest.fn(() => ({ started: true, done: Promise.resolve() })),
  removePreview: jest.fn(async () => {}),
  previewCleanup: jest.fn(async () => ({ total: 7, counts: { execution_logs: 7 } })),
  cleanupNow: jest.fn(async () => ({ deleted: { execution_logs: 7 } })),
});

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
    expect(res.body.destinationTypes).toEqual(['local', 's3', 'azure']);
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

  it('never sends the secret key to the browser', async () => {
    const destination = { type: 's3', bucket: 'my-backups', region: 'ap-south-1', accessKeyId: 'AKIA', secretAccessKey: 'very-secret' };
    const res = await request(app(scheduler())).put('/backups/settings').set('x-role', 'SUPER_ADMIN').send({ destination }).expect(200);
    expect(res.body.settings.destination.hasSecretKey).toBe(true);
    expect(res.text).not.toMatch(/very-secret|Encrypted/);
  });

  it('says why the storage cannot be read, instead of showing no backups', async () => {
    const sch = { ...scheduler(), restorePoints: async () => { throw new Error('The bucket is in another region.'); } };
    const res = await request(app(sch)).get('/backups').set('x-role', 'SUPER_ADMIN').expect(200);
    expect(res.body).toMatchObject({ restorePoints: [], destinationError: 'The bucket is in another region.' });
  });

  it('lists what can be restored', async () => {
    const res = await request(app(scheduler())).get('/backups').set('x-role', 'SUPER_ADMIN').expect(200);
    expect(res.body.restorePoints[0].name).toBe('baseline-1.icpbackup.gz');
  });

  it('restores into a preview by default, and into live data only with a confirmation', async () => {
    const sch = scheduler();
    await request(app(sch)).post('/backups/restore').set('x-role', 'SUPER_ADMIN').send({}).expect(202);
    expect(sch.startRestore).toHaveBeenLastCalledWith({ live: false });
    await request(app(sch)).post('/backups/restore').set('x-role', 'SUPER_ADMIN').send({ live: true }).expect(400);
    await request(app(sch)).post('/backups/restore').set('x-role', 'SUPER_ADMIN').send({ live: true, confirm: true }).expect(202);
    expect(sch.startRestore).toHaveBeenLastCalledWith({ live: true });
    sch.startRestore = jest.fn(() => ({ started: false, done: Promise.resolve() }));
    await request(app(sch)).post('/backups/restore').set('x-role', 'SUPER_ADMIN').send({}).expect(409);
  });

  it('removes the preview copy, previews and runs the log cleanup', async () => {
    const sch = scheduler();
    await request(app(sch)).delete('/backups/restore/preview').set('x-role', 'SUPER_ADMIN').expect(200);
    expect(sch.removePreview).toHaveBeenCalled();
    const preview = await request(app(sch)).get('/backups/cleanup/preview').set('x-role', 'SUPER_ADMIN').expect(200);
    expect(preview.body.preview.total).toBe(7);
    const run = await request(app(sch)).post('/backups/cleanup/run').set('x-role', 'SUPER_ADMIN').expect(200);
    expect(run.body.cleanup.deleted.execution_logs).toBe(7);
    await request(app(sch)).post('/backups/cleanup/run').set('x-role', 'ADMIN').expect(403);
  });
});
