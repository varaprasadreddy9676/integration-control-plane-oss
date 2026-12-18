'use strict';

const express = require('express');
const request = require('supertest');
const fs = require('fs');
const mockStore = { getPermittedOrgUnitRids: jest.fn(() => [33]) };

jest.mock('../../src/db', () => ({
  isConfigured: jest.fn(),
  query: jest.fn(),
}));

jest.mock('../../src/logger', () => ({
  log: jest.fn(),
  logError: jest.fn(),
}));

jest.mock('../../src/data', () => ({}));

jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(),
}));

jest.mock('../../src/data/event-sources', () => ({
  enqueuePushEvent: jest.fn(),
}));

jest.mock('../../src/data/store', () => mockStore);

const db = require('../../src/db');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 'user-1', role: 'ORG_ADMIN', orgId: 33 };
    req.orgId = 33;
    next();
  });
  const eventsRouter = require('../../src/routes/events');
  const errorHandler = require('../../src/middleware/error-handler');
  app.use('/api/v1/events', eventsRouter);
  app.use(errorHandler);
  return app;
}

describe('POST /api/v1/events/test-notification-queue', () => {
  let app;
  let readFileSpy;
  const getInsertCalls = () => db.query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO notification_queue'));

  beforeEach(() => {
    jest.clearAllMocks();
    mockStore.getPermittedOrgUnitRids.mockReturnValue([33]);
    app = buildApp();
    db.isConfigured.mockReturnValue(true);
    db.query.mockResolvedValue([{}]);

    readFileSpy = jest.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
      const normalizedPath = String(filePath).replace(/\\/g, '/');

      if (normalizedPath.includes('/setup/event-types.json')) {
        return JSON.stringify([
          { eventType: 'PATIENT_REGISTERED', samplePayload: { type: 'PATIENT_REGISTERED' } },
          { eventType: 'OP_VISIT_CREATED', samplePayload: { type: 'OP_VISIT_CREATED' } },
        ]);
      }

      throw new Error(`Unexpected file read: ${normalizedPath}`);
    });
  });

  afterEach(() => {
    if (readFileSpy) {
      readFileSpy.mockRestore();
    }
  });

  it('inserts events from setup/event-types.json as the canonical source', async () => {
    const res = await request(app).post('/api/v1/events/test-notification-queue').send({ orgId: 33, orgUnitRid: 33 });

    expect(res.status).toBe(200);
    expect(res.body.inserted).toBe(2);
    expect(res.body.eventTypes).toEqual(['PATIENT_REGISTERED', 'OP_VISIT_CREATED']);
    // These are real rows in the queue: a live test that writes to the audit trail (issue #22).
    expect(res.body.declaration).toEqual({ kind: 'live', target: null, stepsRun: ['insert events'], stubbed: [], omitted: [], networkEffects: 'audit_trail' });
    expect(getInsertCalls()).toHaveLength(2);
    expect(getInsertCalls()[0][0]).toContain('INSERT INTO notification_queue');
    expect(readFileSpy).toHaveBeenCalledTimes(1);
    expect(String(readFileSpy.mock.calls[0][0]).replace(/\\/g, '/')).toContain('/setup/event-types.json');
  });

  it('rejects an org unit outside the caller organization', async () => {
    mockStore.getPermittedOrgUnitRids.mockReturnValue([33]);
    const res = await request(app).post('/api/v1/events/test-notification-queue').send({ orgId: 33, orgUnitRid: 99 });
    expect(res.status).toBe(403);
    expect(getInsertCalls()).toHaveLength(0);
  });

  it('disables test notification queue in production', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const res = await request(app).post('/api/v1/events/test-notification-queue').send({ orgId: 33, orgUnitRid: 33 });
      expect(res.status).toBe(404);
      expect(getInsertCalls()).toHaveLength(0);
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  });

  it('uses event-types.json as the single source and respects limit', async () => {
    readFileSpy.mockImplementation((filePath) => {
      const normalizedPath = String(filePath).replace(/\\/g, '/');

      if (normalizedPath.includes('/setup/event-types.json')) {
        return JSON.stringify([{ eventType: 'PATIENT_REGISTERED', samplePayload: { type: 'PATIENT_REGISTERED' } }]);
      }

      throw new Error(`Unexpected file read: ${normalizedPath}`);
    });

    const res = await request(app).post('/api/v1/events/test-notification-queue').send({ orgId: 33, orgUnitRid: 33, limit: 1 });

    expect(res.status).toBe(200);
    expect(res.body.inserted).toBe(1);
    expect(res.body.eventTypes).toEqual(['PATIENT_REGISTERED']);
    expect(getInsertCalls()).toHaveLength(1);
  });

  it('inserts schema events by requested eventTypes filter', async () => {
    readFileSpy.mockImplementation((filePath) => {
      const normalizedPath = String(filePath).replace(/\\/g, '/');

      if (normalizedPath.includes('/setup/event-types.json')) {
        return JSON.stringify([
          { eventType: 'PATIENT_REGISTERED', samplePayload: { type: 'PATIENT_REGISTERED' } },
          { eventType: 'OP_VISIT_CREATED', samplePayload: { type: 'OP_VISIT_CREATED' } },
          { eventType: 'LAB_REPORT_READY', samplePayload: { type: 'LAB_REPORT_READY' } },
        ]);
      }

      throw new Error(`Unexpected file read: ${normalizedPath}`);
    });

    const res = await request(app)
      .post('/api/v1/events/test-notification-queue')
      .send({ orgId: 33, orgUnitRid: 33, eventTypes: ['LAB_REPORT_READY'] });

    expect(res.status).toBe(200);
    expect(res.body.inserted).toBe(1);
    expect(res.body.eventTypes).toEqual(['LAB_REPORT_READY']);
    expect(getInsertCalls()).toHaveLength(1);
  });

  it('stamps unique payload.id for each inserted test event', async () => {
    const res = await request(app).post('/api/v1/events/test-notification-queue').send({ orgId: 33, orgUnitRid: 33 });

    expect(res.status).toBe(200);
    expect(getInsertCalls()).toHaveLength(2);

    const insertCalls = getInsertCalls();
    const firstPayload = JSON.parse(insertCalls[0][1].message);
    const secondPayload = JSON.parse(insertCalls[1][1].message);

    expect(typeof firstPayload.id).toBe('string');
    expect(typeof secondPayload.id).toBe('string');
    expect(firstPayload.id).toBeTruthy();
    expect(secondPayload.id).toBeTruthy();
    expect(firstPayload.id).not.toEqual(secondPayload.id);
  });

  it('returns validation error instead of silently inserting zero rows when requested eventTypes do not match', async () => {
    const res = await request(app)
      .post('/api/v1/events/test-notification-queue')
      .send({ orgId: 33, orgUnitRid: 33, eventTypes: ['UNKNOWN_EVENT'] });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.error).toContain('requested eventTypes');
    expect(db.query).not.toHaveBeenCalled();
  });
});
