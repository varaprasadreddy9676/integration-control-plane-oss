'use strict';

jest.mock('../../src/config', () => ({
  eventSource: {},
  security: { demoMode: false },
}));

jest.mock('../../src/data', () => ({
  listOrganizations: jest.fn(async () => []),
}));

jest.mock('../../src/db', () => ({
  getPoolVersion: jest.fn(() => 1),
  getPool: jest.fn(() => null),
}));

jest.mock('../../src/logger', () => ({
  log: jest.fn(),
  logError: jest.fn(),
}));

jest.mock('../../src/processor/event-handler', () => ({
  createEventHandler: jest.fn(() => jest.fn()),
}));

jest.mock('../../src/adapters/MysqlEventSource', () => ({
  MysqlEventSource: jest.fn(),
}));

jest.mock('../../src/adapters/KafkaEventSource', () => ({
  KafkaEventSource: jest.fn(),
}));

jest.mock('../../src/adapters/HttpPushAdapter', () => ({
  HttpPushAdapter: jest.fn(),
}));

jest.mock('../../src/data/event-sources', () => ({
  listActiveConfigs: jest.fn(async () => []),
}));

jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn() }));

jest.mock('../../src/utils/mysql-safety', () => ({
  sanitizePoolConfig: jest.fn((cfg) => cfg),
  sanitizeMysqlSourceConfig: jest.fn((cfg) => cfg),
}));

const { DeliveryWorkerManager } = require('../../src/processor/delivery-worker-manager');
const config = require('../../src/config');
const mongodb = require('../../src/mongodb');

describe('DeliveryWorkerManager demo outbound restrictions', () => {
  it('rejects raw TCP/database event sources in demo mode', () => {
    config.security.demoMode = true;
    try {
      const manager = new DeliveryWorkerManager();
      expect(() => manager._createAdapter(1, 'kafka', {})).toThrow(/disabled in demo mode/);
      expect(() => manager._createAdapter(1, 'mysql', {})).toThrow(/disabled in demo mode/);
    } finally {
      config.security.demoMode = false;
    }
  });
});

describe('DeliveryWorkerManager config change stream', () => {
  it('syncs adapters when an integration source config changes without a refresh timer', async () => {
    const manager = new DeliveryWorkerManager();
    const stream = {
      async *[Symbol.asyncIterator]() { yield { operationType: 'update' }; },
      close: jest.fn(async () => undefined),
    };
    const watch = jest.fn(() => stream);
    mongodb.getDbSafe.mockResolvedValue({ watch });
    manager._syncAdapters = jest.fn(async () => { if (manager._syncAdapters.mock.calls.length === 2) manager.stopping = true; });

    await manager._watchConfigChanges();

    expect(watch).toHaveBeenCalledWith([
      { $match: { 'ns.coll': { $in: ['event_source_configs', 'organizations'] } } },
    ], { fullDocument: 'updateLookup' });
    expect(manager._syncAdapters).toHaveBeenCalledTimes(2);
    expect(stream.close).toHaveBeenCalledTimes(1);
  });
});

describe('DeliveryWorkerManager.getStatus', () => {
  it('returns runtime status for each adapter and does not fail the whole response if one probe errors', async () => {
    const manager = new DeliveryWorkerManager();
    manager.lastSyncStartedAt = new Date('2026-03-11T10:00:00.000Z');
    manager.lastSyncFinishedAt = new Date('2026-03-11T10:00:03.000Z');
    manager.desiredState.set(812, { type: 'mysql', configOrigin: 'explicit' });
    manager.desiredState.set(648, { type: 'kafka', configOrigin: 'explicit' });
    manager.adapterErrors.set(648, {
      orgId: 648,
      sourceType: 'kafka',
      configOrigin: 'explicit',
      stage: 'start',
      errorMessage: 'Broker timeout',
      updatedAt: '2026-03-11T10:00:02.000Z',
    });

    manager.adapters.set(812, {
      sourceType: 'mysql',
      configHash: 'hash-812',
      adapter: {
        getName: () => 'MysqlEventSource[org=812]',
        getRuntimeStatus: jest.fn(async () => ({
          connectionStatus: 'connected',
          lastRowsFetched: 10,
        })),
      },
    });

    manager.adapters.set(648, {
      sourceType: 'kafka',
      configHash: 'hash-648',
      adapter: {
        getName: () => 'KafkaEventSource[org=648]',
        getRuntimeStatus: jest.fn(async () => {
          throw new Error('Broker timeout');
        }),
      },
    });

    const status = await manager.getStatus();

    expect(status.count).toBe(2);
    expect(status.adapters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          orgId: 812,
          sourceType: 'mysql',
          connectionStatus: 'connected',
          lastRowsFetched: 10,
        }),
        expect.objectContaining({
          orgId: 648,
          sourceType: 'kafka',
          connectionStatus: 'error',
          statusError: 'Broker timeout',
        }),
      ])
    );
    expect(status.lastSyncStartedAt).toBe('2026-03-11T10:00:00.000Z');
    expect(status.lastSyncFinishedAt).toBe('2026-03-11T10:00:03.000Z');
    expect(status.desiredConfigs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          orgId: 812,
          sourceType: 'mysql',
          state: 'running',
        }),
        expect.objectContaining({
          orgId: 648,
          sourceType: 'kafka',
          state: 'running',
          error: expect.objectContaining({
            errorMessage: 'Broker timeout',
          }),
        }),
      ])
    );
  });
});
