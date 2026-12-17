'use strict';

const express = require('express');
const request = require('supertest');
const { createFakeDb } = require('../support/fake-mongo-db');

jest.mock('../../src/middleware/auth', () => ({ requireRole: (roles) => (req, res, next) => (roles.includes(req.headers['x-role']) ? next() : res.status(403).json({ error: 'forbidden' })) }));
jest.mock('../../src/logger', () => ({ log: jest.fn() }));

const { createCheckRunner } = require('../../src/services/health-check-runs');
const { createHealthCheckRouter } = require('../../src/routes/health-check');

const pass = { ok: true, paused: false, checks: [{ name: 'workers', ok: true, detail: '5 workers running' }] };
const fail = { ok: false, paused: false, checks: [{ name: 'workers', ok: true, detail: 'ok' }, { name: 'credentials', ok: false, detail: '2 cannot be decrypted' }] };

let db;
const runner = (runGate, extra = {}) => createCheckRunner({ getDb: () => db, runGate, observeMs: 1, waitMs: 200, ...extra });

beforeEach(() => { db = createFakeDb(); });

describe('health check runner', () => {
  it('runs the check, stores the result and returns it', async () => {
    const r = runner(jest.fn(async () => pass));
    const out = await r.start({ by: 'admin@example.com' });
    expect(out.run).toMatchObject({ status: 'passed', by: 'admin@example.com' });
    expect(out.run.checks[0]).toEqual(pass.checks[0]);
    const stored = (await r.overview()).runs;
    expect(stored).toHaveLength(1);
    expect(stored[0].status).toBe('passed');
  });

  it('marks a run failed when any check fails, and keeps every check line', async () => {
    const out = await runner(jest.fn(async () => fail)).start({});
    expect(out.run.status).toBe('failed');
    expect(out.run.checks.map((c) => c.name)).toEqual(['workers', 'credentials']);
  });

  it('turns a crash of the check itself into a failed run with a plain message', async () => {
    const out = await runner(jest.fn(async () => { throw new Error('mongo down'); })).start({});
    expect(out.run.status).toBe('failed');
    expect(out.run.checks[0].detail).toMatch(/Could not run: mongo down/);
  });

  it('passes a short observe time to the check, not the 60 second default', async () => {
    const gate = jest.fn(async () => pass);
    await createCheckRunner({ getDb: () => db, runGate: gate, observeMs: 15000, waitMs: 200 }).start({});
    expect(gate).toHaveBeenCalledWith({ observeMs: 15000 });
  });

  it('refuses a second run while one is in progress', async () => {
    let release;
    const r = runner(() => new Promise((resolve) => { release = () => resolve(pass); }), { waitMs: 20 });
    const first = await r.start({});
    expect(first).toMatchObject({ started: true, running: true });
    expect(await r.start({})).toMatchObject({ started: false, running: true });
    expect((await r.overview()).running).toBe(true);
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await r.overview()).running).toBe(false);
    expect((await r.overview()).runs[0].status).toBe('passed');
  });

  it('keeps only the newest 20 runs', async () => {
    const r = runner(jest.fn(async () => pass));
    for (let i = 0; i < 23; i += 1) await r.start({});
    expect((await db.collection('post_restart_check_runs').find({}).toArray()).length).toBe(20);
  });
});

describe('health check API', () => {
  const app = (r) => { const a = express(); a.use(express.json()); a.use((req, _res, next) => { req.user = { email: req.headers['x-user-email'] }; next(); }); a.use('/hc', createHealthCheckRouter({ runner: r })); return a; };

  it('is for super admins only', async () => {
    const r = runner(jest.fn(async () => pass));
    await request(app(r)).get('/hc').set('x-role', 'ADMIN').expect(403);
    await request(app(r)).post('/hc/run').set('x-role', 'ADMIN').expect(403);
  });

  it('runs the check and returns the result with who asked', async () => {
    const r = runner(jest.fn(async () => fail));
    const res = await request(app(r)).post('/hc/run').set('x-role', 'SUPER_ADMIN').set('x-user-email', 'admin@example.com').expect(200);
    expect(res.body.run).toMatchObject({ status: 'failed', by: 'admin@example.com' });
    const list = await request(app(r)).get('/hc').set('x-role', 'SUPER_ADMIN').expect(200);
    expect(list.body.runs).toHaveLength(1);
    expect(list.body.running).toBe(false);
  });

  it('says 202 when it is still running and 409 for a second request', async () => {
    let release;
    const r = runner(() => new Promise((resolve) => { release = () => resolve(pass); }), { waitMs: 20 });
    await request(app(r)).post('/hc/run').set('x-role', 'SUPER_ADMIN').expect(202);
    await request(app(r)).post('/hc/run').set('x-role', 'SUPER_ADMIN').expect(409);
    release();
  });
});
