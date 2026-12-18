'use strict';

// Issue #20: one event → two destinations → one retry is 1 message, 2 destination deliveries and
// 3 attempts on every surface: the logs stats, and the dashboard overview.

const { countUnits } = require('../../src/utils/log-filter-contract');

const fanOut = [
  { _id: 'a', messageId: 'evt-1', attemptCount: 1, status: 'SUCCESS' },
  { _id: 'b', messageId: 'evt-1', attemptCount: 2, status: 'SUCCESS' },
];
const expected = countUnits(fanOut); // { messages: 1, destinationDeliveries: 2, attempts: 3 }
const unitRow = { _id: null, ...expected };

const mockAggregate = jest.fn((pipeline) => ({
  toArray: async () => {
    const isUnitCount = pipeline.some((stage) => stage.$group && stage.$group.destinationDeliveries);
    if (isUnitCount) return [unitRow];
    return [{ _id: null, total: 2, success: 2, failed: 0, skipped: 0, pending: 0 }];
  },
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/mongodb', () => ({
  ObjectId: class {},
  getDbSafe: jest.fn(async () => ({ collection: () => ({ aggregate: mockAggregate }) })),
  toObjectId: jest.fn(() => null),
}));
jest.mock('../../src/data/helpers', () => ({
  useMongo: jest.fn(() => true),
  normalizeOrgId: jest.fn((orgId) => Number(orgId)),
  buildOrgScopeQuery: jest.fn((orgId) => ({ orgId })),
  addOrgScope: jest.fn((query, orgId) => ({ ...query, orgId: Number(orgId) })),
  fallbackDisabledError: jest.fn(),
  mapLogFromMongo: jest.fn((value) => value),
  mapIntegrationFromMongo: jest.fn((value) => value),
}));

describe('logs stats', () => {
  it('quote the three counts and say what the headline total is', async () => {
    const { getLogStatsSummary } = require('../../src/data/logs');
    const stats = await getLogStatsSummary(7, { startDate: '2026-12-01' });
    expect(stats.counts).toEqual({ messages: 1, destinationDeliveries: 2, attempts: 3 });
    expect(stats.unit).toBe('destination_deliveries');
    expect(stats.total).toBe(2);
  });

  it('grouped by message, the headline total is in messages', async () => {
    const { getLogStatsSummary } = require('../../src/data/logs');
    const stats = await getLogStatsSummary(7, { startDate: '2026-12-02', groupBy: 'message' });
    expect(stats.unit).toBe('messages');
    expect(stats.counts.messages).toBe(1);
  });
});
