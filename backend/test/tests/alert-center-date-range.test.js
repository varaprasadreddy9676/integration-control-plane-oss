'use strict';

const mockCollection = { countDocuments: jest.fn().mockResolvedValue(0) };
jest.mock('../../src/mongodb', () => ({
  isConnected: jest.fn(() => true),
  getDbSafe: jest.fn(async () => ({ collection: () => mockCollection })),
  toObjectId: jest.fn((value) => value),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const { countAlertCenterLogs } = require('../../src/data/alert-center');

const createdAt = async (filters) => {
  mockCollection.countDocuments.mockClear();
  await countAlertCenterLogs(1, filters);
  return mockCollection.countDocuments.mock.calls[0][0].createdAt;
};

describe('alert center date range', () => {
  it('includes the whole last day when only a date is given', async () => {
    const range = await createdAt({ startDate: '2026-01-01', endDate: '2026-01-31' });
    expect(range.$gte.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(range.$lte.toISOString()).toBe('2026-01-31T23:59:59.999Z');
  });

  it('uses a date with a time as it is', async () => {
    expect((await createdAt({ endDate: '2026-01-31T18:29:59.999Z' })).$lte.toISOString()).toBe('2026-01-31T18:29:59.999Z');
  });
});
