'use strict';

// Parallel MySQL processing: events may finish out of order, but the source
// checkpoint only ever moves through the contiguous completed prefix, so a
// restart never skips an event that had not finished.
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn() }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/worker-heartbeat', () => ({ registerWorker: jest.fn(), updateHeartbeat: jest.fn(), setWorkerState: jest.fn() }));

const { MysqlEventSource } = require('../../src/adapters/MysqlEventSource');

function makeAdapter(concurrency) {
  const adapter = new MysqlEventSource({
    orgId: 1,
    pool: { query: jest.fn() },
    table: 'events',
    columnMapping: { id: 'id', orgId: 'org_id', eventType: 'event_type', payload: 'payload' },
    concurrency,
  });
  adapter.checkpoints = [];
  adapter._setCheckpoint = jest.fn(async (id) => { adapter.checkpoints.push(String(id)); });
  adapter._getCheckpoint = jest.fn(async () => 0);
  return adapter;
}

const rows = (ids) => ids.map((id) => ({ _id: id, _orgId: 1, _eventType: 'E', _payload: '{}' }));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

describe('MySQL source with concurrency', () => {
  it('caps concurrency between 1 and 20', () => {
    expect(makeAdapter(0).concurrency).toBe(1);
    expect(makeAdapter(5).concurrency).toBe(5);
    expect(makeAdapter(99).concurrency).toBe(20);
  });

  it('does not move the checkpoint past an unfinished earlier event', async () => {
    const adapter = makeAdapter(3);
    adapter._fetchRows = jest.fn(async () => rows([10, 11, 12]));
    const gates = { 10: deferred(), 11: deferred(), 12: deferred() };
    const handler = jest.fn(async (event, ctx) => { await gates[event.id].promise; await ctx.ack(); });

    const cycle = adapter._pollCycle(handler);
    gates[12].resolve();
    gates[11].resolve();
    await new Promise((r) => setImmediate(r));
    expect(adapter.checkpoints).toEqual([]); // 10 still running

    gates[10].resolve();
    await cycle;
    expect(adapter.checkpoints).toEqual(['10', '11', '12']);
  });

  it('a failed earlier event that asks for a retry blocks the checkpoint at it', async () => {
    const adapter = makeAdapter(3);
    adapter._fetchRows = jest.fn(async () => rows([20, 21, 22]));
    const handler = jest.fn(async (event, ctx) => {
      if (event.id === 20) return ctx.retryCurrent(new Error('temporary'));
      return ctx.ack();
    });

    await expect(adapter._pollCycle(handler)).rejects.toThrow('temporary');
    expect(adapter.checkpoints).not.toContain('20');
    expect(adapter.checkpoints).not.toContain('22');
  });

  it('marks events from a concurrent batch so receipt does not move the real checkpoint', async () => {
    const adapter = makeAdapter(2);
    adapter._fetchRows = jest.fn(async () => rows([30, 31]));
    const seen = [];
    await adapter._pollCycle(async (event, ctx) => { seen.push(event.sourceConcurrency); await ctx.ack(); });
    expect(seen).toEqual([2, 2]);
  });

  it('keeps the old one-by-one path when concurrency is 1', async () => {
    const adapter = makeAdapter(1);
    adapter._fetchRows = jest.fn(async () => rows([40, 41]));
    const seen = [];
    await adapter._pollCycle(async (event, ctx) => { seen.push(event.sourceConcurrency); await ctx.ack(); });
    expect(seen).toEqual([undefined, undefined]);
    expect(adapter.checkpoints).toEqual(['40', '41']);
  });
});
