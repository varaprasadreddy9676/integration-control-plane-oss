'use strict';

// "Import events" only adds events to the event audit. Nothing is delivered, so each row is stored with a
// final status: a RECEIVED row would raise a false "never finished" alert 15 minutes later.
const express = require('express');
const request = require('supertest');

const mockData = {
  recordEventAudit: jest.fn(async () => 'id'),
  getBucketTimestamp: jest.fn(() => 0),
  hashPayload: jest.fn(() => 'hash'),
  extractSafePayload: jest.fn(() => ({})),
};
jest.mock('../../src/data', () => mockData);
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/db', () => ({ isConfigured: jest.fn(() => false) }));
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn() }));
jest.mock('../../src/data/event-sources', () => ({}));

const router = require('../../src/routes/events');

function app() {
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => {
    req.orgId = 145;
    req.user = { id: 'u', role: 'ORG_ADMIN', orgId: 145 };
    next();
  });
  server.use('/events', router);
  return server;
}
const events = [{ eventType: 'LAB_RESULT', orgId: 145, payload: { id: 1 } }];

describe('POST /events/import', () => {
  beforeEach(() => jest.clearAllMocks());

  it('stores imported events as a finished record that was not sent', async () => {
    const res = await request(app()).post('/events/import').send({ events }).expect(200);
    expect(res.body.results.successful[0].status).toBe('RECORDED');
    const [row] = mockData.recordEventAudit.mock.calls[0];
    expect(row).toMatchObject({ status: 'SKIPPED', skipCategory: 'IMPORTED_RECORD_ONLY' });
    expect(row.skipReason).toMatch(/not sent to any integration/);
    expect(row.timeline.map((step) => step.stage)).toEqual(['SKIPPED']);
  });

  it('writes nothing when only checking', async () => {
    const res = await request(app()).post('/events/import?dryRun=true').send({ events }).expect(200);
    expect(res.body.results.successful[0].status).toBe('VALIDATED');
    expect(mockData.recordEventAudit).not.toHaveBeenCalled();
  });

  it('reports an event that was already recorded as a duplicate, not as imported', async () => {
    mockData.recordEventAudit.mockImplementationOnce(async (_row, options) => {
      if (options?.throwOnDuplicate) throw Object.assign(new Error('E11000'), { code: 11000 });
      return 'existing';
    });
    const res = await request(app()).post('/events/import').send({ events }).expect(200);
    expect(res.body.summary).toMatchObject({ successful: 0, duplicates: 1, failed: 0 });
  });
});
