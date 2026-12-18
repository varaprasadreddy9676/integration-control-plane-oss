'use strict';

// Issue #15: dead letters, verification (stage) records and scheduled executions carry actionId.
const mockInserted = [];
jest.mock('../../src/mongodb', () => ({
  getDbSafe: async () => ({ collection: () => ({ insertOne: async (doc) => { mockInserted.push(doc); return { insertedId: 'x' }; } }) }),
  toObjectId: (v) => v,
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const { createDLQEntry } = require('../../src/data/dlq');
const { targetOf, stageTargets } = require('../../src/stages/targets');
const { scheduledActionIds } = require('../../src/utils/action-ids');

const failure = (extra = {}) => ({ traceId: 't', orgId: 1, integrationConfigId: 'i', direction: 'OUTBOUND', payload: {}, error: { message: 'x', statusCode: 503 }, ...extra });

describe('dead letters', () => {
  beforeEach(() => { mockInserted.length = 0; });

  it('store actionId from the caller, next to actionIndex', async () => {
    await createDLQEntry(failure({ actionId: 'act_aaaaaaaaaaaa', metadata: { actionIndex: 1 } }));
    expect(mockInserted[0].actionId).toBe('act_aaaaaaaaaaaa');
    expect(mockInserted[0].metadata).toMatchObject({ actionIndex: 1, actionId: 'act_aaaaaaaaaaaa' });
  });

  it('take actionId from metadata when only metadata has it', async () => {
    await createDLQEntry(failure({ metadata: { actionIndex: 0, actionId: 'act_bbbbbbbbbbbb' } }));
    expect(mockInserted[0].actionId).toBe('act_bbbbbbbbbbbb');
  });

  it('store null when the destination has no id yet (old callers)', async () => {
    await createDLQEntry(failure());
    expect(mockInserted[0].actionId).toBeNull();
  });
});

describe('stage targets', () => {
  const integration = { primaryActionId: 'act_pppppppppppp', actions: [{ id: 'act_aaaaaaaaaaaa', name: 'A' }, { id: 'act_bbbbbbbbbbbb', name: 'B' }] };

  it('a destination target knows its id', () => {
    expect(targetOf(integration, 1).actionId).toBe('act_bbbbbbbbbbbb');
    expect(stageTargets(integration).map((t) => t.actionId)).toEqual(['act_aaaaaaaaaaaa', 'act_bbbbbbbbbbbb']);
  });

  it('the single-destination target is the primary id', () => {
    expect(targetOf({ primaryActionId: 'act_pppppppppppp' }, null).actionId).toBe('act_pppppppppppp');
  });
});

describe('verification (stage run) records', () => {
  const { executeStage } = require('../../src/stages/executor');
  const runners = require('../../src/stages/runners');
  const { createRuntimePool } = require('../../src/stages/runtime/pool');
  let pool;
  beforeAll(() => { pool = createRuntimePool({ size: 1, memoryMb: 64, isolation: { required: false } }); });
  afterAll(() => pool.close());

  it('stores actionId and actionIndex from the delivery it checked', async () => {
    const stage = { id: 's1', name: 'Check', hook: 'after_delivery', effect: 'observe', runner: { type: 'script', config: { code: 'return { status: "OK" };' } }, recording: { level: 'full', sensitivePaths: [] }, outputs: [] };
    const out = await executeStage({
      stage,
      scope: { event: {}, delivery: { attempt: 1 }, stages: {}, vars: {} },
      deadline: Date.now() + 5000,
      meta: { orgId: 5, deliveryId: 'd1', integrationId: 'i1', seq: 1, actionId: 'act_aaaaaaaaaaaa', actionIndex: 1 },
      deps: { runners, pool, resolveCredential: async () => null, lookup: async (_o, v) => v },
    });
    expect(out.record).toMatchObject({ actionId: 'act_aaaaaaaaaaaa', actionIndex: 1 });
  });
});

describe('scheduled executions', () => {
  it('lists the ids of the destinations already sent, from the logs written for them', () => {
    const logs = [
      { actionIndex: 0, actionId: 'act_aaaaaaaaaaaa' },
      { actionIndex: 1 },
      { actionIndex: 2, actionId: 'act_cccccccccccc' },
    ];
    expect(scheduledActionIds(logs)).toEqual(['act_aaaaaaaaaaaa', 'act_cccccccccccc']);
  });
});
