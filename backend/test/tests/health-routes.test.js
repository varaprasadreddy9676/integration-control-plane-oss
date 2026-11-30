'use strict';

const express = require('express');
const request = require('supertest');
const { createHealthRouter } = require('../../src/routes/health');
const { dependencyHealth } = require('../../src/services/dependency-health');

function appFor(dependencies, delivery = async () => ({ status: 'critical', failedCount24h: 100, total24h: 100 })) {
  const app = express();
  app.use((req, _res, next) => { req.orgId = 7; next(); });
  app.use(createHealthRouter({ getDependencies: dependencies, getDelivery: delivery }));
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ error: error.message }));
  return app;
}

describe('health route dependency and delivery boundaries', () => {
  it('keeps /health 200 when every customer delivery is failing', async () => {
    const getDelivery = jest.fn(async () => ({ status: 'critical', failedCount24h: 100, total24h: 100 }));
    const app = appFor(async () => dependencyHealth({ mongoConnected: true, workers: { deliveryWorker: { alive: true }, schedulerWorker: { alive: true } } }), getDelivery);
    const health = await request(app).get('/health').expect(200);
    expect(health.body.status).toBe('healthy');
    expect(getDelivery).not.toHaveBeenCalled();

    const delivery = await request(app).get('/health/delivery').expect(200);
    expect(delivery.body).toMatchObject({ informational: true, scope: 'delivery', orgId: 7, status: 'critical', failedCount24h: 100, total24h: 100 });
  });

  it('returns 503 when MongoDB is unavailable', async () => {
    const app = appFor(async () => dependencyHealth({ mongoConnected: false, workers: { deliveryWorker: { alive: true } } }));
    const response = await request(app).get('/health').expect(503);
    expect(response.body).toMatchObject({ status: 'critical', checks: { mongodb: { status: 'critical' } } });
  });

  it('treats enabled ClickHouse, the stage runner, worker liveness, and queue lag as dependencies', async () => {
    const status = dependencyHealth({
      mongoConnected: true, clickhouseEnabled: true, clickhouseAvailable: false,
      stageRunnerEnabled: true, stageRunnerReady: false,
      workers: { deliveryWorker: { alive: true }, schedulerWorker: { alive: false } }, queueLagSeconds: 301,
    });
    expect(status.statusCode).toBe(503);
    expect(status.checks).toMatchObject({
      clickhouse: { status: 'critical' }, stageRunner: { status: 'critical' },
      workers: { schedulerWorker: { status: 'critical' } }, queueLag: { status: 'critical' },
    });
  });

  it('returns critical health for an enabled worker with a stale heartbeat', () => {
    const status = dependencyHealth({ mongoConnected: true, workers: { schedulerWorker: { alive: false, status: 'stale' } } });
    expect(status.statusCode).toBe(503);
    expect(status.checks.workers.schedulerWorker).toMatchObject({ status: 'critical', alive: false });
  });

  it('keeps a worker in its startup grace period at HTTP 200 with starting status', async () => {
    const app = appFor(async () => dependencyHealth({
      mongoConnected: true,
      workers: { deliveryWorker: { enabled: true, alive: true, status: 'starting' } },
    }));
    const response = await request(app).get('/health').expect(200);
    expect(response.body.status).toBe('healthy');
    expect(response.body.checks.workers.deliveryWorker.status).toBe('starting');
  });
});
