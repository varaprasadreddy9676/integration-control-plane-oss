'use strict';

const { runInitialBackfillOnce, MARKER_ID } = require('../../src/log-store/initial-backfill');

function fakeDb() {
  const docs = new Map();
  return {
    docs,
    collection: () => ({
      updateOne: async (filter, update, options = {}) => {
        const existing = docs.get(filter._id);
        if (existing && filter.state && existing.state !== filter.state) return { matchedCount: 0, upsertedCount: 0 };
        if (existing && filter.watermark && filter.watermark.$exists === false && existing.watermark) {
          if (options.upsert) throw Object.assign(new Error('duplicate key'), { code: 11000 });
          return { matchedCount: 0, upsertedCount: 0 };
        }
        if (!existing) {
          if (!options.upsert) return { matchedCount: 0, upsertedCount: 0 };
          docs.set(filter._id, { _id: filter._id, ...(update.$setOnInsert || {}), ...(update.$set || {}) });
          return { matchedCount: 0, upsertedCount: 1 };
        }
        if (update.$set) Object.assign(existing, update.$set);
        return { matchedCount: 1, upsertedCount: 0 };
      },
      deleteOne: async (filter) => { if (docs.get(filter._id)?.state === filter.state) docs.delete(filter._id); },
    }),
  };
}

const log = () => {};

describe('ClickHouse initial copy of existing logs', () => {
  it('runs once and records that it is done', async () => {
    const db = fakeDb();
    const backfill = jest.fn(async () => ({ delivery_logs: 3, delivery_attempts: 2 }));
    await expect(runInitialBackfillOnce({ db, backfill, log })).resolves.toEqual({ inserted: { delivery_logs: 3, delivery_attempts: 2 } });
    expect(db.docs.get(MARKER_ID).state).toBe('done');
    // The live copy's lag is measured from here, not from the oldest log ever written.
    expect(db.docs.get('execution_logs').watermark).toBeInstanceOf(Date);
    expect(db.docs.get('delivery_attempts').watermark).toBeInstanceOf(Date);
    await expect(runInitialBackfillOnce({ db, backfill, log })).resolves.toEqual({ skipped: true });
    expect(backfill).toHaveBeenCalledTimes(1);
  });

  it('retries while ClickHouse is still starting, then succeeds', async () => {
    const db = fakeDb();
    const backfill = jest.fn().mockRejectedValueOnce(new Error('connect ECONNREFUSED')).mockResolvedValueOnce({ delivery_logs: 1, delivery_attempts: 0 });
    const result = await runInitialBackfillOnce({ db, backfill, log, attempts: 3, sleep: async () => {} });
    expect(result).toEqual({ inserted: { delivery_logs: 1, delivery_attempts: 0 } });
    expect(backfill).toHaveBeenCalledTimes(2);
    expect(db.docs.get(MARKER_ID).state).toBe('done');
  });

  it('leaves no stuck marker when every attempt fails, so the next start tries again', async () => {
    const db = fakeDb();
    const backfill = jest.fn().mockRejectedValue(new Error('down'));
    await expect(runInitialBackfillOnce({ db, backfill, log, attempts: 2, sleep: async () => {} })).resolves.toEqual({ error: 'gave up for now' });
    expect(db.docs.has(MARKER_ID)).toBe(false);
  });

  it('keeps a bookmark the live copy already set', async () => {
    const db = fakeDb();
    const earlier = new Date('2026-12-01T00:00:00Z');
    db.docs.set('execution_logs', { _id: 'execution_logs', watermark: earlier });
    await runInitialBackfillOnce({ db, backfill: jest.fn(async () => ({})), log });
    expect(db.docs.get('execution_logs').watermark).toBe(earlier);
  });
});
