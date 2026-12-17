'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');

jest.mock('../../src/middleware/auth', () => ({ requireRole: (roles) => (req, res, next) => (roles.includes(req.headers['x-role']) ? next() : res.status(403).json({ error: 'forbidden' })) }));
jest.mock('../../src/logger', () => ({ log: jest.fn() }));

const { createUpdaterClient } = require('../../src/services/updates/updater-client');
const { createUpdatesRouter } = require('../../src/routes/updates');

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

let dir;
const writeStatus = (status) => fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(status));
const readRequest = () => fs.readFileSync(path.join(dir, 'request.txt'), 'utf8');
const idle = (extra = {}) => ({
  state: 'idle', heartbeatAt: iso(1000), current: { sha: SHA_A }, latest: { sha: SHA_B }, behind: 1, ...extra,
});

function app() {
  const a = express(); a.use(express.json());
  a.use((req, _res, next) => { req.user = { email: req.headers['x-user-email'] }; next(); });
  a.use('/updates', createUpdatesRouter({ client: createUpdaterClient({ dir }) }));
  a.use((err, req, res, _next) => res.status(err.statusCode || 500).json({ error: err.message }));
  return a;
}
const asAdmin = (r) => r.set('x-role', 'SUPER_ADMIN').set('x-user-email', 'admin@example.com');

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icp-upd-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('updates API', () => {
  it('is for super admins only', async () => {
    await request(app()).get('/updates').set('x-role', 'ADMIN').expect(403);
    await request(app()).post('/updates/check').set('x-role', 'ADMIN').expect(403);
    await request(app()).post('/updates/apply').set('x-role', 'ADMIN').expect(403);
    await request(app()).post('/updates/restart').set('x-role', 'ADMIN').expect(403);
  });

  it('says the updater is not installed when there is no status file', async () => {
    const res = await asAdmin(request(app()).get('/updates')).expect(200);
    expect(res.body).toMatchObject({ installed: false, busy: false });
    await asAdmin(request(app()).post('/updates/check')).expect(409);
    expect(fs.existsSync(path.join(dir, 'request.txt'))).toBe(false);
  });

  it('says it is not installed when the folder is missing (a plain install without the updater)', async () => {
    const gone = createUpdaterClient({ dir: path.join(dir, 'nope') });
    expect((await gone.overview()).installed).toBe(false);
  });

  it('shows the running and the latest version', async () => {
    writeStatus(idle({ commits: [{ sha: SHA_B, subject: 'new thing' }] }));
    const res = await asAdmin(request(app()).get('/updates')).expect(200);
    expect(res.body).toMatchObject({ installed: true, busy: false, stalled: false, behind: 1 });
    expect(res.body.latest.sha).toBe(SHA_B);
    expect(res.body.commits[0].subject).toBe('new thing');
  });

  it('writes a check request with a fresh id and who asked', async () => {
    writeStatus(idle());
    const res = await asAdmin(request(app()).post('/updates/check')).expect(202);
    expect(res.body.requested).toBe(true);
    const text = readRequest();
    expect(text).toMatch(/^id=[A-Za-z0-9_-]{8,64}$/m);
    expect(text).toMatch(/^action=check$/m);
    expect(text).toMatch(/^by=admin@example.com$/m);
  });

  it('apply needs a check first, and the version the user saw must still be the latest', async () => {
    writeStatus({ state: 'idle', heartbeatAt: iso(1000) });
    await asAdmin(request(app()).post('/updates/apply').send({ target: SHA_B })).expect(409);

    writeStatus(idle());
    const stale = await asAdmin(request(app()).post('/updates/apply').send({ target: SHA_A })).expect(409);
    expect(stale.body.error).toMatch(/newer version|check again/i);
    expect(fs.existsSync(path.join(dir, 'request.txt'))).toBe(false);

    await asAdmin(request(app()).post('/updates/apply').send({ target: SHA_B })).expect(202);
    expect(readRequest()).toMatch(`target=${SHA_B}`);
    expect(readRequest()).toMatch(/^action=apply$/m);
  });

  it('rejects a malformed target', async () => {
    writeStatus(idle());
    await asAdmin(request(app()).post('/updates/apply').send({ target: 'main; rm -rf /' })).expect(400);
  });

  it('refuses a second request while one is running', async () => {
    writeStatus(idle({ state: 'applying', heartbeatAt: iso(5000) }));
    const res = await asAdmin(request(app()).post('/updates/apply').send({ target: SHA_B })).expect(409);
    expect(res.body.error).toMatch(/already/i);
    const overview = await asAdmin(request(app()).get('/updates')).expect(200);
    expect(overview.body).toMatchObject({ busy: true, stalled: false });
  });

  it('treats a run that stopped reporting as stalled and allows a new request', async () => {
    writeStatus(idle({ state: 'applying', heartbeatAt: iso(10 * 60 * 1000) }));
    const overview = await asAdmin(request(app()).get('/updates')).expect(200);
    expect(overview.body).toMatchObject({ busy: false, stalled: true });
    await asAdmin(request(app()).post('/updates/check')).expect(202);
  });

  it('writes a restart request without needing a check first, and records who asked', async () => {
    writeStatus({ state: 'idle', heartbeatAt: iso(1000) });
    const res = await asAdmin(request(app()).post('/updates/restart')).expect(202);
    expect(res.body.requested).toBe(true);
    const text = readRequest();
    expect(text).toMatch(/^action=restart$/m);
    expect(text).toMatch(/^target=$/m);
    expect(text).toMatch(/^by=admin@example.com$/m);
  });

  it('refuses a restart while an update or another restart is running', async () => {
    writeStatus(idle({ state: 'restarting', heartbeatAt: iso(5000) }));
    await asAdmin(request(app()).post('/updates/restart')).expect(409);
    const overview = await asAdmin(request(app()).get('/updates')).expect(200);
    expect(overview.body).toMatchObject({ busy: true });
    expect(fs.existsSync(path.join(dir, 'request.txt'))).toBe(false);
  });

  it('says restart is not available when the updater is not installed', async () => {
    await asAdmin(request(app()).post('/updates/restart')).expect(409);
  });

  it('returns the end of the update log', async () => {
    writeStatus(idle());
    fs.writeFileSync(path.join(dir, 'update.log'), Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n'));
    const res = await asAdmin(request(app()).get('/updates/log')).expect(200);
    expect(res.body.lines).toHaveLength(150);
    expect(res.body.lines[149]).toBe('line 299');
  });

  it('ignores a damaged status file instead of failing', async () => {
    fs.writeFileSync(path.join(dir, 'status.json'), '{not json');
    const res = await asAdmin(request(app()).get('/updates')).expect(200);
    expect(res.body.installed).toBe(false);
  });
});
