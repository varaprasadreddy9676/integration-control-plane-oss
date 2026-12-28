'use strict';

// "Check every N seconds until done": an answer that is not final must leave the check waiting for its
// next turn. Every deferred job carries a chain of step ids, even with a single step, and moving along
// that chain used to finish the job after the first answer.
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn() }));
jest.mock('../../src/data/execution-logs', () => ({ updateExecutionLog: jest.fn() }));
jest.mock('../../src/stages/store', () => ({
  definitions: { getDefinition: jest.fn(async () => mockStage), definitionHash: jest.fn(() => 'h') },
  projectRun: jest.fn(),
}));
jest.mock('../../src/stages/store/jobs', () => ({
  commit: jest.fn(async () => ({ committed: true })),
  clearProjection: jest.fn(),
  markChainFinalized: jest.fn(),
}));
jest.mock('../../src/stages/executor', () => ({ executeStage: jest.fn(), executeDeps: jest.fn() }));
jest.mock('../../src/stages/targets', () => ({ findStage: jest.fn(), stageRunsNow: () => true }));
jest.mock('../../src/stages/config', () => ({ normalizeStage: (stage) => ({ timeoutMs: 1000, ...stage }) }));

const mockStage = { id: 'check', name: 'check', hook: 'after_delivery', schedule: { everySeconds: 600, maxAgeSeconds: 86400 } };

const { executeStage } = require('../../src/stages/executor');
const jobs = require('../../src/stages/store/jobs');
const { processJob } = require('../../src/stages/job-worker');

async function committedAfter(result, stageIds = ['check']) {
  jobs.commit.mockClear();
  executeStage.mockResolvedValue({ outcome: 'ok', data: {}, record: { runId: 'r' }, ...result });
  await processJob(
    { _id: 'j', orgId: 1, deliveryId: 'd', integrationId: 'i', stageId: 'check', chainStageIds: stageIds,
      chainStages: stageIds.map((id) => ({ ...mockStage, id })), chainIndex: 0, seq: 1, acceptedAt: new Date() },
    { loadIntegration: async () => ({ id: 'i', orgId: 1, isActive: true }) },
  );
  return jobs.commit.mock.calls[0][1];
}

describe('a repeating check after delivery', () => {
  it('waits for its next turn while the answer is not final', async () => {
    const set = await committedAfter({ status: 'DELIVERED', done: false });
    expect(set).toMatchObject({ state: 'PENDING', seq: 2, checksDone: 1 });
    expect(set.nextRunAt.getTime()).toBeGreaterThan(Date.now() + 500_000);
  });

  it('finishes on a final answer', async () => {
    expect(await committedAfter({ status: 'READ', done: true })).toMatchObject({ state: 'COMPLETED' });
  });

  it('moves to the next step only once the answer is final', async () => {
    expect(await committedAfter({ done: false }, ['check', 'next'])).toMatchObject({ state: 'PENDING', seq: 2 });
    expect((await committedAfter({ done: false }, ['check', 'next'])).chainIndex).toBeUndefined();
    expect(await committedAfter({ done: true }, ['check', 'next'])).toMatchObject({ state: 'PENDING', chainIndex: 1 });
  });
});
