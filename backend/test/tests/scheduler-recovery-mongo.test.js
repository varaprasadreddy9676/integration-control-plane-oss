'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `scheduler_recovery_${process.pid}`;
}

const http = require('http');
const mongodb = require('../../src/mongodb');
const config = require('../../src/config');
const integrations = require('../../src/data/integrations');
const scheduledData = require('../../src/data/scheduled-integrations');
const { startSchedulerWorker, deliverScheduledIntegration } = require('../../src/processor/scheduler-worker');

jest.setTimeout(30000);

describeMongo('scheduled delivery recovery (MongoDB)', () => {
  let db;
  let integrationId;
  let stopWorker;
  let server;
  let targetHits = 0;
  const orgId = 55881;

  beforeAll(async () => {
    db = await mongodb.connect();
    await mongodb.ensureIndexes();
    await db.collection('organizations').updateOne({ orgId }, { $set: { internalNetworkAllowlist: ['127.0.0.1'] } }, { upsert: true });
    server = http.createServer((_req, res) => {
      targetHits++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const created = await integrations.addIntegration(orgId, {
      name: 'Recovery target', type: 'TEST', direction: 'OUTBOUND', isActive: true,
      targetUrl: `http://127.0.0.1:${server.address().port}/send`, httpMethod: 'POST',
      outgoingAuthType: 'NONE',
    });
    integrationId = created.id;
  });

  afterAll(async () => {
    await stopWorker?.();
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.dropDatabase();
    await mongodb.close();
  });

  beforeEach(async () => {
    await Promise.all(['scheduled_integrations', 'execution_logs', 'scheduled_cancel_tombstones', 'audit_logs'].map((name) => db.collection(name).deleteMany({})));
    targetHits = 0;
  });

  it('marks a stale accepted row SENT from its success log without sending again', async () => {
    const created = await scheduledData.createScheduledIntegration({
      integrationConfigId: integrationId, integrationName: 'Recovery target', orgId,
      eventType: 'TEST', originalEventId: 'accepted-once', scheduledFor: new Date(Date.now() - 60000),
      payload: { marker: 'accepted-once' }, targetUrl: `http://127.0.0.1:${server.address().port}/send`, httpMethod: 'POST',
    });
    const id = created.id;
    await db.collection('scheduled_integrations').updateOne({ _id: mongodb.toObjectId(id) }, {
      $set: { status: 'PROCESSING', processingStartedAt: new Date(Date.now() - 11 * 60 * 1000) },
    });
    await db.collection('execution_logs').insertOne({
      orgId, messageId: id, direction: 'SCHEDULED', triggerType: 'SCHEDULE', status: 'SUCCESS',
      createdAt: new Date(),
    });

    const previous = config.scheduler;
    config.scheduler = { ...previous, enabled: true, intervalMs: 1000, batchSize: 10, concurrency: 1 };
    stopWorker = startSchedulerWorker();
    const deadline = Date.now() + 5000;
    let row;
    while (Date.now() < deadline) {
      row = await db.collection('scheduled_integrations').findOne({ _id: mongodb.toObjectId(id) });
      if (row?.status === 'SENT') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await stopWorker();
    stopWorker = null;
    config.scheduler = previous;

    expect(row.status).toBe('SENT');
    expect(targetHits).toBe(0);
  });

  it('recovers a successful single-action send from its own log without sending twice', async () => {
    const created = await scheduledData.createScheduledIntegration({
      integrationConfigId: integrationId, integrationName: 'Recovery target', orgId,
      eventType: 'TEST', originalEventId: 'crash-after-send', scheduledFor: new Date(Date.now() - 60000),
      payload: { marker: 'crash-after-send' }, targetUrl: `http://127.0.0.1:${server.address().port}/send`, httpMethod: 'POST',
    });
    const delivery = await deliverScheduledIntegration(created, await integrations.getOrgIntegration(orgId, integrationId));
    expect(delivery.status).toBe('SUCCESS');
    expect(targetHits).toBe(1);
    await db.collection('scheduled_integrations').updateOne({ _id: mongodb.toObjectId(created.id) }, {
      $set: { status: 'PROCESSING', processingStartedAt: new Date(Date.now() - 11 * 60 * 1000) },
    });

    const previous = config.scheduler;
    config.scheduler = { ...previous, enabled: true, intervalMs: 1000, batchSize: 10, concurrency: 1 };
    stopWorker = startSchedulerWorker();
    const deadline = Date.now() + 5000;
    let row;
    while (Date.now() < deadline) {
      row = await db.collection('scheduled_integrations').findOne({ _id: mongodb.toObjectId(created.id) });
      if (row?.status === 'SENT') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await stopWorker();
    stopWorker = null;
    config.scheduler = previous;
    expect(row.status).toBe('SENT');
    expect(targetHits).toBe(1);
  });

  it('updates a pending duplicate cancelled by a tombstone without conflicting Mongo paths', async () => {
    const subject = { subjectType: 'appointment', data: { appointmentId: 'dedupe-tombstone' } };
    const lifecycleRules = [{ eventTypes: ['CANCEL'], action: 'CANCEL_PENDING', matchKeys: ['appointmentId'] }];
    const input = {
      integrationConfigId: integrationId, integrationName: 'Recovery target', orgId,
      eventType: 'CONFIRM', originalEventId: 'dedupe-tombstone-event', scheduledFor: new Date(Date.now() + 60000),
      payload: { appointmentId: 'dedupe-tombstone' }, subject, lifecycleRules,
      targetUrl: 'http://example.test/send', httpMethod: 'POST',
    };
    await scheduledData.createScheduledIntegration(input);
    await db.collection('scheduled_cancel_tombstones').insertOne({
      orgId, integrationConfigId: mongodb.toObjectId(integrationId), subject,
      eventType: 'CANCEL', action: 'CANCEL_PENDING', cancelledAt: new Date(), createdAt: new Date(), expiresAt: new Date(Date.now() + 60000),
    });
    await expect(scheduledData.createScheduledIntegration({ ...input, payload: { appointmentId: 'dedupe-tombstone', changed: true } }))
      .resolves.toMatchObject({ status: 'CANCELLED' });
  });

  it('prefers the newest cancellation lifecycle event even when an older tombstone was inserted later', async () => {
    const subject = { subjectType: 'appointment', data: { appointmentId: 'latest-tombstone' } };
    const integrationObjectId = mongodb.toObjectId(integrationId);
    const lifecycleRules = [
      { eventTypes: ['CANCEL'], action: 'CANCEL_PENDING', matchKeys: ['appointmentId'] },
      { eventTypes: ['RESCHEDULE'], action: 'RESCHEDULE_PENDING', matchKeys: ['appointmentId'] },
    ];
    const now = Date.now();
    await db.collection('scheduled_cancel_tombstones').insertMany([
      { orgId, integrationConfigId: integrationObjectId, subject, eventType: 'RESCHEDULE', action: 'RESCHEDULE_PENDING', rescheduledFor: new Date(now + 2 * 3600000), cancelledAt: new Date(now + 1000), createdAt: new Date(now), expiresAt: new Date(now + 60000) },
      { orgId, integrationConfigId: integrationObjectId, subject, eventType: 'CANCEL', action: 'CANCEL_PENDING', cancelledAt: new Date(now), createdAt: new Date(now + 2000), expiresAt: new Date(now + 60000) },
    ]);
    const result = await scheduledData.createScheduledIntegration({
      integrationConfigId: integrationId, integrationName: 'Recovery target', orgId,
      eventType: 'CONFIRM', originalEventId: 'latest-tombstone-event', scheduledFor: new Date(now + 60000),
      payload: { appointmentId: 'latest-tombstone' }, subject, lifecycleRules,
      targetUrl: 'http://example.test/send', httpMethod: 'POST',
    });
    expect(result.status).toBe('PENDING');
    expect(new Date(result.scheduledFor).getTime()).toBe(now + 2 * 3600000);
  });

  it('uses a processing lease token to reject stale heartbeat and status writes', async () => {
    const created = await scheduledData.createScheduledIntegration({
      integrationConfigId: integrationId, integrationName: 'Recovery target', orgId,
      eventType: 'TEST', originalEventId: 'lease-fence', scheduledFor: new Date(Date.now() - 60000),
      payload: {}, targetUrl: 'http://example.test/send', httpMethod: 'POST',
    });
    const [workerA] = await scheduledData.getPendingScheduledIntegrations(1);
    await db.collection('scheduled_integrations').updateOne({ _id: mongodb.toObjectId(created.id) }, { $set: { status: 'PENDING' } });
    const [workerB] = await scheduledData.getPendingScheduledIntegrations(1);
    expect(workerA.processingLeaseToken).not.toBe(workerB.processingLeaseToken);
    expect(await scheduledData.refreshScheduledProcessingHeartbeat(created.id, workerA.processingLeaseToken)).toBe(false);
    expect(await scheduledData.updateScheduledIntegrationStatus(created.id, 'SENT', { processingLeaseToken: workerA.processingLeaseToken })).toBe(false);
    expect(await scheduledData.updateScheduledIntegrationStatus(created.id, 'SENT', { processingLeaseToken: workerB.processingLeaseToken })).toBe(true);
  });

  it('does not let 500 already-recovered recurring parents starve a new parent', async () => {
    const oldRows = Array.from({ length: 500 }, (_, index) => ({
      orgId, integrationConfigId: mongodb.toObjectId(integrationId), originalEventId: `old-recurring-${index}`, status: 'SENT', updatedAt: new Date(index),
      recurringConfig: { firstOccurrence: Date.now(), intervalMs: 86400000, occurrenceNumber: 1, maxOccurrences: 10, nextEnsuredAt: new Date() },
    }));
    await db.collection('scheduled_integrations').insertMany(oldRows);
    await db.collection('scheduled_integrations').insertOne({
      orgId, integrationConfigId: mongodb.toObjectId(integrationId), originalEventId: 'new-recurring', status: 'SENT', updatedAt: new Date(),
      recurringConfig: { firstOccurrence: Date.now(), intervalMs: 86400000, occurrenceNumber: 1, maxOccurrences: 10 },
    });
    const recoverable = await scheduledData.getSentRecurringIntegrations(500);
    expect(recoverable).toHaveLength(1);
  });

  it('continues a recurring series after a crash behind a failed or skipped occurrence, once, and never after a cancellation', async () => {
    const past = Date.now() - 1000;
    const insert = (originalEventId, extra) => db.collection('scheduled_integrations').insertOne({
      orgId, integrationConfigId: mongodb.toObjectId(integrationId), integrationName: 'Recovery target', originalEventId, eventType: 'TEST',
      payload: {}, originalPayload: {}, targetUrl: 'http://example.test/send', httpMethod: 'POST', scheduledFor: new Date(past), updatedAt: new Date(),
      recurringConfig: { firstOccurrence: past, intervalMs: 3600000, occurrenceNumber: 1, maxOccurrences: 3 }, ...extra,
    });
    await insert('series-failed', { status: 'FAILED', nextOccurrenceDue: true });
    await insert('series-skipped', { status: 'CANCELLED', nextOccurrenceDue: true });
    await insert('series-cancelled', { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: 'Manual cancellation' });
    await insert('series-failed-before-upgrade', { status: 'FAILED' });

    const previous = config.scheduler;
    config.scheduler = { ...previous, enabled: true, intervalMs: 1000, batchSize: 10, concurrency: 1 };
    for (let restart = 0; restart < 2; restart += 1) {
      stopWorker = startSchedulerWorker();
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && await db.collection('scheduled_integrations').countDocuments({ nextOccurrenceDue: true })) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await stopWorker();
      stopWorker = null;
    }
    config.scheduler = previous;

    const created = await db.collection('scheduled_integrations').find({ 'recurringConfig.occurrenceNumber': 2 }).toArray();
    expect(created.map((row) => [row.originalEventId, row.status]).sort()).toEqual([['series-failed', 'PENDING'], ['series-skipped', 'PENDING']]);
    expect(created.every((row) => row.scheduledFor.getTime() === past + 3600000)).toBe(true);
    expect(targetHits).toBe(0);
  });

  it('keeps a due message PENDING behind an open circuit until after its reopen time', async () => {
    const openedAt = new Date();
    await db.collection('integration_configs').updateOne({ _id: mongodb.toObjectId(integrationId) }, {
      $set: { circuitState: 'OPEN', circuitOpenedAt: openedAt, circuitRecoveryTimeMs: 300000 },
    });
    const created = await scheduledData.createScheduledIntegration({
      integrationConfigId: integrationId, integrationName: 'Recovery target', orgId,
      eventType: 'TEST', originalEventId: 'circuit-open', scheduledFor: new Date(Date.now() - 1000),
      payload: {}, targetUrl: 'http://example.test/send', httpMethod: 'POST',
    });
    const previous = config.scheduler;
    config.scheduler = { ...previous, enabled: true, intervalMs: 1000, batchSize: 10, concurrency: 1 };
    stopWorker = startSchedulerWorker();
    const deadline = Date.now() + 5000;
    let row;
    while (Date.now() < deadline) {
      row = await db.collection('scheduled_integrations').findOne({ _id: mongodb.toObjectId(created.id) });
      if (row.errorMessage) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await stopWorker();
    stopWorker = null;
    config.scheduler = previous;
    await db.collection('integration_configs').updateOne({ _id: mongodb.toObjectId(integrationId) }, { $set: { circuitState: 'CLOSED', circuitOpenedAt: null } });
    expect(row.status).toBe('PENDING');
    expect(row.attemptCount || 0).toBe(0);
    expect(row.scheduledFor.getTime()).toBeGreaterThan(openedAt.getTime() + 300000);
    expect(targetHits).toBe(0);
  });

  it('stores cancel-before-create tombstones per org, creates cancelled reminders, and audits them', async () => {
    const subject = { subjectType: 'appointment', data: { appointmentId: 'appt-cancelled-first' } };
    const lifecycleRule = {
      eventTypes: ['APPOINTMENT_CANCELLATION'], action: 'CANCEL_PENDING', matchKeys: ['appointmentId'],
      cancelTombstoneTtlMs: 2 * 60 * 60 * 1000,
    };
    expect(await scheduledData.cancelScheduledIntegrationsByMatch(orgId, {
      eventType: 'APPOINTMENT_CANCELLATION', integrationConfigId: integrationId, subject, lifecycleRule,
    })).toBe(0);

    const create = (targetOrgId) => scheduledData.createScheduledIntegration({
      integrationConfigId: integrationId, integrationName: 'Recovery target', orgId: targetOrgId,
      eventType: 'APPOINTMENT_CONFIRMATION', originalEventId: `cancel-first-${targetOrgId}`,
      scheduledFor: new Date(Date.now() + 60 * 60 * 1000), payload: { appointmentId: 'appt-cancelled-first' },
      subject, lifecycleRules: [lifecycleRule], targetUrl: 'http://example.test/send', httpMethod: 'POST',
    });
    const cancelled = await create(orgId);
    const otherOrg = await create(orgId + 1);

    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancellationInfo: { reason: 'cancel-before-create' } });
    expect(otherOrg.status).toBe('PENDING');
    expect(await db.collection('scheduled_cancel_tombstones').countDocuments({ orgId })).toBe(1);
    expect(await db.collection('audit_logs').countDocuments({
      orgId, action: 'scheduled_integration_cancelled', 'metadata.reason': 'cancel-before-create',
    })).toBe(1);
  });
});
