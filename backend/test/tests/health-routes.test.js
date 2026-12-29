'use strict';

const express = require('express');
const request = require('supertest');
const { createHealthRouter } = require('../../src/routes/health');
const { dependencyHealth, withTimeoutFallback } = require('../../src/services/dependency-health');

function appFor(dependencies, delivery = async () => ({ status: 'critical', failedCount24h: 100, total24h: 100 }), healthTimeoutMs = 5000) {
  const app = express();
  app.use((req, _res, next) => { req.orgId = 7; next(); });
  app.use(createHealthRouter({
    apiPrefix: '/api/v1',
    healthTimeoutMs,
    authMiddleware: (req, res, next) => {
      const role = req.header('x-test-role');
      if (!role) return res.status(401).json({ error: 'Authentication required' });
      req.user = { role };
      next();
    },
    deliveryPermission: (req, res, next) => req.user?.role === 'ADMIN' ? next() : res.status(403).json({ error: 'Forbidden' }),
    getDependencies: dependencies,
    getDelivery: delivery,
  }));
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ error: error.message }));
  return app;
}

describe('health route dependency and delivery boundaries', () => {
  it('returns the fallback when a dependency probe does not respond in time', async () => {
    await expect(withTimeoutFallback(new Promise(() => {}), 5, false)).resolves.toBe(false);
  });

  it('returns a readable critical dependency state when the scoped health probe times out', async () => {
    const app = appFor(() => new Promise(() => {}), undefined, 5);
    const response = await request(app).get('/api/v1/health/details').set('x-test-role', 'ADMIN');
    expect(response.status).toBe(503);
    expect(response.body.checks.mongodb).toMatchObject({ status: 'critical', reason: 'Health check timed out' });
  });

  it('keeps /health 200 when every customer delivery is failing', async () => {
    const getDelivery = jest.fn(async () => ({ status: 'critical', failedCount24h: 100, total24h: 100 }));
    const app = appFor(async () => dependencyHealth({ mongoConnected: true, workers: { deliveryWorker: { alive: true }, schedulerWorker: { alive: true } } }), getDelivery);
    const health = await request(app).get('/health').expect(200);
    expect(health.body.status).toBe('healthy');
    expect(getDelivery).not.toHaveBeenCalled();

    const delivery = await request(app).get('/health/delivery').set('x-test-role', 'ADMIN').expect(200);
    expect(delivery.body).toMatchObject({ informational: true, scope: 'delivery', orgId: 7, status: 'critical', failedCount24h: 100, total24h: 100 });
  });

  it('returns 503 when MongoDB is unavailable', async () => {
    const app = appFor(async () => dependencyHealth({ mongoConnected: false, workers: { deliveryWorker: { alive: true } } }));
    const response = await request(app).get('/health').expect(503);
    expect(response.body).toMatchObject({ status: 'critical', checks: { mongodb: { status: 'critical' } } });
  });

  it('keeps the public health payload backward compatible and exposes only a coarse authenticated summary', async () => {
    const dependencies = async () => ({ status: 'critical', statusCode: 503, timestamp: '2026-12-01T00:00:00.000Z', checks: { mongodb: { status: 'critical' } }, metrics: { secretLike: 'must not leak' } });
    const app = appFor(dependencies);
    const publicResponse = await request(app).get('/health').expect(503);
    expect(publicResponse.body).toMatchObject({ checks: { mongodb: { status: 'critical' } }, metrics: { secretLike: 'must not leak' } });
    const unauthenticated = await request(app).get('/api/v1/health').expect(401);
    expect(unauthenticated.body).toEqual({ error: 'Authentication required' });
    const summary = await request(app).get('/api/v1/health').set('x-test-role', 'ORG_USER').expect(503);
    expect(summary.body).toEqual({ status: 'critical', timestamp: '2026-12-01T00:00:00.000Z', sending: { paused: false } });
  });

  it('requires system health permission for detailed dependency checks', async () => {
    const dependencies = async () => dependencyHealth({ mongoConnected: true });
    const app = appFor(dependencies);
    await request(app).get('/api/v1/health/details').set('x-test-role', 'ORG_USER').expect(403);
    const details = await request(app).get('/api/v1/health/details').set('x-test-role', 'ADMIN').expect(200);
    expect(details.body).toMatchObject({ status: 'healthy', checks: { mongodb: { status: 'healthy' } }, sending: { paused: false } });
  });

  it('reports backend initialization as starting during its grace period', async () => {
    const app = appFor(async () => ({
      status: 'warning',
      statusCode: 503,
      timestamp: '2026-12-01T00:00:00.000Z',
      metrics: { system: { uptime: { seconds: 25 } } },
      checks: { stageRunner: { status: 'critical' } },
    }));
    const summary = await request(app).get('/api/v1/health').set('x-test-role', 'ORG_USER').expect(503);
    expect(summary.body).toEqual({ status: 'starting', timestamp: '2026-12-01T00:00:00.000Z', sending: { paused: false } });
  });

  it('keeps Mongo-backed health available when ClickHouse is down and reports the outage as a warning', () => {
    const status = dependencyHealth({
      mongoConnected: true, clickhouseEnabled: true, clickhouseAvailable: false,
      stageRunnerEnabled: true, stageRunnerReady: true,
      workers: { deliveryWorker: { alive: true }, schedulerWorker: { alive: true } },
    });
    expect(status.statusCode).toBe(200);
    expect(status.status).toBe('warning');
    expect(status.checks.clickhouse).toMatchObject({ status: 'warning', reason: 'ClickHouse is unavailable; log reads are using MongoDB.' });
  });

  it('marks a lagging log copy as a warning with its measured checkpoint lag', () => {
    const status = dependencyHealth({ mongoConnected: true, logCopyLagSeconds: 121 });
    expect(status.status).toBe('warning');
    expect(status.statusCode).toBe(200);
    expect(status.checks.logCopyLag).toMatchObject({ status: 'warning', seconds: 121, warningThresholdSeconds: 60 });
  });

  it('warns above 80 percent disk usage and reports critical above 90 percent', () => {
    expect(dependencyHealth({ mongoConnected: true, diskUsagePercent: 80.1 }).checks.diskUsage)
      .toMatchObject({ status: 'warning', percent: 80.1 });
    expect(dependencyHealth({ mongoConnected: true, diskUsagePercent: 90.1 }))
      .toMatchObject({ status: 'critical', statusCode: 503, checks: { diskUsage: { status: 'critical', percent: 90.1 } } });
  });

  it('treats the stage runner, worker liveness, and queue lag as dependencies', async () => {
    const status = dependencyHealth({
      mongoConnected: true,
      stageRunnerEnabled: true, stageRunnerReady: false,
      workers: { deliveryWorker: { alive: true }, schedulerWorker: { alive: false } }, queueLagSeconds: 301,
    });
    expect(status.statusCode).toBe(503);
    expect(status.checks).toMatchObject({
      clickhouse: { status: 'disabled' }, stageRunner: { status: 'critical' },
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
