'use strict';

// Read delay: rows newer than sourceReadLagMs are left for the next read, so a
// later id committed first cannot move the checkpoint past an earlier one that
// is still committing.
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn() }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/worker-heartbeat', () => ({ registerWorker: jest.fn(), updateHeartbeat: jest.fn(), setWorkerState: jest.fn() }));

const { MysqlEventSource } = require('../../src/adapters/MysqlEventSource');

function make(extra) {
  const pool = { execute: jest.fn(async () => [[]]), query: jest.fn() };
  const adapter = new MysqlEventSource({
    orgId: 1, pool, table: 'events',
    columnMapping: { id: 'id', orgId: 'org_id', eventType: 'event_type', payload: 'payload', ...(extra.timestamp ? { timestamp: extra.timestamp } : {}) },
    sourceReadLagMs: extra.lag,
  });
  return { adapter, pool };
}

describe('MySQL source read delay', () => {
  it('only reads timestamped rows older than the delay', async () => {
    const { adapter, pool } = make({ lag: 30000, timestamp: 'created_at' });
    const before = Date.now();
    await adapter._fetchRows(100);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toMatch(/created_at <= :availableBefore/);
    expect(params.availableBefore.getTime()).toBeLessThanOrEqual(before - 30000 + 50);
  });

  it('is off by default and without a timestamp column', async () => {
    for (const extra of [{ lag: 0, timestamp: 'created_at' }, { lag: 30000 }]) {
      const { adapter, pool } = make(extra);
      await adapter._fetchRows(100);
      expect(pool.execute.mock.calls[0][0]).not.toMatch(/availableBefore/);
    }
  });

  it('caps the delay at two minutes', () => {
    expect(make({ lag: 999999, timestamp: 'created_at' }).adapter.sourceReadLagMs).toBe(120000);
  });
});
