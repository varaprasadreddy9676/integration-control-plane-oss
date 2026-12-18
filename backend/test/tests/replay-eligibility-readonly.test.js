'use strict';

// Issue #18: the policy itself, with its real database reads, never writes.

const mockWrites = [];
const mockWriter = (name) => jest.fn(async () => { mockWrites.push(name); return {}; });
const collection = {
  findOne: jest.fn().mockResolvedValue(null),
  find: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
  insertOne: mockWriter('insertOne'), insertMany: mockWriter('insertMany'), updateOne: mockWriter('updateOne'), updateMany: mockWriter('updateMany'),
  deleteOne: mockWriter('deleteOne'), deleteMany: mockWriter('deleteMany'), replaceOne: mockWriter('replaceOne'), findOneAndUpdate: mockWriter('findOneAndUpdate'),
  bulkWrite: mockWriter('bulkWrite'),
};
collection.findOne.mockImplementation(async (query) => (query && query._id ? { _id: 'int-1', orgId: 1, isActive: true, updatedAt: new Date(), actions: [{ id: 'act_aaaaaaaaaaaa', name: 'A', targetUrl: 'https://a.example.test/x' }] } : null));
const mockDb = { collection: jest.fn().mockReturnValue(collection) };

jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn().mockResolvedValue(mockDb),
  toObjectId: jest.fn((id) => (id ? String(id) : null)),
}));
jest.mock('../../src/config', () => ({ sending: { paused: false } }));
jest.mock('../../src/stages/store', () => ({ state: { getStates: jest.fn().mockResolvedValue([]) } }));

const { replayEligibility } = require('../../src/processor/replay-eligibility');

describe('the policy only reads', () => {
  it('for a delivery log, with the real reads (integration, accepted sibling)', async () => {
    const result = await replayEligibility(1, {
      _id: 'log-1', status: 'FAILED', integrationConfigId: 'int-1', actionId: 'act_aaaaaaaaaaaa', eventId: 'evt-1',
      targetUrl: 'https://a.example.test/x', originalPayload: { a: 1 },
    }, { role: 'ORG_ADMIN' });
    expect(result.verdict).toBe('safe');
    expect(mockDb.collection).toHaveBeenCalled(); // it did read
    expect(mockWrites).toEqual([]);
  });

  it('for a dead letter', async () => {
    await replayEligibility(1, { dlqId: 'dlq_1', status: 'pending', integrationConfigId: 'int-1', actionId: 'act_aaaaaaaaaaaa', payload: { a: 1 } }, { role: 'ORG_ADMIN' }, { permission: 'dlq:retry' });
    expect(mockWrites).toEqual([]);
  });

  it('finds an integration inherited from a parent organization (stored under the parent)', async () => {
    // Mongo filter emulation: the integration is stored under org 10, the delivery belongs to child org 1.
    collection.findOne.mockImplementationOnce(async (query) => (query && query._id && (query.orgId === undefined || query.orgId === 10)
      ? { _id: 'int-1', orgId: 10, isActive: true, updatedAt: new Date(), actions: [{ id: 'act_aaaaaaaaaaaa', name: 'A', targetUrl: 'https://a.example.test/x' }] }
      : null));
    const result = await replayEligibility(1, {
      _id: 'log-3', orgId: 1, status: 'FAILED', integrationConfigId: 'int-1', actionId: 'act_aaaaaaaaaaaa',
      targetUrl: 'https://a.example.test/x', originalPayload: { a: 1 },
    }, { role: 'ORG_ADMIN' });
    expect(result.reasonCodes).not.toContain('INTEGRATION_UNAVAILABLE');
    expect(result.verdict).toBe('safe');
  });

  it('for a blocked delivery', async () => {
    const result = await replayEligibility(1, { _id: 'log-2', status: 'SUCCESS', integrationConfigId: 'int-1' }, { role: 'VIEWER' });
    expect(result.verdict).toBe('blocked');
    expect(mockWrites).toEqual([]);
  });
});
