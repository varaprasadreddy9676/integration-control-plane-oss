'use strict';

const http = require('node:http');
const { createHandler } = require('../../../deploy/demo/ops-agent/agent');
const { createComponentsOpsRouter, secretMatches } = require('../../src/routes/components-ops');
const express = require('express');
const request = require('supertest');

function startAgent(options) {
  const server = http.createServer(createHandler(options));
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

function post(port, body, rawBody) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/action', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      let response = ''; res.setEncoding('utf8'); res.on('data', (chunk) => { response += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: response ? JSON.parse(response) : {} }));
    });
    req.on('error', reject); req.end(rawBody || JSON.stringify(body));
  });
}

describe('demo ops agent allowlist', () => {
  let server; let port;
  afterEach(async () => { if (server) await new Promise((resolve) => server.close(resolve)); server = null; });

  it('rejects unknown actions and injection-looking service names', async () => {
    ({ server, port } = await startAgent({ secret: 'shared-secret', executeAction: async () => ({}) }));
    expect((await post(port, { secret: 'shared-secret', action: 'docker run alpine' })).status).toBe(400);
    expect((await post(port, { secret: 'shared-secret', action: 'restart.mongodb;touch /tmp/x' })).status).toBe(400);
  });

  it('rejects bad shared secrets with a constant-time equality guard', async () => {
    ({ server, port } = await startAgent({ secret: 'shared-secret', executeAction: async () => ({}) }));
    expect((await post(port, { secret: 'wrong', action: 'status' })).status).toBe(403);
    expect(secretMatches('shared-secret', 'shared-secret')).toBe(true);
    expect(secretMatches('shared-secret', 'different')).toBe(false);
  });

  it('rejects request bodies above the byte limit', async () => {
    ({ server, port } = await startAgent({ secret: 'shared-secret', executeAction: async () => ({}) }));
    expect((await post(port, {}, JSON.stringify({ secret: 'shared-secret', action: 'status', extra: 'x'.repeat(9000) }))).status).toBe(413);
  });

  it('refuses concurrent operations while one action is running', async () => {
    let finish;
    ({ server, port } = await startAgent({ secret: 'shared-secret', executeAction: () => new Promise((resolve) => { finish = resolve; }) }));
    const first = post(port, { secret: 'shared-secret', action: 'status' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await post(port, { secret: 'shared-secret', action: 'status' })).status).toBe(409);
    finish({ done: true });
    expect((await first).status).toBe(200);
  });

  it('rate limits action requests', async () => {
    ({ server, port } = await startAgent({ secret: 'shared-secret', rateLimit: 1, executeAction: async () => ({}) }));
    expect((await post(port, { secret: 'shared-secret', action: 'status' })).status).toBe(200);
    expect((await post(port, { secret: 'shared-secret', action: 'status' })).status).toBe(429);
  });
});

describe('backend component ops authorization and audit', () => {
  const appFor = (role, execute, audit, logged = async () => {}) => {
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 'user-1', email: 'operator@example.invalid', role }; next(); });
    app.use('/components', createComponentsOpsRouter({ execute, getAuditDb: () => ({ collection: () => ({ insertOne: audit }) }), audit: logged }));
    return app;
  };

  it('returns 403 to a non-super-admin', async () => {
    const execute = jest.fn(); const audit = jest.fn();
    await request(appFor('ADMIN', execute, audit)).post('/components/action').send({ action: 'status' }).expect(403);
    expect(execute).not.toHaveBeenCalled(); expect(audit).not.toHaveBeenCalled();
  });

  it('writes an audit entry containing the actor, action, and outcome', async () => {
    let record; const execute = jest.fn(async () => ({ state: 'healthy' }));
    const audit = jest.fn(async (entry) => { record = entry; });
    await request(appFor('SUPER_ADMIN', execute, audit)).post('/components/action').send({ action: 'status' }).expect(200);
    expect(record).toMatchObject({ action: 'component_operation', resourceId: 'status', adminId: 'user-1', adminRole: 'SUPER_ADMIN', success: true });
  });

  it('records changes, and failed ones, for the Audit log page but not mere look-ups', async () => {
    const logged = jest.fn(async () => {});
    const execute = jest.fn(async (action) => { if (action === 'restart.clickhouse') throw new Error('It did not start.'); return {}; });
    const app = appFor('SUPER_ADMIN', execute, jest.fn(async () => {}), logged);
    await request(app).post('/components/action').send({ action: 'status' }).expect(200);
    expect(logged).not.toHaveBeenCalled();
    await request(app).post('/components/action').send({ action: 'restart.mongodb' }).expect(200);
    await request(app).post('/components/action').send({ action: 'restart.clickhouse' }).expect(502);
    expect(logged.mock.calls.map(([entry]) => [entry.resourceId, entry.success, entry.errorMessage])).toEqual([
      ['restart.mongodb', true, null], ['restart.clickhouse', false, 'It did not start.'],
    ]);
  });
});

describe('components availability', () => {
  const saved = { demo: process.env.DEMO_CLICKHOUSE_ENABLED, plain: process.env.CLICKHOUSE_ENABLED };
  afterEach(() => {
    for (const [key, value] of [['DEMO_CLICKHOUSE_ENABLED', saved.demo], ['CLICKHOUSE_ENABLED', saved.plain]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const availability = () => {
    const app = express();
    app.use('/', createComponentsOpsRouter({ execute: async () => ({}) }));
    return request(app).get('/availability');
  };

  it('reports ClickHouse on for a plain compose install where only CLICKHOUSE_ENABLED is set', async () => {
    delete process.env.DEMO_CLICKHOUSE_ENABLED;
    process.env.CLICKHOUSE_ENABLED = 'true';
    expect((await availability()).body.clickhouseEnabled).toBe(true);
  });

  it('lets the demo installer setting decide when it is present', async () => {
    process.env.DEMO_CLICKHOUSE_ENABLED = 'false';
    process.env.CLICKHOUSE_ENABLED = 'true';
    expect((await availability()).body.clickhouseEnabled).toBe(false);
  });
});
