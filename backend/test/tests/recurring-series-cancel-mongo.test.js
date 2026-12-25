'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `recurring_series_cancel_${process.pid}`;
}
let mockDuringSend = async () => {};
let mockAnswer = 200;
jest.mock('../../src/services/destination-http-client', () => ({
  requestFetchForOrg: jest.fn(async () => { await mockDuringSend(); return { status: mockAnswer, headers: { get: () => null }, text: async () => '{}' }; }),
}));

const mongodb = require('../../src/mongodb');
const config = require('../../src/config');
const data = require('../../src/data');
const integrations = require('../../src/data/integrations');
const { requestFetchForOrg } = require('../../src/services/destination-http-client');
const { startSchedulerWorker } = require('../../src/processor/scheduler-worker');

jest.setTimeout(30000);

describeMongo('cancelling a recurring series while an occurrence is being sent (MongoDB)', () => {
  const orgId = 77155;
  const lifecycleRule = { eventTypes: ['CANCELLED'], action: 'CANCEL_PENDING', matchKeys: ['bookingId'] };
  const subject = { subjectType: 'BOOKING', data: { bookingId: 'b1' } };
  let db;
  let integration;
  let stop;
  let originalScheduler;
  let run = 0;

  beforeAll(async () => {
    db = await mongodb.connect();
    await mongodb.ensureIndexes();
    originalScheduler = config.scheduler;
    config.scheduler = { ...config.scheduler, enabled: true, batchSize: 1, concurrency: 1 };
    integration = await integrations.addIntegration(orgId, { name: 'Series', type: 'BOOKED', direction: 'OUTBOUND', isActive: true, targetUrl: 'https://example.test/send', httpMethod: 'POST', outgoingAuthType: 'NONE', retryCount: 3 });
  });
  afterAll(async () => { config.scheduler = originalScheduler; await db?.dropDatabase(); await mongodb.close(); });
  beforeEach(async () => {
    run += 1;
    mockAnswer = 200;
    requestFetchForOrg.mockClear();
    await db.collection('scheduled_integrations').deleteMany({});
  });
  afterEach(async () => { await stop?.(); jest.restoreAllMocks(); });

  const createSeries = () => data.createScheduledIntegration({
    integrationConfigId: integration.id, integrationName: 'Series', orgId, originalEventId: `series-${run}`, eventType: 'BOOKED',
    scheduledFor: Date.now() - 1000, payload: {}, targetUrl: 'https://example.test/send', httpMethod: 'POST', subject, lifecycleRules: [lifecycleRule],
    recurringConfig: { firstOccurrence: Date.now() - 1000, intervalMs: 3600000, maxOccurrences: 5, occurrenceNumber: 1 },
  });
  const cancelByEvent = () => data.cancelScheduledIntegrationsByMatch(orgId, { eventType: 'CANCELLED', integrationConfigId: integration.id, subject, lifecycleRule });
  const rows = () => db.collection('scheduled_integrations').find({}).sort({ 'recurringConfig.occurrenceNumber': 1 }).toArray();
  /** One scheduler cycle, until the first row has its final state and the cycle has settled. */
  const cycle = async () => {
    stop = startSchedulerWorker();
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const [first] = await rows();
      if (first.status !== 'OVERDUE' && first.status !== 'PROCESSING') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    return (await rows()).map((row) => row.status);
  };

  it('goes on without a cancellation', async () => {
    mockDuringSend = async () => {};
    await createSeries();
    expect(await cycle()).toEqual(['SENT', 'PENDING']);
  });

  it('an event that cancels it: the occurrence being sent ends, and no other follows', async () => {
    await createSeries();
    mockDuringSend = cancelByEvent;
    expect(await cycle()).toEqual(['SENT']);
  });

  it('a manual cancellation: refused for the occurrence being sent, but the series stops', async () => {
    const { id } = await createSeries();
    let result;
    mockDuringSend = async () => { result = await data.deleteScheduledIntegration(orgId, id); };
    expect(await cycle()).toEqual(['SENT']);
    expect(result).toEqual({ code: 'ALREADY_PROCESSING', seriesStopped: true });
  });

  it('does not queue the occurrence again when it would have been retried', async () => {
    await createSeries();
    mockAnswer = 503;
    mockDuringSend = cancelByEvent;
    expect(await cycle()).toEqual(['CANCELLED']);
    expect(requestFetchForOrg).toHaveBeenCalledTimes(1);
  });

  it('also when the cancellation arrives while the next occurrence is being created', async () => {
    await createSeries();
    mockDuringSend = async () => {};
    const create = data.createScheduledIntegration;
    // Cancelled after the scheduler looked, before its insert: nothing exists yet that could be cancelled.
    jest.spyOn(data, 'createScheduledIntegration').mockImplementation(async (input) => {
      const [first] = await rows();
      await data.stopRecurringSeries(first._id.toString(), 'cancelled');
      return create(input);
    });
    expect(await cycle()).toEqual(['SENT', 'CANCELLED']);
  });

  it('cancels a next occurrence that was created just before the cancellation reached the first', async () => {
    mockDuringSend = async () => {};
    const { id } = await createSeries();
    expect(await cycle()).toEqual(['SENT', 'PENDING']);
    await data.stopRecurringSeries(id, 'cancelled');
    expect((await rows()).map((row) => row.status)).toEqual(['SENT', 'CANCELLED']);
  });

});
