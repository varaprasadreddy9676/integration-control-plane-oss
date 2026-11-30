'use strict';

jest.mock('../../../src/processor/delivery-engine', () => ({ deliverToIntegration: jest.fn() }));

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `stage_hold_test_${process.pid}`;
}
const mongodb = require('../../../src/mongodb');
const delivery = require('../../../src/processor/delivery-engine');
const hold = require('../../../src/stages/integration-hold');
const { createHoldReleaseJobs } = require('../../../src/stages/integration-hold-release-jobs');
const jobs = require('../../../src/stages/store/jobs');
const { ensureAllStageIndexes } = require('../../../src/stages/indexes');

describeMongo('integration hold and resume (MongoDB)', () => {
  let db;
  let integration;
  beforeAll(async () => { db = await mongodb.connect(); await ensureAllStageIndexes(db); });
  afterAll(async () => { await db.dropDatabase(); await mongodb.close(); });
  beforeEach(async () => {
    await Promise.all(['integration_configs', hold.COLLECTION, 'stage_jobs', 'integration_hold_release_jobs'].map((name) => db.collection(name).deleteMany({})));
    const result = await db.collection('integration_configs').insertOne({ orgId: 1, holdPaused: true, isActive: true });
    integration = { id: result.insertedId.toString(), orgId: 1, isActive: true, targetUrl: 'https://example.test' };
    delivery.deliverToIntegration.mockReset().mockImplementation(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); return { status: 'SUCCESS' }; });
  });

  function releaseService() {
    return createHoldReleaseJobs({
      deliver: delivery.deliverToIntegration,
      loadIntegration: async () => integration,
      resumeStageJobs: jobs.resumeHeldJobs,
      wait: async () => {},
    });
  }

  it('queues events and one of two backends owns the durable ordered release job', async () => {
    await hold.enqueue({ orgId: 1, integration, event: { id: 'a', event_type: 'E', payload: { x: 1 } } });
    await hold.enqueue({ orgId: 1, integration, event: { id: 'b', event_type: 'E', payload: { x: 2 } } });
    const service = releaseService();
    const [a, b] = await Promise.all([service.create({ orgId: 1, integration, ratePerSecond: 100 }), service.create({ orgId: 1, integration, ratePerSecond: 100 })]);
    expect([a.locked, b.locked].filter(Boolean)).toHaveLength(1);
    const accepted = a.locked ? a.job : b.job;
    expect(accepted).toMatchObject({ status: 'QUEUED', total: 2, done: 0 });
    await service.process(accepted._id);
    expect(await db.collection(hold.COLLECTION).countDocuments({ state: 'RELEASED' })).toBe(2);
    expect(delivery.deliverToIntegration).toHaveBeenCalledTimes(2);
  });

  it('resumes progress after backend restart and isolates status by tenant', async () => {
    for (const id of ['restart-a', 'restart-b']) await hold.enqueue({ orgId: 1, integration, event: { id, event_type: 'E', payload: { id } } });
    const first = releaseService();
    const { job } = await first.create({ orgId: 1, integration, ratePerSecond: 100 });
    await first.process(job._id, { maxItems: 1 });

    const restarted = releaseService();
    expect(await restarted.get(job._id, 2, integration.id)).toBeNull();
    expect(await restarted.get(job._id, 1, integration.id)).toMatchObject({ status: 'QUEUED', total: 2, done: 1 });
    await restarted.process(job._id);
    expect(await restarted.get(job._id, 1, integration.id)).toMatchObject({ status: 'COMPLETED', done: 2, released: 2 });
  });

  it('cancels a queued job without delivering held events', async () => {
    await hold.enqueue({ orgId: 1, integration, event: { id: 'cancel', event_type: 'E', payload: {} } });
    const service = releaseService();
    const { job } = await service.create({ orgId: 1, integration, ratePerSecond: 100 });
    expect(await service.cancel(job._id, 1, integration.id)).toBe(true);
    await service.process(job._id);
    expect(delivery.deliverToIntegration).not.toHaveBeenCalled();
    expect(await service.get(job._id, 1, integration.id)).toMatchObject({ status: 'CANCELLED', done: 0 });
    expect(await db.collection(hold.COLLECTION).countDocuments({ state: 'HELD' })).toBe(1);
  });

  it('holds due stage jobs before a worker can claim them and spaces them on resume', async () => {
    const now = new Date();
    for (const n of [1, 2]) await jobs.createJob({ orgId: 1, deliveryId: `d-${n}`, stageId: 's', trigger: 'accepted', integrationId: integration.id, definitionHash: 'h', acceptedAt: now, firstRunAt: now, input: {} });
    expect(await jobs.holdJobs(1, integration.id)).toBe(2);
    expect(await jobs.claimDue()).toBeNull();
    expect(await db.collection('stage_jobs').countDocuments({ state: 'PENDING', holdPaused: true })).toBe(2);
    expect(await jobs.resumeHeldJobs(1, integration.id, now, 2)).toBe(2);
    const rows = await db.collection('stage_jobs').find({}).sort({ nextRunAt: 1 }).toArray();
    expect(rows[1].nextRunAt.getTime() - rows[0].nextRunAt.getTime()).toBe(500);
  });
});
