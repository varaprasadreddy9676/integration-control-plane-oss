'use strict';

/** The dead-letter list names each integration, and its counts use the same filters as its rows. */

const mockCollections = {};
jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => ({ collection: (name) => mockCollections[name] })),
  toObjectId: (id) => id,
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const { listDLQEntries, getDLQStats } = require('../../src/data/dlq');

const cursor = (rows) => {
  const self = { toArray: async () => rows };
  for (const step of ['hint', 'sort', 'skip', 'limit']) self[step] = () => self;
  return self;
};

describe('dead-letter list', () => {
  it('adds the integration name, or null when the integration is gone', async () => {
    const find = jest.fn(() => cursor([{ _id: 'int-1', name: 'Orders to billing' }]));
    mockCollections.integration_configs = { find };
    mockCollections.failed_deliveries = {
      find: () => cursor([
        { dlqId: 'a', integrationConfigId: 'int-1' },
        { dlqId: 'b', integrationConfigId: 'int-1' },
        { dlqId: 'c', integrationConfigId: 'int-gone' },
      ]),
      countDocuments: async () => 3,
    };

    const { entries } = await listDLQEntries(1);

    expect(entries.map((entry) => entry.integrationName)).toEqual(['Orders to billing', 'Orders to billing', null]);
    expect(find).toHaveBeenCalledWith({ _id: { $in: ['int-1', 'int-gone'] } }, { projection: { name: 1 } });
  });

  it('counts only the chosen direction and error', async () => {
    const aggregate = jest.fn(() => cursor([{ statusBreakdown: [{ _id: 'pending', count: 2 }], categoryBreakdown: [], topErrors: [], retryStats: [] }]));
    mockCollections.failed_deliveries = { aggregate };

    const stats = await getDLQStats(1, { direction: 'INBOUND', errorCategory: 'TIMEOUT' });

    expect(aggregate.mock.calls[0][0][0]).toEqual({ $match: { orgId: 1, direction: 'INBOUND', 'error.category': 'TIMEOUT' } });
    expect(stats.statusBreakdown).toEqual({ pending: 2 });
  });

  it('keeps failed sign-ins apart from other refusals, also those stored before they had their own category', async () => {
    const aggregate = jest.fn(() => cursor([{ statusBreakdown: [], categoryBreakdown: [], topErrors: [], retryStats: [] }]));
    mockCollections.failed_deliveries = { aggregate };
    await getDLQStats(1, { errorCategory: 'AUTH_ERROR' });
    await getDLQStats(1, { errorCategory: 'CLIENT_ERROR' });
    expect(aggregate.mock.calls.map(([[{ $match }]]) => $match)).toEqual([
      { orgId: 1, 'error.category': { $in: ['AUTH_ERROR', 'CLIENT_ERROR'] }, 'error.statusCode': { $in: [401, 403] } },
      { orgId: 1, 'error.category': 'CLIENT_ERROR', 'error.statusCode': { $nin: [401, 403] } },
    ]);
  });
});
