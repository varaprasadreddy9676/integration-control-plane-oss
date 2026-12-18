'use strict';

const mockDocs = new Map();
jest.mock('../../src/mongodb', () => ({
  getDbSafe: async () => ({
    collection: () => ({
      insertOne: async (doc) => {
        if (mockDocs.has(doc._id)) throw Object.assign(new Error('dup'), { code: 11000 });
        mockDocs.set(doc._id, { ...doc });
        return {};
      },
      findOne: async ({ _id }) => (mockDocs.has(_id) ? { ...mockDocs.get(_id) } : null),
      updateOne: async ({ _id }, { $set }) => { Object.assign(mockDocs.get(_id), $set); return {}; },
      deleteOne: async ({ _id }) => { mockDocs.delete(_id); return {}; },
    }),
  }),
}));

const { beginReplay, completeReplay, abandonReplay } = require('../../src/data/replay-operations');

describe('replay operations (idempotency)', () => {
  beforeEach(() => mockDocs.clear());

  it('the first request with a key starts; the second gets the first one\'s stored answer', async () => {
    const first = await beginReplay(1, 'log-1', 'key-1');
    expect(first.started).toBe(true);
    expect(first.operationId).toEqual(expect.any(String));
    await completeReplay(1, 'log-1', 'key-1', { status: 200, body: { state: 'completed' } });
    const second = await beginReplay(1, 'log-1', 'key-1');
    expect(second).toMatchObject({ started: false, operationId: first.operationId, state: 'done', response: { status: 200, body: { state: 'completed' } } });
  });

  it('a second request while the first is still sending is told it is running', async () => {
    const first = await beginReplay(1, 'log-1', 'key-1');
    const second = await beginReplay(1, 'log-1', 'key-1');
    expect(second).toMatchObject({ started: false, state: 'running', operationId: first.operationId });
  });

  it('a different key, log or organisation is a different operation', async () => {
    await beginReplay(1, 'log-1', 'key-1');
    expect((await beginReplay(1, 'log-1', 'key-2')).started).toBe(true);
    expect((await beginReplay(1, 'log-2', 'key-1')).started).toBe(true);
    expect((await beginReplay(2, 'log-1', 'key-1')).started).toBe(true);
  });

  it('keeps the answer for 24 hours', async () => {
    const now = new Date('2026-01-01T00:00:00Z');
    await beginReplay(1, 'log-1', 'key-1', { now });
    const stored = [...mockDocs.values()][0];
    expect(stored.expireAt.getTime() - now.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it('a request that never sent anything can be released so the same key can try again', async () => {
    await beginReplay(1, 'log-1', 'key-1');
    await abandonReplay(1, 'log-1', 'key-1');
    expect((await beginReplay(1, 'log-1', 'key-1')).started).toBe(true);
  });

  it('without a key there is nothing to remember', async () => {
    const result = await beginReplay(1, 'log-1', null);
    expect(result).toMatchObject({ started: true, tracked: false });
    expect(mockDocs.size).toBe(0);
  });
});
