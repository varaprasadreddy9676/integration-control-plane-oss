'use strict';

/**
 * The store facade: MongoDB by default, ClickHouse only when asked for, and the
 * Mongo shipper path, which does not run in a delivery writer.
 */

const { initLogsStore, resetLogsStore } = require('../../src/log-store');

const mongoStore = () => ({
  kind: 'mongo',
  trace: jest.fn(async () => ({ delivery: { id: 'log-1' }, attempts: [] })),
  health: jest.fn(async () => []),
  ready: async () => true,
  close: async () => {},
});

const clickhouseStore = () => ({
  kind: 'clickhouse',
  trace: jest.fn(async () => ({ delivery: { id: 'ch' }, attempts: [] })),
  health: jest.fn(async () => [{ integrationId: 'int-1', status: 'ok' }]),
  ready: async () => true,
  close: async () => {},
});

const config = (overrides = {}) => {
  const { store = 'mongo', ...clickhouseOverrides } = overrides;
  return ({
  logs: {
    store,
    clickhouse: {
      url: '',
      database: 'gw',
      table: 'delivery_logs',
      batchSize: 10,
      flushIntervalMs: 1000,
      maxPending: 100,
      enabled: false,
      ...clickhouseOverrides,
    },
  },
  });
};

describe('logs store facade', () => {
  beforeEach(() => resetLogsStore());

  it('is MongoDB by default and answers through it', async () => {
    const mongo = mongoStore();
    const store = initLogsStore({ config: config(), deps: { mongoStore: mongo } });

    expect(store.kind).toBe('mongo');
    await expect(store.trace('log-1', 33)).resolves.toMatchObject({ delivery: { id: 'log-1' } });
    expect(mongo.trace).toHaveBeenCalledWith('log-1', 33);
  });

  it('has no per-delivery ClickHouse append hook when ClickHouse is off', () => {
    const store = initLogsStore({ config: config(), deps: { mongoStore: mongoStore() } });

    expect(store.appendLog).toBeUndefined();
  });

  it('builds the shipper while reads stay on MongoDB when a ClickHouse URL is set', () => {
    const shipper = { start: jest.fn(), stop: jest.fn(), status: () => ({ mode: 'change-stream' }) };
    const store = initLogsStore({
      config: config({ url: 'http://ch:8123', store: 'mongo' }),
      deps: { mongoStore: mongoStore(), clickhouseStore: clickhouseStore(), writer: { stop: jest.fn() }, client: {}, shipper },
    });

    expect(store.kind).toBe('mongo');
    expect(store.shipperEnabled).toBe(true);
  });

  it('has no shipper without a ClickHouse URL', () => {
    const store = initLogsStore({ config: config(), deps: { mongoStore: mongoStore() } });
    expect(store.shipperEnabled).toBe(false);
  });

  it('is ClickHouse only when configured with a URL', async () => {
    const mongo = mongoStore();
    const ch = clickhouseStore();
    const writer = { append: jest.fn(() => true), stop: jest.fn() };
    const store = initLogsStore({
      config: config({ url: 'http://ch:8123', store: 'clickhouse' }),
      deps: { mongoStore: mongo, clickhouseStore: ch, writer, client: { ping: async () => true } },
    });

    expect(store.kind).toBe('clickhouse');
    await expect(store.health(33)).resolves.toEqual([{ integrationId: 'int-1', status: 'ok' }]);

    expect(store.appendLog).toBeUndefined();
    expect(writer.append).not.toHaveBeenCalled();
  });

  it('falls back to Mongo reads while ClickHouse is unavailable and returns to ClickHouse when healthy', async () => {
    const mongo = mongoStore();
    const ch = clickhouseStore();
    let available = false;
    const store = initLogsStore({
      config: config({ url: 'http://ch:8123', store: 'clickhouse' }),
      deps: { mongoStore: mongo, clickhouseStore: ch, client: { ping: async () => available } },
    });

    await expect(store.trace('log-1', 33)).resolves.toMatchObject({ delivery: { id: 'log-1' } });
    expect(mongo.trace).toHaveBeenCalledTimes(1);
    available = true;
    await expect(store.trace('log-1', 33)).resolves.toMatchObject({ delivery: { id: 'ch' } });
    expect(ch.trace).toHaveBeenCalledTimes(1);
  });

  it('fails startup when ClickHouse is selected but has no URL', () => {
    expect(() => initLogsStore({
      config: config({ store: 'clickhouse', url: '' }),
      deps: { mongoStore: mongoStore(), clickhouseStore: clickhouseStore() },
    })).toThrow(/requires CLICKHOUSE_URL/);
  });

  it('never lets a bad log row reach the caller', () => {
    const writer = {
      append: () => {
        throw new Error('boom');
      },
      stop: jest.fn(),
    };
    const store = initLogsStore({
      config: config({ url: 'http://ch:8123', store: 'clickhouse' }),
      deps: { mongoStore: mongoStore(), clickhouseStore: clickhouseStore(), writer },
    });

    expect(store.appendLog).toBeUndefined();
  });

  it('runs the schema once per call and reports failure instead of throwing', async () => {
    const commands = [];
    const client = {
      command: async (sql) => {
        commands.push(sql);
      },
      insert: async () => 1,
      query: async () => [],
      ping: async () => true,
    };
    const store = initLogsStore({
      config: config({ url: 'http://ch:8123', store: 'clickhouse' }),
      deps: { mongoStore: mongoStore(), client, writer: { append: jest.fn(), stop: jest.fn() }, clickhouseStore: clickhouseStore() },
    });

    await expect(store.ensureSchema()).resolves.toEqual({ ok: true });
    expect(commands[0]).toMatch(/CREATE DATABASE IF NOT EXISTS gw/);
    expect(commands[1]).toMatch(/CREATE TABLE IF NOT EXISTS gw\.delivery_logs/);
  });

  it('reports a schema failure without throwing', async () => {
    const client = {
      command: async () => {
        throw new Error('no server');
      },
      insert: async () => 1,
      query: async () => [],
      ping: async () => false,
    };
    const store = initLogsStore({
      config: config({ url: 'http://ch:8123', store: 'clickhouse' }),
      deps: { mongoStore: mongoStore(), client, writer: { append: jest.fn(), stop: jest.fn() }, clickhouseStore: clickhouseStore() },
    });

    await expect(store.ensureSchema()).resolves.toMatchObject({ ok: false, error: 'no server' });
  });
});
