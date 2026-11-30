'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `stage_version_test_${process.pid}`;
}
const { resolveIntegrationVersion } = require('../../../src/stages/job-worker');

describe('integration version pinning', () => {
  const current = { id: 'i-1', orgId: 1, isActive: true, targetUrl: 'https://new.example', stages: [{ id: 'step', runner: { type: 'send', config: { url: 'https://new.example' } } }] };

  it('uses the captured snapshot for pinned pending work while preserving live activation', async () => {
    const result = await resolveIntegrationVersion(
      { orgId: 1, integrationId: 'i-1', integrationVersionMode: 'pinned', integrationRevision: 4 },
      current,
      async () => ({ snapshot: { targetUrl: 'https://old.example', stages: [{ id: 'step', runner: { type: 'send', config: { url: 'https://old.example' } } }], isActive: false } })
    );
    expect(result.integration.targetUrl).toBe('https://old.example');
    expect(result.integration.stages[0].runner.config.url).toBe('https://old.example');
    expect(result.integration.isActive).toBe(true);
  });

  it('uses live config in latest mode and fails closed if a pinned revision is missing', async () => {
    expect((await resolveIntegrationVersion({ integrationVersionMode: 'latest' }, current)).integration).toBe(current);
    expect((await resolveIntegrationVersion({ orgId: 1, integrationId: 'i-1', integrationVersionMode: 'pinned', integrationRevision: 4 }, current, async () => null)).missingRevision).toBe(true);
  });

  describeMongo('pending stage rows (MongoDB)', () => {
    let mongodb;
    let db;
    beforeAll(async () => {
      mongodb = require('../../../src/mongodb');
      db = await mongodb.connect();
      await require('../../../src/stages/indexes').ensureAllStageIndexes(db);
    });
    afterAll(async () => { await db.dropDatabase(); await mongodb.close(); });
    beforeEach(async () => { await Promise.all(['stage_jobs', 'stage_definitions', 'stage_runs', 'stage_state', 'integration_revisions'].map((name) => db.collection(name).deleteMany({}))); });

    it('runs the captured URL for pinned work and the edited step for latest work', async () => {
      const { definitions } = require('../../../src/stages/store');
      const jobs = require('../../../src/stages/store/jobs');
      const { processJob } = require('../../../src/stages/job-worker');
      const runners = require('../../../src/stages/runners');
      const { ObjectId } = require('mongodb');
      const integrationObjectId = new ObjectId();
      const oldStage = { id: 'send', name: 'send', hook: 'after_delivery', runner: { type: 'send', config: { target: { url: 'https://old.example.test', method: 'POST', body: {} } } }, timeoutMs: 5000 };
      const newStage = { ...oldStage, runner: { type: 'send', config: { target: { url: 'https://new.example.test', method: 'POST', body: {} } } } };
      const oldHash = await definitions.saveDefinition(1, oldStage);
      const latestIntegration = { _id: integrationObjectId, id: String(integrationObjectId), orgId: 1, isActive: true, targetUrl: 'https://new.example.test', stages: [newStage] };
      await db.collection('integration_revisions').insertOne({ orgId: 1, integrationId: integrationObjectId, revision: 1, snapshot: { targetUrl: 'https://old.example.test', isActive: true, stages: [oldStage] } });
      const now = new Date();
      for (const [mode, deliveryId] of [['pinned', 'pinned-row'], ['latest', 'latest-row']]) {
        await jobs.createJob({ orgId: 1, deliveryId, stageId: 'send', trigger: 'accepted', integrationId: String(integrationObjectId), integrationRevision: 1, integrationVersionMode: mode, definitionHash: oldHash, acceptedAt: now, firstRunAt: now, lastRunBy: new Date(now.getTime() + 86400000), input: { event: {} } });
      }
      const urls = [];
      const deps = { runners, resolveCredential: async () => null, sendDelivery: async ({ url }) => { urls.push(url); return { status: 'SUCCESS', logId: 'ok' }; }, policy: { allowPrivate: true } };
      for (let index = 0; index < 2; index += 1) {
        const claim = await jobs.claimDue({ now: new Date(now.getTime() + 1) });
        expect(await processJob(claim, { deps, loadIntegration: async () => latestIntegration })).toBe('COMPLETED');
      }
      expect(urls.sort()).toEqual(['https://new.example.test', 'https://old.example.test']);
    });
  });
});
