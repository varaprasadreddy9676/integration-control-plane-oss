'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `stage_wait_event_test_${process.pid}`;
}
const mongodb = require('../../../src/mongodb');
const { ensureAllStageIndexes } = require('../../../src/stages/indexes');
const jobs = require('../../../src/stages/store/jobs');
const waiters = require('../../../src/stages/waiters');
const runner = require('../../../src/stages/runners/wait-for-event');

describe('wait for event runner validation', () => {
  it('requires a subject, event type and bounded timeout', () => {
    expect(runner.validate({ events: [{ eventType: 'confirmed' }], timeoutSeconds: 86400, subjectKey: 'event.patientId' })).toEqual([]);
    expect(runner.validate({ events: [], timeoutSeconds: 31 * 86400, subjectKey: 'event.patientId' })).not.toEqual([]);
    expect(runner.validate({ events: [{ eventType: 'x', match: 'event.patientId()' }], timeoutSeconds: 10, subjectKey: 'event.patientId' })).not.toEqual([]);
  });
});

describeMongo('durable wait for event (MongoDB)', () => {
  let db;
  beforeAll(async () => { db = await mongodb.connect(); await ensureAllStageIndexes(db); });
  afterAll(async () => { await db.dropDatabase(); await mongodb.close(); });
  beforeEach(async () => { await Promise.all(['stage_event_waiters', 'stage_jobs'].map((name) => db.collection(name).deleteMany({}))); });

  it('survives a fresh read, isolates orgs, and lets one of two matching events claim and resume once', async () => {
    const now = new Date();
    const job = await jobs.createJob({ orgId: 1, deliveryId: 'delivery-a', stageId: 'wait', trigger: 'accepted', integrationId: 'i', definitionHash: 'h', acceptedAt: now, firstRunAt: now, input: {} });
    const storedJob = await db.collection('stage_jobs').findOne({ deliveryId: 'delivery-a' });
    await waiters.createOrRead({ id: `${storedJob._id}:1`, orgId: 1, integrationId: 'i', stageId: 'wait', jobId: storedJob._id, subjectKey: 'p-1', subjectPath: 'patientId', events: [{ eventType: 'confirmed', match: "event.ok === true" }], timeoutAt: new Date(Date.now() + 10000) });
    expect(await waiters.createOrRead({ id: `${storedJob._id}:1`, orgId: 1, integrationId: 'i', stageId: 'wait', jobId: storedJob._id, subjectKey: 'p-1', subjectPath: 'patientId', events: [], timeoutAt: new Date(Date.now() + 10000) })).toMatchObject({ state: 'WAITING' });
    const [wrongOrg, first, second] = await Promise.all([
      waiters.claimEvent({ event_type: 'confirmed', payload: { patientId: 'p-1', ok: true }, id: 'x' }, 2),
      waiters.claimEvent({ event_type: 'confirmed', payload: { patientId: 'p-1', ok: true }, id: 'a' }, 1),
      waiters.claimEvent({ event_type: 'confirmed', payload: { patientId: 'p-1', ok: true }, id: 'b' }, 1),
    ]);
    expect(wrongOrg).toEqual([]);
    expect(first.length + second.length).toBe(1);
    expect(await db.collection('stage_event_waiters').findOne({ _id: `${storedJob._id}:1` })).toMatchObject({ state: 'MATCHED', matched: true });
    expect(await db.collection('stage_jobs').findOne({ _id: storedJob._id })).toMatchObject({ state: 'PENDING' });
  });

  it('atomically resolves a timeout to matched=false', async () => {
    const id = 'timeout-test';
    await waiters.createOrRead({ id, orgId: 1, integrationId: 'i', stageId: 'wait', jobId: 'j', subjectKey: 'p', subjectPath: 'patientId', events: [], timeoutAt: new Date(Date.now() - 1) });
    const [a, b] = await Promise.all([waiters.finishTimeout(id), waiters.finishTimeout(id)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(await db.collection('stage_event_waiters').findOne({ _id: id })).toMatchObject({ state: 'TIMED_OUT', matched: false });
  });

  it('finds a matching waiter beyond the first 500 for an organization', async () => {
    const now = new Date();
    const rows = Array.from({ length: 601 }, (_, index) => ({
      _id: `scale-${String(index).padStart(3, '0')}`,
      orgId: 77,
      integrationId: 'i', stageId: 'wait', jobId: new mongodb.ObjectId().toString(),
      subjectKey: index === 600 ? 'target' : `other-${index}`,
      subjectPath: 'patientId', events: [{ eventType: 'confirmed' }], state: 'WAITING', timeoutAt: new Date(Date.now() + 60000),
    }));
    await db.collection('stage_event_waiters').insertMany(rows);
    const claimed = await waiters.claimEvent({ event_type: 'confirmed', payload: { patientId: 'target' } }, 77);
    expect(claimed).toContain('scale-600');
  });

  it('cancels the waiter and its pending resume job with the parent stage job', async () => {
    const now = new Date();
    await jobs.createJob({ orgId: 1, deliveryId: 'delivery-cancel', stageId: 'wait-cancel', trigger: 'accepted', integrationId: 'i-cancel', definitionHash: 'h', acceptedAt: now, firstRunAt: now, input: {} });
    const job = await db.collection('stage_jobs').findOne({ deliveryId: 'delivery-cancel' });
    await waiters.createOrRead({ id: `${job._id}:1`, orgId: 1, integrationId: 'i-cancel', stageId: 'wait-cancel', jobId: job._id, subjectKey: 'p', subjectPath: 'patientId', events: [], timeoutAt: new Date(Date.now() + 60000) });
    await jobs.cancelJobs(1, 'i-cancel', 'wait-cancel');
    expect(await db.collection('stage_event_waiters').findOne({ _id: `${job._id}:1` })).toMatchObject({ state: 'CANCELLED' });
    expect(await db.collection('stage_jobs').findOne({ _id: job._id })).toMatchObject({ state: 'CANCELLED', input: null });
  });
});
