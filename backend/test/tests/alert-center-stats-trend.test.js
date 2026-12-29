'use strict';

const mockAggregate = jest.fn((pipeline) => ({
  toArray: async () => pipeline.some((stage) => stage.$group?._id?.$floor)
    ? [{ _id: 0, total: 4, sent: 2, failed: 1, skipped: 1 }]
    : [{ _id: null, total: 4, sent: 2, failed: 1, skipped: 1 }],
}));

jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/mongodb', () => ({
  isConnected: jest.fn(() => true),
  getDbSafe: jest.fn(async () => ({ collection: () => ({ aggregate: mockAggregate }) })),
}));
jest.mock('../../src/data/helpers', () => ({
  useMongo: jest.fn(() => true),
  normalizeOrgId: jest.fn((orgId) => Number(orgId)),
  buildOrgScopeQuery: jest.fn((orgId) => ({ orgId })),
  fallbackDisabledError: jest.fn(),
  mapAlertCenterLog: jest.fn((value) => value),
}));

describe('alert center stats trend', () => {
  it('returns 24 real steps when the totals have a bounded date range', async () => {
    const { getAlertCenterStatsSummary } = require('../../src/data/alert-center');

    const stats = await getAlertCenterStatsSummary(7, {
      startDate: '2026-12-28T00:00:00.000Z',
      endDate: '2026-12-29T00:00:00.000Z',
    });

    expect(stats).toMatchObject({ total: 4, sent: 2, failed: 1, skipped: 1 });
    expect(stats.trend).toHaveLength(24);
    expect(stats.trend[0]).toMatchObject({ total: 4, sent: 2, failed: 1, skipped: 1 });
    expect(mockAggregate).toHaveBeenCalledTimes(2);
  });
});
