'use strict';

// Gateway-owned duplicate protection: the claim rules.
const store = new Map();
function fakeCollection() {
  return {
    insertOne: jest.fn(async (doc) => {
      if (store.has(doc._id)) { const e = new Error('dup'); e.code = 11000; throw e; }
      store.set(doc._id, { ...doc });
    }),
    findOneAndUpdate: jest.fn(async (filter, update) => {
      const doc = store.get(filter._id);
      if (!doc || doc.state !== filter.state || !(doc.leaseUntil <= filter.leaseUntil.$lte)) return null;
      Object.assign(doc, update.$set);
      doc.takeovers = (doc.takeovers || 0) + 1;
      return { ...doc };
    }),
    findOne: jest.fn(async (filter) => (store.has(filter._id) ? { ...store.get(filter._id) } : null)),
    updateOne: jest.fn(async (filter, update) => {
      const doc = store.get(filter._id);
      if (doc && doc.token === filter.token) { Object.assign(doc, update.$set); for (const k of Object.keys(update.$unset || {})) delete doc[k]; }
    }),
    deleteOne: jest.fn(async (filter) => {
      const doc = store.get(filter._id);
      if (doc && doc.token === filter.token && doc.state === filter.state) store.delete(filter._id);
    }),
  };
}
const mockCol = fakeCollection();
jest.mock('../../src/mongodb', () => ({ getDbSafe: async () => ({ collection: () => mockCol }) }));
jest.mock('../../src/logger', () => ({ log: jest.fn() }));

const keys = require('../../src/data/delivery-keys');

describe('delivery keys', () => {
  beforeEach(() => store.clear());

  it('builds a key per org, integration, action and idempotency key', () => {
    expect(keys.buildDeliveryKey({ orgId: 5, integrationId: 'i1', actionIndex: 2, idempotencyKey: 'evt-1' })).toBe('5:i1:2:evt-1');
    expect(keys.buildDeliveryKey({ orgId: 5, integrationId: 'i1', actionIndex: null, idempotencyKey: 'evt-1' })).toBe('5:i1:single:evt-1');
    expect(keys.buildDeliveryKey({ orgId: 5, integrationId: 'i1', idempotencyKey: '' })).toBeNull();
  });

  it('lets exactly one claimer through', async () => {
    const first = await keys.claimDelivery('k');
    const second = await keys.claimDelivery('k');
    expect(first.claimed).toBe(true);
    expect(second).toEqual({ claimed: false, reason: 'IN_PROGRESS' });
  });

  it('blocks every later send once marked SENT, pointing at the original log', async () => {
    const claim = await keys.claimDelivery('k');
    await keys.markDeliverySent('k', claim.token, { logId: 'log-1' });
    expect(await keys.claimDelivery('k')).toEqual({ claimed: false, reason: 'ALREADY_SENT', logId: 'log-1' });
  });

  it('releases on failure so the retry can claim again', async () => {
    const claim = await keys.claimDelivery('k');
    await keys.releaseDelivery('k', claim.token);
    expect((await keys.claimDelivery('k')).claimed).toBe(true);
  });

  it('takes over a claim whose worker crashed (lease expired), not a live one', async () => {
    const t0 = new Date('2026-12-15T10:00:00Z');
    await keys.claimDelivery('k', { leaseMs: 60000, now: t0 });
    expect((await keys.claimDelivery('k', { now: new Date(t0.getTime() + 30000) })).claimed).toBe(false);
    const late = await keys.claimDelivery('k', { now: new Date(t0.getTime() + 61000) });
    expect(late).toEqual(expect.objectContaining({ claimed: true, takenOver: true }));
  });

  it('a release by a stale token does not free someone else\'s claim', async () => {
    const t0 = new Date('2026-12-15T10:00:00Z');
    const old = await keys.claimDelivery('k', { leaseMs: 1000, now: t0 });
    await keys.claimDelivery('k', { now: new Date(t0.getTime() + 5000) }); // takeover
    await keys.releaseDelivery('k', old.token);
    expect(store.get('k').state).toBe('CLAIMED');
  });
});
