'use strict';

// Inbound email/SMS jobs: a claim whose worker stopped comes back to the queue, and a message
// that may already have gone out is never sent a second time without a person looking.
const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `pending_deliveries_lease_${process.pid}`;
}

const mockSend = jest.fn();
jest.mock('../../src/processor/delivery-engine', () => ({ deliverSingleAction: (...args) => mockSend(...args) }));

const mongodb = require('../../src/mongodb');
const data = require('../../src/data');
const {
  processPendingDeliveries, startPendingDeliveriesWorker, stopPendingDeliveriesWorker,
} = require('../../src/processor/pending-deliveries-worker');
const { closeFinishedRequestLogs } = require('../../src/processor/communication-request-log');

jest.setTimeout(30000);
const MINUTE = 60000;

describeMongo('pending deliveries lease (MongoDB)', () => {
  const orgId = 4242;
  const actions = [{ id: 'act_email', name: 'Email', kind: 'COMMUNICATION' }, { id: 'act_sms', name: 'SMS', kind: 'COMMUNICATION' }];
  let db;
  let jobs;
  let integrationConfigId;

  beforeAll(async () => {
    db = await mongodb.connect();
    jobs = db.collection('pending_deliveries');
    integrationConfigId = (await db.collection('integration_configs').insertOne({ orgId, name: 'Inbound messages', direction: 'INBOUND', isActive: true, actions })).insertedId;
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await mongodb.close();
  });

  beforeEach(async () => {
    await Promise.all([jobs.deleteMany({}), db.collection('execution_logs').deleteMany({})]);
    await db.collection('integration_configs').updateOne({ _id: integrationConfigId }, { $set: { actions } });
    mockSend.mockReset().mockResolvedValue({ status: 'SUCCESS', logId: 'log' });
  });

  const add = async (extra = {}) => {
    const job = { orgId, integrationConfigId, eventType: 'MESSAGE', payload: { text: 'hello' }, traceId: `trace-${Math.random()}`, createdAt: new Date(), status: 'PENDING', retryCount: 0, maxRetries: 3, ...extra };
    return { ...job, _id: (await jobs.insertOne(job)).insertedId };
  };
  const expired = (extra = {}) => ({ status: 'PROCESSING', processedAt: new Date(Date.now() - 5 * MINUTE), leaseToken: 'gone', leaseUntil: new Date(Date.now() - 1000), ...extra });
  const read = (job) => jobs.findOne({ _id: job._id });
  const sentActions = () => mockSend.mock.calls.map((call) => call[1].name);
  // The success log the delivery engine writes for a sent action.
  const logSent = (job, index) => data.recordLog(orgId, {
    id: job.traceId, traceId: job.traceId, correlationId: job.traceId, integrationConfigId, eventId: job._id.toString(), eventType: 'MESSAGE',
    direction: 'COMMUNICATION', triggerType: 'MANUAL', actionIndex: index, actionId: actions[index].id, actionName: actions[index].name, status: 'SUCCESS', originalPayload: {},
  });

  it('holds a lease while sending and leaves none behind', async () => {
    const job = await add();
    let during;
    mockSend.mockImplementationOnce(async () => { during = await read(job); return { status: 'SUCCESS' }; });
    await processPendingDeliveries();
    expect(during).toMatchObject({ status: 'PROCESSING', sendingAction: { actionIndex: 0, actionId: 'act_email' } });
    expect(during.leaseUntil.getTime()).toBeGreaterThan(Date.now() + MINUTE);
    const done = await read(job);
    expect(done.status).toBe('COMPLETED');
    expect(done).not.toHaveProperty('leaseUntil');
    expect(done).not.toHaveProperty('sendingAction');
  });

  const request = (job, extra = {}) => db.collection('execution_logs').insertOne({
    orgId, traceId: job.traceId, integrationConfigId, direction: 'INBOUND', status: 'QUEUED', startedAt: new Date(Date.now() - 5000), createdAt: new Date(), ...extra,
  });
  const requestRow = (job) => db.collection('execution_logs').findOne({ traceId: job.traceId, direction: 'INBOUND' });

  it('closes the request row with the result of the message', async () => {
    const sent = await add();
    await request(sent);
    await processPendingDeliveries();
    expect(await requestRow(sent)).toMatchObject({ status: 'SUCCESS', finishedAt: expect.any(Date) });

    mockSend.mockResolvedValue({ status: 'FAILED' });
    const failing = await add({ maxRetries: 2 });
    await request(failing);
    // The job goes back to PENDING after its first failure: the request is still open then.
    mockSend.mockImplementationOnce(async () => ({ status: 'FAILED' }));
    await processPendingDeliveries();
    expect(await read(failing)).toMatchObject({ status: 'FAILED' });
    expect(await requestRow(failing)).toMatchObject({ status: 'FAILED', shouldRetry: false, errorMessage: 'The message could not be sent' });
  });

  it('corrects old request rows from their jobs, sends nothing, and leaves the rest alone', async () => {
    const at = new Date(Date.now() - 60 * MINUTE);
    const done = await add({ status: 'COMPLETED', completedAt: at });
    const failed = await add({ status: 'FAILED', completedAt: at, error: 'Invalid login' });
    const waiting = await add();
    const otherOrg = await add({ status: 'COMPLETED', completedAt: at });
    await Promise.all([request(done), request(failed), request(waiting), request(otherOrg, { orgId: 9999 }), request({ traceId: 'no-job' })]);
    expect(await closeFinishedRequestLogs()).toBe(2);
    expect(await requestRow(done)).toMatchObject({ status: 'SUCCESS', finishedAt: at });
    expect(await requestRow(failed)).toMatchObject({ status: 'FAILED', errorMessage: 'Invalid login' });
    for (const job of [waiting, otherOrg, { traceId: 'no-job' }]) expect((await requestRow(job)).status).toBe('QUEUED');
    expect(mockSend).not.toHaveBeenCalled();
    expect(await closeFinishedRequestLogs()).toBe(0);
  });

  it('leaves the dead letter to the last attempt, so a message is not retried twice over', async () => {
    mockSend.mockResolvedValue({ status: 'FAILED' });
    await add({ retryCount: 0, maxRetries: 2 });
    await processPendingDeliveries(); // sends, fails, waits; the same pass then makes the last attempt
    const noDlq = mockSend.mock.calls.filter((call) => call[1].name === 'Email').map((call) => call[7].noDlq);
    expect(noDlq).toEqual([true, false]);
  });

  it('returns an expired claim to the queue and sends it when no send had begun', async () => {
    const job = await add(expired());
    await processPendingDeliveries();
    expect(sentActions()).toEqual(['Email', 'SMS']);
    expect((await read(job)).status).toBe('COMPLETED');
  });

  it('leaves a live claim alone', async () => {
    const job = await add(expired({ leaseUntil: new Date(Date.now() + MINUTE) }));
    await processPendingDeliveries();
    expect(mockSend).not.toHaveBeenCalled();
    expect((await read(job)).status).toBe('PROCESSING');
  });

  it('skips actions already recorded as sent, also after the destinations were reordered', async () => {
    const job = await add(expired({ actionResults: [{ actionIndex: 0, actionId: 'act_email', status: 'SUCCESS' }] }));
    await db.collection('integration_configs').updateOne({ _id: integrationConfigId }, { $set: { actions: [actions[1], actions[0]] } });
    await processPendingDeliveries();
    expect(sentActions()).toEqual(['SMS']);
    expect((await read(job)).status).toBe('COMPLETED');
  });

  it('trusts the success log when the worker stopped between the send and its own record', async () => {
    const job = await add(expired({ sendingAction: { actionIndex: 0, actionId: 'act_email', actionName: 'Email' } }));
    await logSent(job, 0);
    await processPendingDeliveries();
    expect(sentActions()).toEqual(['SMS']);
    expect((await read(job)).status).toBe('COMPLETED');
  });

  it('marks an interrupted send for review instead of sending it again', async () => {
    const job = await add(expired({ sendingAction: { actionIndex: 0, actionId: 'act_email', actionName: 'Email' } }));
    await processPendingDeliveries();
    await processPendingDeliveries();
    expect(mockSend).not.toHaveBeenCalled();
    const row = await read(job);
    expect(row).toMatchObject({ status: 'FAILED', reviewRequired: true });
    expect(row.error).toMatch(/Email may already have been sent/);
    expect(row).not.toHaveProperty('failedAt'); // finished rows with this date may be cleaned up
    const logged = await db.collection('execution_logs').findOne({ traceId: job.traceId });
    expect(logged).toMatchObject({ status: 'FAILED', partnerOutcome: 'unknown', shouldRetry: false, actionIndex: 0 });
  });

  it('treats a claim without a lease as expired only after a safe age, and then asks for review', async () => {
    const recent = await add({ status: 'PROCESSING', processedAt: new Date(Date.now() - 10 * MINUTE) });
    const old = await add({ status: 'PROCESSING', processedAt: new Date(Date.now() - 60 * MINUTE) });
    const oldButSent = await add({ status: 'PROCESSING', processedAt: new Date(Date.now() - 60 * MINUTE) });
    await logSent(oldButSent, 0);
    await logSent(oldButSent, 1);
    await processPendingDeliveries();
    expect(mockSend).not.toHaveBeenCalled();
    expect((await read(recent)).status).toBe('PROCESSING');
    expect(await read(old)).toMatchObject({ status: 'FAILED', reviewRequired: true });
    expect((await read(oldButSent)).status).toBe('COMPLETED');
  });

  it('retries only the failed action, and counts the guard\'s "already delivered" as sent', async () => {
    const job = await add();
    mockSend.mockResolvedValueOnce({ status: 'SUCCESS' }).mockResolvedValueOnce({ status: 'FAILED' })
      .mockResolvedValueOnce({ status: 'SKIPPED', duplicate: true });
    await processPendingDeliveries();
    expect(sentActions()).toEqual(['Email', 'SMS', 'SMS']);
    expect(await read(job)).toMatchObject({ status: 'COMPLETED', retryCount: 1 });
  });

  it('asks for review when the send throws, because it may have gone out', async () => {
    const job = await add();
    mockSend.mockRejectedValueOnce(new Error('database away'));
    await processPendingDeliveries();
    expect(sentActions()).toEqual(['Email']);
    expect(await read(job)).toMatchObject({ status: 'FAILED', reviewRequired: true });
  });

  it('stops when another worker took the claim over', async () => {
    const job = await add();
    mockSend.mockImplementationOnce(async () => {
      await jobs.updateOne({ _id: job._id }, { $set: { leaseToken: 'other', leaseUntil: new Date(Date.now() + MINUTE) } });
      return { status: 'SUCCESS' };
    });
    await processPendingDeliveries();
    expect(sentActions()).toEqual(['Email']);
    expect(await read(job)).toMatchObject({ status: 'PROCESSING', leaseToken: 'other' });
  });

  it('wakes by itself when a lease runs out, and stop() waits for the job being sent', async () => {
    const job = await add(expired({ leaseUntil: new Date(Date.now() + 1200) }));
    let release;
    const sending = new Promise((resolve) => { mockSend.mockImplementationOnce(() => { resolve(); return new Promise((done) => { release = done; }); }); });
    startPendingDeliveriesWorker(); // change streams are off under jest: only the lease timer can wake it
    await sending;
    const waiting = await add();

    let stopped = false;
    const stopping = stopPendingDeliveriesWorker().then(() => { stopped = true; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stopped).toBe(false);
    release({ status: 'SUCCESS' });
    await stopping;
    expect((await read(job)).status).toBe('COMPLETED');
    expect((await read(waiting)).status).toBe('PENDING'); // no new claim once stopping
  });
});
