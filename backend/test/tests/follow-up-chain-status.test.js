'use strict';

// A finished follow-up chain only decides the delivery's status when it was sending
// to several destinations. A chain of follow-up steps must leave the status alone:
// it used to mark delivered (and undelivered) messages as skipped.
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn() }));
jest.mock('../../src/data/execution-logs', () => ({ updateExecutionLog: jest.fn() }));
jest.mock('../../src/stages/store', () => ({
  definitions: { getDefinition: jest.fn(async () => ({})), definitionHash: jest.fn(() => 'h') },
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
jest.mock('../../src/stages/schedule', () => ({
  nextJobState: () => ({ set: { state: 'COMPLETED' }, record: { runId: 'r1' } }),
  isExpired: () => false,
  finalState: jest.fn(),
}));

const { executeStage } = require('../../src/stages/executor');
const logs = require('../../src/data/execution-logs');
const { processJob } = require('../../src/stages/job-worker');

const run = (stageId, data) => {
  executeStage.mockResolvedValue({ outcome: 'ok', data, record: { runId: 'r1' } });
  return processJob(
    { _id: 'j1', orgId: 1, deliveryId: 'd1', integrationId: 'i1', stageId, chainStageIds: [stageId], chainStages: [{ id: stageId, name: stageId }] },
    { loadIntegration: async () => ({ id: 'i1', orgId: 1, isActive: true }) }
  );
};

beforeEach(() => logs.updateExecutionLog.mockClear());

it('leaves the delivery status alone when the chain only follows up', async () => {
  await run('delivery_status_check', { deliveryStatus: 'FAILED' });
  expect(logs.updateExecutionLog).not.toHaveBeenCalled();
});

it('still totals a chain that sends to destinations', async () => {
  await run('profile_send', { deliveryStatus: 'SUCCESS' });
  expect(logs.updateExecutionLog.mock.calls[0][1]).toMatchObject({ status: 'SUCCESS' });
});
