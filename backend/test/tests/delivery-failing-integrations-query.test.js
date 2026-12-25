'use strict';

/**
 * The query behind the delivery-failure watcher: active outbound integrations
 * currently failing, plus any with an open alert (so the watcher can see it
 * stopped failing — an alerted id simply absent means deactivated/deleted).
 */

const mockDocs = [];
const mockCollection = {
  find: jest.fn(() => ({ toArray: async () => mockDocs })),
};
const mockDb = { collection: jest.fn(() => mockCollection) };

jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => mockDb),
  isConnected: jest.fn(() => true),
  toObjectId: jest.fn((id) => `object:${id}`),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/utils/index-hints', () => ({ applyCursorHint: (cursor) => cursor }));

const { listFailingOrAlertedIntegrations } = require('../../src/data/delivery');

describe('listFailingOrAlertedIntegrations', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDocs.length = 0;
  });

  it('queries active outbound integrations that are failing or alerted', async () => {
    mockDocs.push({
      _id: { toString: () => 'int-1' },
      name: 'Northwind - Appointment Confirmation',
      orgId: 812,
      failuresInARow: 12,
      failingSince: null,
      lastFailureMessage: 'Auth error: 401',
    });

    const result = await listFailingOrAlertedIntegrations(['int-2']);

    expect(mockCollection.find).toHaveBeenCalledWith(
      {
        direction: 'OUTBOUND',
        isActive: true,
        $or: [{ failuresInARow: { $gt: 0 } }, { _id: { $in: ['object:int-2'] } }],
      },
      expect.objectContaining({ projection: expect.any(Object) })
    );
    expect(result).toEqual([
      { id: 'int-1', orgId: 812, name: 'Northwind - Appointment Confirmation', failuresInARow: 12, failingSince: null, lastFailureMessage: 'Auth error: 401' },
    ]);
  });

  it('omits the id clause entirely when no alert is open', async () => {
    await listFailingOrAlertedIntegrations([]);
    const [filter] = mockCollection.find.mock.calls[0];
    expect(filter.$or).toEqual([{ failuresInARow: { $gt: 0 } }]);
  });

  // An empty answer would look like "nothing is failing" and close every open alert.
  it('throws when Mongo is unreachable', async () => {
    mockCollection.find.mockImplementationOnce(() => {
      throw new Error('connection lost');
    });
    await expect(listFailingOrAlertedIntegrations([])).rejects.toThrow();
  });

  it('throws when Mongo is not connected (matches every other data/ function\'s fallback)', async () => {
    require('../../src/mongodb').isConnected.mockReturnValueOnce(false);
    await expect(listFailingOrAlertedIntegrations([])).rejects.toThrow();
    expect(mockCollection.find).not.toHaveBeenCalled();
  });
});
