'use strict';

/**
 * The best-effort writer: batching, retry-without-loss, a bounded buffer, and the
 * one promise it makes — it never throws into the path that just wrote a
 * delivery to MongoDB and never blocks it.
 */

const { createDeliveryLogWriter } = require('../../src/log-store/clickhouse/writer');

const fakeClient = ({ failTimes = 0, onInsert = null } = {}) => {
  const batches = [];
  let failures = 0;
  return {
    batches,
    async insert(table, rows) {
      if (failures < failTimes) {
        failures += 1;
        throw new Error('ClickHouse is down');
      }
      batches.push({ table, rows });
      if (onInsert) onInsert({ table, rows });
      return rows.length;
    },
  };
};

/** A setInterval stand-in whose ticks the test drives. */
const manualTimers = () => {
  let callback = null;
  return {
    setIntervalFn: (fn) => {
      callback = fn;
      return { unref() {} };
    },
    clearIntervalFn: () => {
      callback = null;
    },
    tick: () => callback && callback(),
  };
};

describe('delivery log writer', () => {
  it('queues a row and flushes it in a batch', async () => {
    const client = fakeClient();
    const writer = createDeliveryLogWriter({ client, batchSize: 10 });

    writer.append({ id: 'a' });
    expect(writer.pending()).toBe(1);
    await writer.flush();

    expect(client.batches).toHaveLength(1);
    expect(client.batches[0]).toMatchObject({ table: 'delivery_logs', rows: [{ id: 'a' }] });
    expect(writer.pending()).toBe(0);
  });

  it('flushes as soon as a batch is full', async () => {
    const client = fakeClient();
    const writer = createDeliveryLogWriter({ client, batchSize: 2 });

    writer.append({ id: 'a' });
    writer.append({ id: 'b' });
    await writer.drain();

    expect(client.batches[0].rows).toHaveLength(2);
  });

  it('flushes on the interval when the batch is not full', async () => {
    const client = fakeClient();
    const timers = manualTimers();
    const writer = createDeliveryLogWriter({ client, batchSize: 100, ...timers });

    writer.append({ id: 'a' });
    expect(client.batches).toHaveLength(0);
    timers.tick();
    await writer.flush();

    expect(client.batches).toHaveLength(1);
  });

  it('keeps the rows when ClickHouse is down, and writes them on the next try', async () => {
    const client = fakeClient({ failTimes: 1 });
    const writer = createDeliveryLogWriter({ client, batchSize: 10 });

    writer.append({ id: 'a' });
    const first = await writer.flush();
    expect(first).toEqual({ written: 0, failed: 1 });
    expect(writer.pending()).toBe(1);

    const second = await writer.flush();
    expect(second).toEqual({ written: 1, failed: 0 });
    expect(writer.pending()).toBe(0);
    expect(writer.stats().failed).toBe(1);
  });

  it('never throws out of append, even when the client is broken', async () => {
    const writer = createDeliveryLogWriter({
      client: {
        async insert() {
          throw new Error('boom');
        },
      },
      batchSize: 1,
    });

    expect(() => writer.append({ id: 'a' })).not.toThrow();
    await writer.drain();
    expect(writer.stats().lastError).toMatch(/boom/);
  });

  it('drops the newest rows once the buffer is full instead of growing forever', () => {
    const client = fakeClient({ failTimes: 99 });
    const writer = createDeliveryLogWriter({ client, batchSize: 1000, maxPending: 2 });

    expect(writer.append({ id: 'a' })).toBe(true);
    expect(writer.append({ id: 'b' })).toBe(true);
    expect(writer.append({ id: 'c' })).toBe(false);
    expect(writer.pending()).toBe(2);
    expect(writer.stats().dropped).toBe(1);
  });

  it('reports what it did through onEvent', async () => {
    const events = [];
    const client = fakeClient();
    const writer = createDeliveryLogWriter({ client, batchSize: 10, onEvent: (event) => events.push(event) });

    writer.append({ id: 'a' });
    await writer.flush();

    expect(events).toEqual(['queued', 'written']);
  });

  it('stops cleanly and flushes what it holds', async () => {
    const client = fakeClient();
    const writer = createDeliveryLogWriter({ client, batchSize: 100 });

    writer.append({ id: 'a' });
    await writer.stop();

    expect(client.batches).toHaveLength(1);
    expect(writer.stats()).toMatchObject({ written: 1, dropped: 0 });
  });
});

describe('writeBatch size budget', () => {
  const { createDeliveryLogWriter } = require('../../src/log-store/clickhouse/writer');
  it('splits a batch by bytes so one insert never carries an enormous body', async () => {
    const sent = [];
    const client = { insert: async (table, rows) => { sent.push(rows.length); } };
    const writer = createDeliveryLogWriter({ client, batchSize: 500, maxInsertBytes: 10000 });
    const rows = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, body: 'x'.repeat(2500) }));

    await writer.writeBatch(rows);

    expect(sent.reduce((a, b) => a + b, 0)).toBe(20);
    expect(sent.length).toBeGreaterThanOrEqual(5);
    expect(Math.max(...sent)).toBeLessThanOrEqual(4);
  });
});
