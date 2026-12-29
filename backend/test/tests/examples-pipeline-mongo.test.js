'use strict';

const URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = URI ? describe : describe.skip;
if (URI) {
  if (/:(27017|3545)(?:\/|\?|$)/.test(URI)) throw new Error('Examples Mongo test must use a throwaway URI, never host MongoDB 27017 or the default API port');
  process.env.MONGODB_URI = URI;
  process.env.MONGODB_DATABASE = `examples_gallery_test_${process.pid}`;
  process.env.DEMO_TARGET_ENABLED = 'true';
}

const express = require('express');
const request = require('supertest');
const mongodb = require('../../src/mongodb');
const catalog = require('../../src/examples/catalog');
const demo = require('../../src/examples/demo-target');

describeMongo('examples install and real delivery pipeline (throwaway MongoDB)', () => {
  let db;
  let app;
  const orgId = 990099;

  beforeAll(async () => {
    db = await mongodb.connect();
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: 'gallery-test-user', role: 'ORG_ADMIN', orgId };
      req.orgId = orgId;
      next();
    });
    app.use('/api/v1/examples', require('../../src/routes/examples'));
  }, 20000);

  beforeEach(async () => {
    for (const name of ['integration_configs', 'integration_revisions', 'execution_logs', 'audit_logs', 'stage_runs', 'stage_state', 'stage_jobs', 'stage_definitions']) {
      await db.collection(name).deleteMany({ orgId });
    }
  });

  afterAll(async () => {
    for (const name of ['integration_configs', 'integration_revisions', 'execution_logs', 'audit_logs', 'stage_runs', 'stage_state', 'stage_jobs', 'stage_definitions']) {
      await db.collection(name).deleteMany({ orgId }).catch(() => {});
    }
    await mongodb.close();
    delete process.env.DEMO_TARGET_ENABLED;
  });

  it('installs an example where the sample organization has its own integrations', async () => {
    await db.collection('integration_configs').insertMany([1, 2].map((n) => ({ orgId, name: `Sample ${n}`, galleryExampleId: 'demo-viewer', galleryExampleConfig: null })));
    expect((await request(app).post('/api/v1/examples/simple-webhook/install')).status).toBe(201);
    expect((await request(app).post('/api/v1/examples/simple-webhook/install')).status).toBe(200);
  });

  it('installs once, runs the sample through the delivery engine and persists the trace', async () => {
    const install = await request(app).post('/api/v1/examples/simple-webhook/install');
    expect(install.status).toBe(201);
    expect(install.body.integration.name).toBe('Example: Simple webhook');
    const repeated = await request(app).post('/api/v1/examples/simple-webhook/install');
    expect(repeated.status).toBe(200);
    expect(repeated.body.integration.id).toBe(install.body.integration.id);

    const run = await request(app).post('/api/v1/examples/simple-webhook/run').send({ integrationId: install.body.integration.id });
    expect(run.status).toBe(200);
    expect(run.body).toMatchObject({ status: 'SUCCESS', traceUrl: `/logs/${run.body.logId}` });
    const log = await db.collection('execution_logs').findOne({ orgId, _id: mongodb.toObjectId(run.body.logId) });
    expect(log).toBeTruthy();
    expect(log.status).toBe('SUCCESS');
    expect(JSON.stringify(log)).toContain(catalog.byId.get('simple-webhook').sampleEvent.payload.orderId);
  }, 30000);

  it('fails the replay example once, then replays that same delivery successfully', async () => {
    const install = await request(app).post('/api/v1/examples/replay-failed-delivery/install');
    expect(install.status).toBe(201);
    const first = await request(app)
      .post('/api/v1/examples/replay-failed-delivery/run')
      .send({ integrationId: install.body.integration.id });
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('FAILED');
    expect(first.body.logId).toEqual(expect.any(String));
    const failedLog = await db.collection('execution_logs').findOne({ _id: mongodb.toObjectId(first.body.logId) });
    expect(failedLog).toMatchObject({ orgId, status: 'FAILED' });
    expect(failedLog.integrationConfigId.toString()).toBe(install.body.integration.id);

    const replay = await request(app)
      .post('/api/v1/examples/replay-failed-delivery/run')
      .send({ integrationId: install.body.integration.id, replayLogId: first.body.logId });
    expect([...demo._attempts.values()].map((entry) => entry.count)).toEqual([2]);
    expect(replay.status).toBe(200);
    expect(replay.body.status).toBe('SUCCESS');
    expect(replay.body.traceUrl).toBe(`/logs/${replay.body.logId}`);
  }, 30000);

  it('runs the inbound example through the public receive, validate and forward handler', async () => {
    const install = await request(app).post('/api/v1/examples/inbound-webhook-forward/install');
    expect(install.status).toBe(201);
    const run = await request(app)
      .post('/api/v1/examples/inbound-webhook-forward/run')
      .send({ integrationId: install.body.integration.id });
    expect(run.status).toBe(200);
    expect(run.body).toMatchObject({ status: 'SUCCESS', traceUrl: `/logs/${run.body.logId}` });
    const log = await db.collection('execution_logs').findOne({
      _id: mongodb.toObjectId(run.body.logId),
      orgId,
    });
    expect(log).toBeTruthy();
    expect(log.direction).toBe('INBOUND');
    expect(log.steps.some((step) => step.name === 'request_validation' && step.status === 'success')).toBe(true);
  }, 30000);

  it('sends API key and Bearer headers while redacting both values from delivery logs', async () => {
    const install = await request(app).post('/api/v1/examples/authenticated-send/install');
    expect(install.status).toBe(201);
    const run = await request(app)
      .post('/api/v1/examples/authenticated-send/run')
      .send({ integrationId: install.body.integration.id });
    expect(run.body.status).toBe('SUCCESS');
    const log = await db.collection('execution_logs').findOne({
      _id: mongodb.toObjectId(run.body.logId),
      orgId,
    });
    const serialized = JSON.stringify(log);
    expect(serialized).not.toContain('demo-api-key');
    expect(serialized).not.toContain('demo-bearer-token');
    expect(serialized).toContain('X-API-Key');
    expect(serialized).toContain('Authorization');
  }, 30000);

  it('keeps delivery successful when the after-response example step fails', async () => {
    const install = await request(app).post('/api/v1/examples/after-response-step-failure/install');
    expect(install.status).toBe(201);
    const run = await request(app)
      .post('/api/v1/examples/after-response-step-failure/run')
      .send({ integrationId: install.body.integration.id });
    expect(run.status).toBe(200);
    expect(run.body.status).toBe('SUCCESS');
    const log = await db.collection('execution_logs').findOne({
      _id: mongodb.toObjectId(run.body.logId),
      orgId,
    });
    expect(log.status).toBe('SUCCESS');
    const stageRun = await db.collection('stage_runs').findOne({
      orgId,
      deliveryId: run.body.logId,
      'stage.id': 'fail-after-send',
    });
    expect(stageRun).toMatchObject({ outcome: 'error', stage: { id: 'fail-after-send' } });
  }, 30000);
});
