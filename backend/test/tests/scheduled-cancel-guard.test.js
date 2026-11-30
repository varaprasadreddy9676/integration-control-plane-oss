'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `scheduled_cancel_guard_${process.pid}`;
}

const mongodb = require('../../src/mongodb');
const scheduledData = require('../../src/data/scheduled-integrations');
const express = require('express');
const request = require('supertest');
const scheduledRouter = require('../../src/routes/scheduled-integrations');

jest.setTimeout(30000);

describeMongo('scheduled cancellation claim guard (MongoDB)', () => {
  let db;
  const orgId = 77124;

  beforeAll(async () => { db = await mongodb.connect(); await mongodb.ensureIndexes(); });
  afterAll(async () => { await db?.dropDatabase(); await mongodb.close(); });

  it('never marks a claimed row cancelled when the target received it during a cancel race', async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const row = await scheduledData.createScheduledIntegration({
        integrationConfigId: `cancel-race-${attempt}`, integrationName: 'Cancel race', orgId,
        originalEventId: `cancel-race-${attempt}`, eventType: 'TEST', scheduledFor: new Date(Date.now() - 10),
        payload: {}, targetUrl: 'https://example.test', httpMethod: 'POST',
      });
      const [cancelled, claimedRows] = await Promise.all([
        scheduledData.deleteScheduledIntegration(orgId, row.id),
        scheduledData.getPendingScheduledIntegrations(1),
      ]);
      const claimed = claimedRows;
      const targetReceived = claimed.some((candidate) => candidate.id === row.id);
      const persisted = await db.collection('scheduled_integrations').findOne({ _id: mongodb.toObjectId(row.id) });
      if (targetReceived) expect(persisted.status).toBe('PROCESSING');
      else expect(cancelled).toBe(true);
      expect(!(targetReceived && persisted.status === 'CANCELLED')).toBe(true);
      await db.collection('scheduled_integrations').deleteOne({ _id: mongodb.toObjectId(row.id) });
    }
  });

  it('leaves delivered SENT rows unchanged and reports a PROCESSING row as already processing', async () => {
    const processing = await scheduledData.createScheduledIntegration({
      integrationConfigId: 'cancel-processing', integrationName: 'Cancel processing', orgId,
      originalEventId: 'cancel-processing', eventType: 'TEST', scheduledFor: new Date(Date.now() + 60000),
      payload: {}, targetUrl: 'https://example.test', httpMethod: 'POST',
    });
    await db.collection('scheduled_integrations').updateOne({ _id: mongodb.toObjectId(processing.id) }, { $set: { status: 'PROCESSING' } });
    expect(await scheduledData.deleteScheduledIntegration(orgId, processing.id)).toMatchObject({ code: 'ALREADY_PROCESSING' });
    const sent = await scheduledData.createScheduledIntegration({
      integrationConfigId: 'cancel-sent', integrationName: 'Cancel sent', orgId,
      originalEventId: 'cancel-sent', eventType: 'TEST', scheduledFor: new Date(Date.now() + 60000),
      payload: {}, targetUrl: 'https://example.test', httpMethod: 'POST',
    });
    await db.collection('scheduled_integrations').updateOne({ _id: mongodb.toObjectId(sent.id) }, { $set: { status: 'SENT' } });
    expect(await scheduledData.deleteScheduledIntegration(orgId, sent.id)).toBe(false);
    expect((await db.collection('scheduled_integrations').findOne({ _id: mongodb.toObjectId(sent.id) })).status).toBe('SENT');

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.orgId = orgId; req.user = { id: 'test', role: 'ORG_ADMIN', orgId }; next(); });
    app.use('/api/v1/scheduled-integrations', scheduledRouter);
    const response = await request(app).delete(`/api/v1/scheduled-integrations/${processing.id}`).send({});
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'ALREADY_PROCESSING' });
  });

  it('records lifecycle processing skips while only cancelling still-pending matches', async () => {
    const lifecycleRule = { eventTypes: ['APPOINTMENT_CANCELLED'], action: 'CANCEL_PENDING', matchKeys: ['appointmentId'] };
    const row = await scheduledData.createScheduledIntegration({
      integrationConfigId: 'lifecycle-cancel-guard', integrationName: 'Lifecycle guard', orgId,
      originalEventId: 'lifecycle-cancel-guard', eventType: 'APPOINTMENT_CREATED', scheduledFor: new Date(Date.now() + 60000),
      payload: {}, originalPayload: {}, subject: { subjectType: 'appointment', data: { appointmentId: 7 } },
      lifecycleRules: [lifecycleRule], targetUrl: 'https://example.test', httpMethod: 'POST',
    });
    await db.collection('scheduled_integrations').updateOne({ _id: mongodb.toObjectId(row.id) }, { $set: { status: 'PROCESSING' } });
    const lifecycleResult = {};
    const cancelled = await scheduledData.cancelScheduledIntegrationsByMatch(orgId, {
      eventType: 'APPOINTMENT_CANCELLED', integrationConfigId: 'lifecycle-cancel-guard',
      subject: { subjectType: 'appointment', data: { appointmentId: 7 } }, lifecycleRule, lifecycleResult,
    });
    expect(cancelled).toBe(0);
    expect(lifecycleResult).toMatchObject({ cancelledCount: 0, processingSkippedCount: 1, processingSkippedIds: [row.id] });
    expect((await db.collection('scheduled_integrations').findOne({ _id: mongodb.toObjectId(row.id) })).status).toBe('PROCESSING');
  });

  it('applies an org scoped reschedule tombstone to a reminder created after the reschedule event', async () => {
    const integrationConfigId = 'lifecycle-reschedule-before-create';
    const lifecycleRule = { eventTypes: ['APPOINTMENT_RESCHEDULED'], action: 'RESCHEDULE_PENDING', matchKeys: ['appointmentId'], rescheduleTimePath: 'appointmentTime' };
    const subject = { subjectType: 'appointment', data: { appointmentId: 'appt-rescheduled-1' } };
    await scheduledData.cancelScheduledIntegrationsByMatch(orgId, {
      eventType: 'APPOINTMENT_RESCHEDULED', integrationConfigId, subject, lifecycleRule,
      subjectExtraction: { mode: 'PATHS', paths: { appointmentId: 'appointmentId' } },
      eventPayload: { appointmentId: 'appt-rescheduled-1', appointmentTime: '2026-12-02T10:00:00.000Z' },
    });
    const row = await scheduledData.createScheduledIntegration({
      integrationConfigId, integrationName: 'Out of order reschedule', orgId,
      originalEventId: 'stale-original-event', eventType: 'APPOINTMENT_CREATED',
      scheduledFor: '2026-12-01T10:00:00.000Z', payload: {}, originalPayload: {}, subject,
      subjectExtraction: { mode: 'PATHS', paths: { appointmentId: 'appointmentId' } },
      lifecycleRules: [lifecycleRule], targetUrl: 'https://example.test', httpMethod: 'POST',
    });
    expect(new Date(row.scheduledFor).toISOString()).toBe('2026-12-02T10:00:00.000Z');
    expect(row.status).toBe('PENDING');
    await db.collection('scheduled_cancel_tombstones').deleteMany({ orgId, integrationConfigId });
    await db.collection('scheduled_integrations').deleteMany({ orgId, integrationConfigId });
  });
});
