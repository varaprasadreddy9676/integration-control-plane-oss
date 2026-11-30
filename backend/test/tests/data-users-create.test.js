'use strict';

/** createUser keeps the fields the users API accepts and returns the document with its _id. */
const mockInsertOne = jest.fn(async () => ({ insertedId: 'id-1' }));
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn(async () => ({ collection: () => ({ insertOne: mockInsertOne }) })), isConnected: () => true }));
jest.mock('../../src/data/helpers', () => ({ useMongo: () => true, fallbackDisabledError: jest.fn() }));
jest.mock('../../src/logger', () => ({ log: jest.fn() }));

const users = require('../../src/data/users');

describe('data.createUser', () => {
  it('persists name, permissions and createdBy and returns _id', async () => {
    const created = await users.createUser({ email: 'A@Example.com', passwordHash: 'h', role: 'ORG_USER', orgId: 7, name: 'Ann', permissions: ['logs:view'], createdBy: 'admin-1' });
    expect(created._id).toBe('id-1');
    const stored = mockInsertOne.mock.calls[0][0];
    expect(stored).toMatchObject({ email: 'a@example.com', name: 'Ann', permissions: ['logs:view'], createdBy: 'admin-1', orgId: 7 });
  });

  it('omits optional fields that were not given', async () => {
    mockInsertOne.mockClear();
    await users.createUser({ email: 'b@example.com', passwordHash: 'h', role: 'ORG_USER', orgId: 7 });
    const stored = mockInsertOne.mock.calls[0][0];
    expect(stored).not.toHaveProperty('name');
    expect(stored).not.toHaveProperty('permissions');
  });
});
