'use strict';

const mockCollection = {
  updateMany: jest.fn(async () => ({ modifiedCount: 0 })),
  deleteMany: jest.fn(async () => ({ deletedCount: 0 })),
};

jest.mock('../../src/mongodb', () => ({
  isConnected: jest.fn(() => true),
  getDbSafe: jest.fn(async () => ({ collection: jest.fn(() => mockCollection) })),
  getDb: jest.fn(async () => ({ collection: jest.fn(() => mockCollection) })),
  toObjectId: jest.fn(),
  ObjectId: jest.fn(),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const delivery = require('../../src/data/delivery');
const executionLogs = require('../../src/data/execution-logs');

describe('tenant cleanup functions', () => {
  beforeEach(() => jest.clearAllMocks());

  it('requires an organization before updating stuck retry logs', async () => {
    await expect(delivery.cleanupStuckRetryingLogs()).rejects.toThrow(/orgId is required/i);
    expect(mockCollection.updateMany).not.toHaveBeenCalled();
  });

  it('restricts stuck retry updates to the selected organization', async () => {
    await delivery.cleanupStuckRetryingLogs(33, 4);
    expect(mockCollection.updateMany.mock.calls[0][0].orgId).toBe(33);
  });

  it('requires an organization before deleting old execution logs', async () => {
    await expect(executionLogs.deleteOldExecutionLogs()).rejects.toThrow(/orgId is required/i);
    expect(mockCollection.deleteMany).not.toHaveBeenCalled();
  });

  it('restricts execution log deletion to the selected organization', async () => {
    await executionLogs.deleteOldExecutionLogs(84, 30);
    expect(mockCollection.deleteMany.mock.calls[0][0].orgId).toBe(84);
  });
});
