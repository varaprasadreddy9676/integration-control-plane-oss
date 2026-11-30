'use strict';

jest.mock('../../src/data', () => ({}));
jest.mock('../../src/mongodb', () => ({ getDb: jest.fn(), getDbSafe: jest.fn(), isConnected: jest.fn(() => false), toObjectId: jest.fn() }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn(), closeLogStreams: jest.fn() }));
jest.mock('../../src/processor/retry-handler', () => ({ replayEvent: jest.fn() }));
jest.mock('../../src/services/mcp-audit', () => ({ logMcpAudit: jest.fn() }));
jest.mock('../../src/services/ops-recovery-jobs', () => ({
  create: jest.fn(), get: jest.fn(), cancel: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const mongodb = require('../../src/mongodb');
const retry = require('../../src/processor/retry-handler');
const audit = require('../../src/services/mcp-audit');
const recoveryJobs = require('../../src/services/ops-recovery-jobs');
const router = require('../../src/routes/ops');
const { userHasPermission } = require('../../src/rbac/permissions');

function memoryDb(rows) {
  const claims = new Map();
  return {
    claims,
    collection(name) {
      if (name === 'execution_logs') {
        return { find: () => ({ sort() { return this; }, limit() { return this; }, toArray: async () => rows }) };
      }
      return {
        async updateOne(filter, update, options) {
          let record = claims.get(filter._id);
          const now = new Date();
          const canClaim = !record || record.state === 'FAILED' || (record.state === 'STARTED' && record.leaseUntil <= now);
          if (!canClaim) {
            if (options?.upsert) throw Object.assign(new Error('duplicate key'), { code: 11000 });
            return { modifiedCount: 0, upsertedCount: 0 };
          }
          record = { ...(record || {}), ...update.$set, ...update.$setOnInsert, _id: filter._id };
          claims.set(filter._id, record);
          return { modifiedCount: 1, upsertedCount: 0 };
        },
      };
    },
  };
}

function appFor(db, role = 'SUPER_ADMIN') {
  mongodb.getDbSafe.mockResolvedValue(db);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.orgId = 1; req.user = { id: 'operator', role }; next(); });
  app.use('/ops', router);
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ error: error.message }));
  return app;
}

describe('bulk recovery authorization and behavior', () => {
  const window = { from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' };
  const rows = [{ _id: 'delivery-1' }, { _id: 'delivery-2' }];

  beforeEach(() => { retry.replayEvent.mockReset().mockResolvedValue({ success: true }); audit.logMcpAudit.mockReset().mockResolvedValue(undefined); recoveryJobs.create.mockReset(); recoveryJobs.get.mockReset(); recoveryJobs.cancel.mockReset(); });

  it('registers recovery creation, read, and cancellation with scoped permissions', () => {
    const route = router.stack.find((layer) => layer.route && layer.route.path === '/recover');
    expect(route.route.methods.post).toBe(true);
    expect(router.authorizationMatrix.pathPermissions).toContainEqual({ method: 'POST', path: '/recover', permission: 'ops:replay' });
    expect(router.authorizationMatrix.pathPermissions).toContainEqual({ method: 'GET', path: '/recover/:jobId', permission: 'ops:read' });
    expect(router.authorizationMatrix.pathPermissions).toContainEqual({ method: 'POST', path: '/recover/:jobId/cancel', permission: 'ops:replay' });
    expect(userHasPermission({ role: 'ORG_ADMIN' }, 'ops:replay')).toBe(true);
    expect(userHasPermission({ role: 'VIEWER' }, 'ops:replay')).toBe(false);
  });

  it('returns org-scoped candidate counts for dry run without replaying', async () => {
    const db = memoryDb(rows);
    const response = await request(appFor(db)).post('/ops/recover').send({ orgId: 1, ...window, status: 'FAILED', dryRun: true }).expect(200);
    expect(response.body.data).toMatchObject({ dryRun: true, candidates: 2, enqueued: 0, skipped: 0, failed: 0 });
    expect(retry.replayEvent).not.toHaveBeenCalled();
    expect(audit.logMcpAudit).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ toolName: 'bulk_recover_deliveries', orgId: 1 }));
  });

  it('returns 202 and persists a background job for recovery', async () => {
    const db = memoryDb(rows);
    const app = appFor(db);
    const body = { orgId: 1, ...window, status: 'FAILED', dryRun: false, ratePerSecond: 100 };
    recoveryJobs.create.mockResolvedValue({ _id: 'job-1', orgId: 1, status: 'QUEUED', total: 2, done: 0, failed: 0 });
    const response = await request(app).post('/ops/recover').send(body).expect(202);
    expect(response.body.data).toMatchObject({ jobId: 'job-1', status: 'QUEUED', total: 2 });
    expect(recoveryJobs.create).toHaveBeenCalledWith(expect.objectContaining({ orgId: 1, candidateIds: ['delivery-1', 'delivery-2'], ratePerSecond: 100 }));
    expect(retry.replayEvent).not.toHaveBeenCalled();
  });

  it('reads and cancels a recovery job in the authenticated tenant only', async () => {
    const app = appFor(memoryDb(rows));
    recoveryJobs.get.mockResolvedValueOnce({ _id: 'job-1', orgId: 1, status: 'RUNNING', total: 10, done: 3, failed: 1 });
    await request(app).get('/ops/recover/job-1').expect(200).expect(({ body }) => {
      expect(body.data).toMatchObject({ status: 'RUNNING', total: 10, done: 3, failed: 1 });
    });
    expect(recoveryJobs.get).toHaveBeenCalledWith('job-1', 1);

    recoveryJobs.cancel.mockResolvedValue(true);
    recoveryJobs.get.mockResolvedValueOnce({ _id: 'job-1', orgId: 1, status: 'CANCELLED', total: 10, done: 3, failed: 1 });
    await request(app).post('/ops/recover/job-1/cancel').expect(200);
    expect(recoveryJobs.cancel).toHaveBeenCalledWith('job-1', 1);
  });
});
