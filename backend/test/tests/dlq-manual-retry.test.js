'use strict';

/**
 * Manual retry and crash recovery of dead letters (data/dlq), against a small in-memory
 * collection that understands the operators those functions use.
 */

let mockRows = [];

const same = (a, b) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
const compare = {
  $lte: (value, arg) => value instanceof Date && value <= arg,
  $lt: (value, arg) => value instanceof Date && value < arg,
  $ne: (value, arg) => !same(value ?? null, arg),
  $in: (value, arg) => arg.includes(value),
  $type: (value, arg) => arg === 'date' && value instanceof Date,
};
const mockMatches = (row, query) =>
  Object.entries(query).every(([key, want]) => {
    if (key === '$or') return want.some((branch) => mockMatches(row, branch));
    const value = row[key];
    if (want && typeof want === 'object' && !(want instanceof Date)) return Object.entries(want).every(([op, arg]) => compare[op](value, arg));
    return want === null ? value == null : same(value, want);
  });
const mockApply = (row, update) => {
  const inc = Object.fromEntries(Object.entries(update.$inc || {}).map(([key, by]) => [key, (row[key] || 0) + by]));
  return { ...row, ...(update.$set || {}), ...inc };
};
const mockUpdate = (query, update, many) => {
  let count = 0;
  mockRows = mockRows.map((row) => {
    if ((!many && count > 0) || !mockMatches(row, query)) return row;
    count += 1;
    return mockApply(row, update);
  });
  return { matchedCount: count, modifiedCount: count };
};
const mockCursor = (rows) => ({
  hint() { return this; },
  sort(spec) {
    const [key] = Object.keys(spec);
    return mockCursor([...rows].sort((a, b) => (a[key] || 0) - (b[key] || 0)));
  },
  limit(count) { return mockCursor(rows.slice(0, count)); },
  next: async () => rows[0] || null,
  toArray: async () => rows,
});
const mockCollection = {
  findOne: async (query) => mockRows.find((row) => mockMatches(row, query)) || null,
  updateOne: async (query, update) => mockUpdate(query, update, false),
  updateMany: async (query, update) => mockUpdate(query, update, true),
  findOneAndUpdate: async (query, update) => {
    const found = mockRows.find((row) => mockMatches(row, query));
    if (!found) return null;
    mockUpdate({ dlqId: found.dlqId }, update, false);
    return mockRows.find((row) => row.dlqId === found.dlqId);
  },
  find: (query) => mockCursor(mockRows.filter((row) => mockMatches(row, query))),
};
jest.mock('../../src/mongodb', () => ({ getDbSafe: async () => ({ collection: () => mockCollection }), toObjectId: (value) => value }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const dlq = require('../../src/data/dlq');

const MINUTE = 60 * 1000;
const ago = (ms) => new Date(Date.now() - ms);
const row = (extra = {}) => ({
  dlqId: 'd1', orgId: 1, status: 'pending', retryCount: 1, maxRetries: 5, retryStrategy: 'exponential',
  nextRetryAt: new Date(Date.now() + 30 * MINUTE), createdAt: ago(MINUTE), updatedAt: ago(MINUTE), ...extra,
});
const only = () => mockRows[0];
const due = async () => (await dlq.getDLQEntriesForRetry()).map((entry) => entry.dlqId);

beforeEach(() => { mockRows = [row()]; });

describe('manual retry', () => {
  it('makes the entry due now, where the worker looks', async () => {
    expect(await due()).toEqual([]);
    const entry = await dlq.manualRetryDLQ('d1', 1, 'user-1');
    expect(entry).toMatchObject({ status: 'pending', nextRetryAt: expect.any(Date) });
    expect(only().status).toBe('pending');
    expect(await due()).toEqual(['d1']);
  });

  it('refuses a second press while queued and while sending, so it is sent once', async () => {
    const presses = await Promise.allSettled([dlq.manualRetryDLQ('d1', 1, 'u'), dlq.manualRetryDLQ('d1', 1, 'u')]);
    expect(presses.filter((press) => press.status === 'fulfilled')).toHaveLength(1);
    await expect(dlq.manualRetryDLQ('d1', 1, 'u')).rejects.toMatchObject({ statusCode: 409 });

    const claims = await Promise.all([dlq.claimDLQEntry('d1', 1), dlq.claimDLQEntry('d1', 1)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    await expect(dlq.manualRetryDLQ('d1', 1, 'u')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('refuses a resolved entry', async () => {
    mockRows = [row({ status: 'resolved' })];
    await expect(dlq.manualRetryDLQ('d1', 1, 'u')).rejects.toThrow('Cannot retry already resolved entry');
  });

  it.each([
    ['budget used up', { status: 'abandoned', retryCount: 5, resolvedAt: ago(MINUTE), resolutionMethod: 'max_retries_exceeded' }],
    ['abandoned with budget left', { status: 'abandoned', retryCount: 1, resolvedAt: ago(MINUTE), resolutionMethod: 'manual_abandon' }],
    ['permanent failure waiting for a person', { nextRetryAt: null, permanentFailure: true, retryCount: 0 }],
  ])('%s: one attempt, then final again', async (_name, extra) => {
    mockRows = [row(extra)];
    await dlq.manualRetryDLQ('d1', 1, 'u');
    expect(only().resolvedAt).toBeNull();
    expect(await dlq.claimDLQEntry('d1', 1)).toMatchObject({ status: 'retrying' });
    await dlq.recordRetryAttempt('d1', 1, 'failed');
    expect(only()).toMatchObject({ status: 'abandoned', resolvedAt: expect.any(Date) });
    await dlq.manualRetryDLQ('d1', 1, 'u');
    expect(only().status).toBe('pending');
  });

  it('keeps the automatic schedule of an entry that still had one', async () => {
    await dlq.manualRetryDLQ('d1', 1, 'u');
    await dlq.claimDLQEntry('d1', 1);
    await dlq.recordRetryAttempt('d1', 1, 'failed');
    expect(only()).toMatchObject({ status: 'pending', retryCount: 2, manualRetryRequestedAt: null });
    expect(only().nextRetryAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('is not swept away by the 7 day limit before it is sent', async () => {
    mockRows = [row({ status: 'abandoned', createdAt: ago(20 * 24 * 60 * MINUTE) })];
    await dlq.manualRetryDLQ('d1', 1, 'u');
    expect(await due()).toEqual(['d1']);
  });

  it('records who resolved it', async () => {
    await dlq.manualRetryDLQ('d1', 1, 'user-1');
    await dlq.claimDLQEntry('d1', 1);
    await dlq.recordRetryAttempt('d1', 1, 'success');
    expect(only()).toMatchObject({ status: 'resolved', resolutionMethod: 'manual_retry', resolvedBy: 'user-1' });
  });
});

describe('entries left in retrying by a stopped process', () => {
  it('never touches an attempt whose lease is still running', async () => {
    mockRows = [row({ status: 'retrying', updatedAt: ago(5 * 60 * MINUTE), retryLeaseUntil: new Date(Date.now() + MINUTE) })];
    expect(await due()).toEqual([]);
    expect(only().status).toBe('retrying');
    expect(await dlq.getNextDLQWakeAt()).toEqual(only().retryLeaseUntil);
  });

  it('returns an expired attempt to pending', async () => {
    mockRows = [row({ status: 'retrying', retryLeaseUntil: ago(MINUTE) })];
    expect(await due()).toEqual(['d1']);
    expect(only()).toMatchObject({ status: 'pending', retryLeaseUntil: null });
  });

  it('uses the age of rows written before leases existed', async () => {
    mockRows = [row({ status: 'retrying', updatedAt: ago(dlq.DLQ_RETRY_LEASE_MS - MINUTE) })];
    expect(await due()).toEqual([]);
    mockRows = [row({ status: 'retrying', updatedAt: ago(dlq.DLQ_RETRY_LEASE_MS + MINUTE) })];
    expect(await due()).toEqual(['d1']);
  });

  it('a parked entry without a retry time does not hide the next due one', async () => {
    const next = new Date(Date.now() + 2 * MINUTE);
    mockRows = [row({ dlqId: 'parked', nextRetryAt: null }), row({ nextRetryAt: next })];
    expect(await dlq.getNextDLQWakeAt()).toEqual(next);
  });
});
