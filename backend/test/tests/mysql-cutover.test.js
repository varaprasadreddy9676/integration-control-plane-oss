'use strict';

// Cut-over: skipping source rows is always deliberate and recorded, never silent.
const mockCollections = {};
function mockCol(name) {
  if (!mockCollections[name]) {
    const docs = [];
    mockCollections[name] = {
      docs,
      findOne: jest.fn(async (q) => docs.find((d) => d.sourceIdentifier === q.sourceIdentifier && d.orgId === q.orgId) || null),
      updateOne: jest.fn(async (q, u, o) => {
        let d = docs.find((x) => x.sourceIdentifier === q.sourceIdentifier && x.orgId === q.orgId);
        if (!d && o && o.upsert) { d = { ...q }; docs.push(d); }
        if (d) Object.assign(d, u.$set || {});
      }),
      insertOne: jest.fn(async (doc) => { docs.push(doc); }),
    };
  }
  return mockCollections[name];
}
jest.mock('../../src/mongodb', () => ({ getDbSafe: async () => ({ collection: (n) => mockCol(n) }) }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/worker-heartbeat', () => ({ registerWorker: jest.fn(), updateHeartbeat: jest.fn(), setWorkerState: jest.fn() }));

const { MysqlEventSource } = require('../../src/adapters/MysqlEventSource');

function adapter({ maxId = 500, count = 120 } = {}) {
  const pool = {
    execute: jest.fn(async (sql) => (sql.includes('MAX(') ? [[{ maxId }]] : [[{ n: count }]])),
    query: jest.fn(),
  };
  return new MysqlEventSource({ orgId: 9, pool, table: 'events', columnMapping: { id: 'id', orgId: 'org_id', eventType: 'event_type', payload: 'payload' } });
}

describe('MySQL source cut-over', () => {
  beforeEach(() => { for (const k of Object.keys(mockCollections)) delete mockCollections[k]; });

  it('start from latest moves the checkpoint and records what was skipped, by whom and why', async () => {
    await mockCol('source_checkpoints').updateOne({ sourceIdentifier: 'events:9', orgId: 9 }, { $set: { lastProcessedId: 380 } }, { upsert: true });
    const record = await adapter({ maxId: 500, count: 120 }).cutoverToLatest({ reason: 'Go-live on the new server', by: 'ops@example.test' });

    expect(record).toEqual(expect.objectContaining({ kind: 'MANUAL', fromId: 380, toId: 500, skippedRows: 120, reason: 'Go-live on the new server', by: 'ops@example.test' }));
    const cp = mockCol('source_checkpoints').docs[0];
    expect(cp.lastProcessedId).toBe(500);
    expect(cp.lastCutover).toEqual(expect.objectContaining({ toId: 500 }));
    expect(mockCol('source_cutovers').docs).toHaveLength(1);
  });

  it('refuses a cut-over without a reason', async () => {
    await expect(adapter().cutoverToLatest({ reason: '  ', by: 'x' })).rejects.toThrow(/reason is required/);
  });

  it('records the first start as a cut-over', async () => {
    const a = adapter({ maxId: 42 });
    await a._getCheckpoint();
    expect(mockCol('source_cutovers').docs[0]).toEqual(expect.objectContaining({ kind: 'FIRST_START', toId: 42, by: 'system' }));
  });

  it('records a source reset (checkpoint ahead of the newest row) loudly', async () => {
    await mockCol('source_checkpoints').updateOne({ sourceIdentifier: 'events:9', orgId: 9 }, { $set: { lastProcessedId: 900 } }, { upsert: true });
    const a = adapter({ maxId: 10 });
    a._fetchRows = jest.fn(async () => []);
    await a._pollCycle(jest.fn());
    expect(mockCol('source_cutovers').docs[0]).toEqual(expect.objectContaining({ kind: 'SOURCE_RESET', fromId: 900, toId: 0 }));
  });
});

describe('cut-over through the manager', () => {
  it('works while the source is not running (for example sending paused)', async () => {
    jest.resetModules();
    jest.doMock('../../src/data/event-sources', () => ({
      getConfigForOrg: jest.fn(async () => ({ type: 'mysql', config: { useSharedPool: true, table: 'events', columnMapping: { id: 'id', orgId: 'org_id', eventType: 'event_type', payload: 'payload' } } })),
      listActiveConfigs: jest.fn(async () => []),
    }));
    jest.doMock('../../src/db', () => ({ getPool: () => ({ execute: async (sql) => (sql.includes('MAX(') ? [[{ maxId: 77 }]] : [[{ n: 3 }]]) }), getPoolVersion: () => 1 }));
    const { getDeliveryWorkerManager } = require('../../src/processor/delivery-worker-manager');
    const record = await getDeliveryWorkerManager().cutoverSourceToLatest(9, { reason: 'Migration go-live', by: 'ops' });
    expect(record).toEqual(expect.objectContaining({ kind: 'MANUAL', toId: 77 }));
  });
});
