'use strict';

// Issue #19: a finished follow-up check is the recipient layer of the delivery.

const mockUpdateOne = jest.fn().mockResolvedValue({});
jest.mock('../../src/mongodb', () => ({
  toObjectId: (id) => (id ? String(id) : null),
  getDbSafe: jest.fn().mockResolvedValue({ collection: () => ({ updateOne: (...args) => mockUpdateOne(...args) }) }),
}));

const { markLog } = require('../../src/data/delivery-follow-ups');
const set = () => mockUpdateOne.mock.calls.at(-1)[1].$set;

describe('follow-up write-back sets recipientOutcome', () => {
  beforeEach(() => mockUpdateOne.mockClear());

  it('a finished check that confirmed delivery: confirmed', async () => {
    await markLog(1, 'log-1', { status: 'DELIVERED', done: true });
    expect(set()).toMatchObject({ recipientOutcome: 'confirmed' });
  });
  it('a finished check that found it not delivered: not_confirmed', async () => {
    await markLog(1, 'log-1', { status: 'EXPIRED', done: true });
    expect(set()).toMatchObject({ recipientOutcome: 'not_confirmed' });
  });
  it('follow-up switched off or unavailable: unavailable', async () => {
    await markLog(1, 'log-1', { status: 'NOT_TRACKED', done: true });
    expect(set()).toMatchObject({ recipientOutcome: 'unavailable' });
  });
  it('a check still running says nothing about the recipient', async () => {
    await markLog(1, 'log-1', { status: 'PENDING', done: false });
    expect(set()).not.toHaveProperty('recipientOutcome');
  });
});
