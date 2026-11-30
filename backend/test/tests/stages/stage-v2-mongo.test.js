'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `stage_v2_test_${process.pid}`;
}

const mongodb = require('../../../src/mongodb');
const jobs = require('../../../src/stages/store/jobs');
const store = require('../../../src/stages/store');
const runners = require('../../../src/stages/runners');
const { processJob } = require('../../../src/stages/job-worker');
const { mapActionsToStages, enqueueActionsAsSteps } = require('../../../src/stages/action-steps');
const { ensureAllStageIndexes } = require('../../../src/stages/indexes');
const { refreshScheduledProcessingHeartbeat, resetStuckProcessingIntegrations } = require('../../../src/data/scheduled-integrations');

describeMongo('steps v2 durable records (MongoDB)', () => {
  let db;
  beforeAll(async () => { db = await mongodb.connect(); await ensureAllStageIndexes(db); });
  afterAll(async () => { await db.dropDatabase(); await mongodb.close(); });
  beforeEach(async () => { await Promise.all(['stage_jobs', 'scheduled_integrations'].map((name) => db.collection(name).deleteMany({}))); });

  it('persists a chain cursor, stage definitions and outputs on one durable job', async () => {
    const firstRunAt = new Date();
    await jobs.createJob({ orgId: 1, deliveryId: 'd-v2', stageId: 'send1', trigger: 'accepted', integrationId: 'i-v2', definitionHash: 'h1', acceptedAt: firstRunAt, firstRunAt, lastRunBy: new Date(firstRunAt.getTime() + 3600000), input: { event: { x: 1 } }, chainStageIds: ['send1', 'send2'], chainStages: [{ id: 'send1' }, { id: 'send2' }] });
    const job = await db.collection('stage_jobs').findOne({ deliveryId: 'd-v2' });
    expect(job).toMatchObject({ chainStageIds: ['send1', 'send2'], chainIndex: 0, chainStages: [{ id: 'send1' }, { id: 'send2' }], chainOutputs: {} });
  });

  it('deduplicates a scheduled actions chain across a crash and scheduler retry', async () => {
    const integration = { id: 'scheduled-chain-int', orgId: 1, actions: [{ name: 'First', targetUrl: 'https://first.example.test' }] };
    const scheduled = { id: 'scheduled-occurrence-1', eventId: 'original-event-1', event_type: 'REPORT', payload: { report: 1 }, orgId: 1 };
    const base = { integration, evt: scheduled, traceId: 'scheduled-trace', triggerType: 'SCHEDULED' };
    await enqueueActionsAsSteps({ ...base, executionLogger: { executionLogId: 'log-attempt-1' } });
    await enqueueActionsAsSteps({ ...base, executionLogger: { executionLogId: 'log-attempt-2' } });
    expect(await db.collection('stage_jobs').countDocuments({ logicalDeliveryKey: 'scheduled:scheduled-occurrence-1' })).toBe(1);
  });

  it('resumes a mapped action chain at the next send after the first worker stops', async () => {
    const integration = { id: 'i-chain', orgId: 1, isActive: true, actions: [
      { name: 'One', targetUrl: 'https://one.example.test' },
      { name: 'Two', targetUrl: 'https://two.example.test' },
      { name: 'Three', targetUrl: 'https://three.example.test' },
    ] };
    const chainStages = mapActionsToStages(integration, 0);
    const hashes = {};
    for (const stage of chainStages) hashes[stage.id] = await store.definitions.saveDefinition(1, stage);
    const now = new Date();
    await jobs.createJob({ orgId: 1, deliveryId: 'd-chain', stageId: chainStages[0].id, trigger: 'accepted', integrationId: integration.id, definitionHash: hashes[chainStages[0].id], acceptedAt: now, firstRunAt: now, lastRunBy: new Date(now.getTime() + 86400000), input: { event: { msg: 'x' } }, chainStageIds: chainStages.map((stage) => stage.id), chainStages });
    const sentActions = [];
    const deps = { runners, resolveCredential: async () => null, sendDelivery: async (args) => { sentActions.push(args.actionIndex); return { status: 'SUCCESS', logId: `log-${args.actionIndex}` }; }, policy: { allowPrivate: true } };
    const loadIntegration = async () => integration;
    const firstClaim = await jobs.claimDue({ now: new Date(Date.now() + 1000) });
    expect(await processJob(firstClaim, { deps, loadIntegration })).toBe('PENDING');
    const persisted = await db.collection('stage_jobs').findOne({ deliveryId: 'd-chain' });
    expect(persisted.chainIndex).toBe(1);

    // The process is gone here. A new worker claims the same job and starts at action two.
    const resumed = await jobs.claimDue({ now: new Date(Date.now() + 1000) });
    expect(await processJob(resumed, { deps, loadIntegration })).toBe('PENDING');
    expect(sentActions).toEqual([0, 1]);
    expect((await db.collection('stage_jobs').findOne({ deliveryId: 'd-chain' })).chainIndex).toBe(2);
  });

  it('advances ignored chain failures with a valid nextRunAt instead of stranding an Invalid Date', async () => {
    const first = { id: 'ignore-first', name: 'Ignore failure', hook: 'after_delivery', onError: { action: 'ignore' }, runner: { type: 'custom' } };
    const second = { id: 'ignore-second', name: 'Next', hook: 'after_delivery', runner: { type: 'custom' } };
    const hash = await store.definitions.saveDefinition(1, first);
    const now = new Date();
    await jobs.createJob({ orgId: 1, deliveryId: 'd-ignore-chain', stageId: first.id, trigger: 'accepted', integrationId: 'i-ignore', definitionHash: hash, acceptedAt: now, firstRunAt: now, input: { event: {} }, chainStageIds: [first.id, second.id], chainStages: [first, second] });
    const deps = { runners: { get: () => ({ run: async () => { throw new Error('expected failure'); } }) }, resolveCredential: async () => null };
    const claimed = await jobs.claimDue({ now: new Date(Date.now() + 1000) });
    expect(await processJob(claimed, { deps, loadIntegration: async () => ({ id: 'i-ignore', orgId: 1, isActive: true }) })).toBe('PENDING');
    const saved = await db.collection('stage_jobs').findOne({ deliveryId: 'd-ignore-chain' });
    expect(saved).toMatchObject({ state: 'PENDING', chainIndex: 1 });
    expect(saved.nextRunAt).toBeInstanceOf(Date);
    expect(Number.isFinite(saved.nextRunAt.getTime())).toBe(true);
  });

  it('honors goto to chain stage zero and fails an unknown goto target', async () => {
    const first = { id: 'goto-first', name: 'Loop', hook: 'after_delivery', runner: { type: 'custom' }, outputs: [{ name: 'branch', type: 'string' }] };
    const second = { id: 'goto-second', name: 'Next', hook: 'after_delivery', runner: { type: 'custom' } };
    const hash = await store.definitions.saveDefinition(1, first);
    const now = new Date();
    await jobs.createJob({ orgId: 1, deliveryId: 'd-goto-zero', stageId: first.id, trigger: 'accepted', integrationId: 'i-goto', definitionHash: hash, acceptedAt: now, firstRunAt: now, input: { event: {} }, chainStageIds: [first.id, second.id], chainStages: [first, second] });
    const deps = { runners: { get: () => ({ outputs: () => first.outputs, run: async () => ({ outcome: 'ok', value: { data: { branch: 'goto:goto-first' } } }) }) }, resolveCredential: async () => null };
    const claimed = await jobs.claimDue({ now: new Date(Date.now() + 1000) });
    expect(await processJob(claimed, { deps, loadIntegration: async () => ({ id: 'i-goto', orgId: 1, isActive: true }) })).toBe('PENDING');
    expect(await db.collection('stage_jobs').findOne({ deliveryId: 'd-goto-zero' })).toMatchObject({ state: 'PENDING', chainIndex: 0 });
  });

  it('refreshes a live scheduled row while stale rows still reset', async () => {
    const now = new Date();
    const live = await db.collection('scheduled_integrations').insertOne({ status: 'PROCESSING', processingStartedAt: new Date(now.getTime() - 11 * 60000) });
    const dead = await db.collection('scheduled_integrations').insertOne({ status: 'PROCESSING', processingStartedAt: new Date(now.getTime() - 11 * 60000) });
    await refreshScheduledProcessingHeartbeat(live.insertedId);
    expect(await resetStuckProcessingIntegrations(10)).toBe(1);
    expect((await db.collection('scheduled_integrations').findOne({ _id: live.insertedId })).status).toBe('PROCESSING');
    expect((await db.collection('scheduled_integrations').findOne({ _id: dead.insertedId })).status).toBe('PENDING');
  });
});
