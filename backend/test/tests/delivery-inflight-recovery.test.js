'use strict';

const { recoverStaleInFlightDeliveries } = require('../../src/processor/delivery-inflight-recovery');

function fakeCollection(rows) {
  return {
    rows,
    find() {
      return { sort() { return this; }, limit() { return this; }, toArray: async () => rows.filter((row) => row.status === 'PENDING' || row.status === 'PROCESSING') };
    },
    async updateOne(filter, update) {
      const row = rows.find((candidate) => String(candidate._id) === String(filter._id));
      if (!row || row.status !== filter.status || (row.deliveryLeaseUntil && row.deliveryLeaseUntil > filter.deliveryLeaseUntil.$lte)) return { matchedCount: 0 };
      Object.assign(row, update.$set);
      return { matchedCount: 1 };
    },
  };
}

describe('stale outbound delivery recovery', () => {
  it('requeues an expired in-flight delivery once and preserves its stable retry identity', async () => {
    const now = new Date('2026-11-30T12:00:00Z');
    const col = fakeCollection([
      { _id: 'stale', status: 'PENDING', direction: 'OUTBOUND', deliveryLeaseUntil: new Date(now - 1), eventId: 'event-1' },
    ]);
    const db = { collection: () => col };
    const result = await recoverStaleInFlightDeliveries(db, { now, staleAfterMs: 60_000 });
    expect(result.recovered).toBe(1);
    expect(col.rows[0]).toMatchObject({ status: 'RETRYING', shouldRetry: true, recoveryReason: expect.stringContaining('lease') });
  });

  it('leaves a delivery with a live lease untouched', async () => {
    const now = new Date('2026-11-30T12:00:00Z');
    const col = fakeCollection([
      { _id: 'live', status: 'PENDING', direction: 'OUTBOUND', deliveryLeaseUntil: new Date(now.getTime() + 30_000), eventId: 'event-2' },
    ]);
    const db = { collection: () => col };
    const result = await recoverStaleInFlightDeliveries(db, { now, staleAfterMs: 60_000 });
    expect(result.recovered).toBe(0);
    expect(col.rows[0].status).toBe('PENDING');
  });
});
