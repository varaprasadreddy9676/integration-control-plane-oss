'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `scheduled_recurring_e2e_${process.pid}`;
}

let mockTargetHits = 0;
jest.mock('../../src/services/destination-http-client', () => ({
  requestFetchForOrg: jest.fn(async () => {
    mockTargetHits++;
    return { status: 200, headers: { get: () => 'application/json' }, text: async () => '{}' };
  }),
}));

const mongodb = require('../../src/mongodb');
const config = require('../../src/config');
const integrations = require('../../src/data/integrations');
const scheduledData = require('../../src/data/scheduled-integrations');
const { calculateNextOccurrence } = require('../../src/services/scheduler');
const { processEvent } = require('../../src/processor/event-processor');
const { startSchedulerWorker } = require('../../src/processor/scheduler-worker');

jest.setTimeout(30000);

describeMongo('scheduled recurring flow (MongoDB)', () => {
  let db;
  let integration;
  let stopWorker;
  const orgId = 77123;
  let originalScheduler;

  beforeAll(async () => {
    db = await mongodb.connect();
    await mongodb.ensureIndexes();
    originalScheduler = config.scheduler;
    mockTargetHits = 0;
    integration = await integrations.addIntegration(orgId, {
      name: 'Recurring E2E', type: 'APPOINTMENT', direction: 'OUTBOUND', isActive: true,
      deliveryMode: 'RECURRING', targetUrl: 'https://example.test/send', httpMethod: 'POST', outgoingAuthType: 'NONE',
      schedulingConfig: { script: `return { firstOccurrence: Date.now() + 60000, intervalMs: 60000, maxOccurrences: 2 };` },
    });
  });

  afterAll(async () => {
    stopWorker?.();
    if (originalScheduler) config.scheduler = originalScheduler;
    await db?.dropDatabase();
    await mongodb.close();
  });

  it('persists the API configured recurrence and advances one occurrence exactly once after send recovery', async () => {
    const legacyName = await scheduledData.createScheduledIntegration({
      integrationConfigId: integration.id, integrationName: 'Legacy recurrence name', orgId,
      originalEventId: 'legacy-recurring-shape', eventType: 'APPOINTMENT', scheduledFor: Date.now() + 60000,
      payload: {}, targetUrl: 'https://example.test/send', httpMethod: 'POST',
      recurrenceConfig: { firstOccurrence: Date.now() + 60000, interval: 60000, count: 2 },
    });
    expect(legacyName.recurringConfig).toMatchObject({ intervalMs: 60000, maxOccurrences: 2, occurrenceNumber: 1 });

    const storedIntegration = await integrations.getIntegration(integration.id);
    expect(storedIntegration.schedulingConfig.script).toContain('maxOccurrences: 2');

    await processEvent({ id: 'recurring-e2e-event', event_type: 'APPOINTMENT', orgId, payload: { marker: 'recurring-e2e' } });
    const first = await db.collection('scheduled_integrations').findOne({ originalEventId: 'recurring-e2e-event' });
    expect(first.recurringConfig).toMatchObject({ occurrenceNumber: 1, intervalMs: 60000, maxOccurrences: 2 });

    await db.collection('scheduled_integrations').updateOne({ _id: first._id }, { $set: { scheduledFor: new Date(Date.now() - 1000), status: 'OVERDUE' } });
    config.scheduler = { ...config.scheduler, enabled: true, intervalMs: 25, batchSize: 10, concurrency: 1 };
    const realCreate = require('../../src/data').createScheduledIntegration;
    const data = require('../../src/data');
    let failNextCreate = true;
    data.createScheduledIntegration = async (input) => {
      if (failNextCreate && input.recurringConfig?.occurrenceNumber === 2) {
        failNextCreate = false;
        throw new Error('simulated crash after delivery before next occurrence create');
      }
      return realCreate(input);
    };
    // Change streams are off under jest, so a restart stands in for the wake-up a new row would give.
    const restartWorker = async () => { await stopWorker?.(); stopWorker = startSchedulerWorker(); };
    await restartWorker();
    const deadline = Date.now() + 5000;
    let rows = [];
    while (Date.now() < deadline) {
      rows = await db.collection('scheduled_integrations').find({ originalEventId: 'recurring-e2e-event' }).toArray();
      if (rows.length >= 2 && mockTargetHits === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    data.createScheduledIntegration = realCreate;
    expect((await db.collection('scheduled_integrations').findOne({ _id: first._id })).status).toBe('SENT');
    // Run occurrence 2 and verify the max-count condition prevents occurrence 3.
    const second = rows.find((row) => row.recurringConfig?.occurrenceNumber === 2);
    expect(second.scheduledFor.getTime()).toBe(calculateNextOccurrence(first.recurringConfig, 2));
    await db.collection('scheduled_integrations').updateOne({ _id: second._id }, { $set: { scheduledFor: new Date(Date.now() - 1000), status: 'OVERDUE' } });
    await restartWorker();
    const secondDeadline = Date.now() + 5000;
    while (Date.now() < secondDeadline && mockTargetHits < 2) await new Promise((resolve) => setTimeout(resolve, 10));
    rows = await db.collection('scheduled_integrations').find({ originalEventId: 'recurring-e2e-event' }).toArray();
    expect(mockTargetHits).toBe(2);
    expect(rows.filter((row) => row.recurringConfig?.occurrenceNumber === 3)).toHaveLength(0);

    // A three-day misfire gets one catch-up send; its successor resumes from now.
    const now = Date.now();
    const misfire = await scheduledData.createScheduledIntegration({
      integrationConfigId: integration.id, integrationName: 'Recurring E2E', orgId,
      originalEventId: 'three-day-misfire', eventType: 'APPOINTMENT', scheduledFor: now - 3 * 86400000,
      payload: { marker: 'catch-up' }, originalPayload: { marker: 'catch-up' },
      targetUrl: 'https://example.test/send', httpMethod: 'POST',
      recurringConfig: { firstOccurrence: now - 3 * 86400000, intervalMs: 86400000, maxOccurrences: 5, occurrenceNumber: 1 },
    });
    await restartWorker();
    const misfireDeadline = Date.now() + 5000;
    let catchupRows = [];
    while (Date.now() < misfireDeadline) {
      catchupRows = await db.collection('scheduled_integrations').find({ originalEventId: 'three-day-misfire' }).toArray();
      if (catchupRows.length === 2 && catchupRows.some((row) => row.status === 'SENT') && mockTargetHits >= 3) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(mockTargetHits).toBe(3);
    expect(catchupRows).toHaveLength(2);
    const nextCatchup = catchupRows.find((row) => row.recurringConfig.occurrenceNumber >= 2);
    expect(nextCatchup.recurringConfig.occurrenceNumber).toBe(5);
    expect(nextCatchup.scheduledFor.getTime()).toBe(calculateNextOccurrence(misfire.recurringConfig, 5));

    // An endDate before the next cadence point terminates after the first delivery.
    const endNow = Date.now();
    await scheduledData.createScheduledIntegration({
      integrationConfigId: integration.id, integrationName: 'Recurring E2E', orgId,
      originalEventId: 'end-date-series', eventType: 'APPOINTMENT', scheduledFor: endNow - 1000,
      payload: { marker: 'end-date' }, targetUrl: 'https://example.test/send', httpMethod: 'POST',
      recurringConfig: { firstOccurrence: endNow - 120000, intervalMs: 60000, endDate: endNow - 90000, occurrenceNumber: 1 },
    });
    await restartWorker();
    const endDeadline = Date.now() + 5000;
    while (Date.now() < endDeadline && !(await db.collection('scheduled_integrations').findOne({ originalEventId: 'end-date-series', status: 'SENT' })) ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(mockTargetHits).toBe(4);
    expect(await db.collection('scheduled_integrations').countDocuments({ originalEventId: 'end-date-series' })).toBe(1);

    stopWorker();
    stopWorker = null;
    config.scheduler = originalScheduler;
    expect(rows.filter((row) => row.recurringConfig?.occurrenceNumber === 2)).toHaveLength(1);
  });
});
