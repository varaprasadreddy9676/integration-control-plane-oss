'use strict';

const mockAggregate = jest.fn((pipeline) => ({
  toArray: async () => {
    if (pipeline.some((stage) => stage.$group?.destinationDeliveries)) {
      return [{ _id: null, messages: 1, destinationDeliveries: 2, attempts: 3 }];
    }
    if (pipeline.some((stage) => stage.$group?._id?.$floor)) {
      return [{ _id: 0, total: 3, success: 2, failed: 1, skipped: 0, pending: 0 }];
    }
    return [{ _id: null, total: 3, success: 2, failed: 1, skipped: 0, pending: 0 }];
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

describe('delivery log stats trend', () => {
  it('returns 24 real steps for the same bounded query as the totals', async () => {
    const { getLogStatsSummary } = require('../../src/data/logs');

    const stats = await getLogStatsSummary(7, {
      startDate: '2026-12-28T00:00:00.000Z',
      endDate: '2026-12-29T00:00:00.000Z',
    });

    expect(stats).toMatchObject({ total: 3, success: 2, failed: 1 });
    expect(stats.trend).toHaveLength(24);
    expect(stats.trend[0]).toMatchObject({ total: 3, success: 2, failed: 1, skipped: 0, pending: 0 });
    expect(mockAggregate).toHaveBeenCalledTimes(3);
  });
});
