'use strict';

// Issue #33: pausing holds events (stored, not dropped), with a cap and a TTL,
// and a cancel that discards with a record.

const mockCollections = {};

const matches = (doc, filter) =>
  Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return cond.some((f) => matches(doc, f));
    const value = doc[key];
    if (cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
      if ('$in' in cond) return cond.$in.includes(value);
      if ('$lte' in cond) return value != null && value <= cond.$lte;
      if ('$lt' in cond) return value != null && value < cond.$lt;
      if ('$exists' in cond) return (value !== undefined) === cond.$exists;
    }
    return value === cond;
  });

const mockFakeCollection = (name) => {
  const rows = (mockCollections[name] = mockCollections[name] || new Map());
  return {
    rows,
    countDocuments: async (filter) => [...rows.values()].filter((d) => matches(d, filter)).length,
    findOne: async (filter) => [...rows.values()].find((d) => matches(d, filter)) || null,
    find: (filter) => {
      let list = [...rows.values()].filter((d) => matches(d, filter));
      const cursor = { sort: () => cursor, limit: (n) => { list = list.slice(0, n); return cursor; }, project: () => cursor, toArray: async () => list };
      return cursor;
    },
    updateOne: async (filter, update, opts = {}) => {
      let doc = [...rows.values()].find((d) => matches(d, filter));
      if (!doc && opts.upsert) {
        doc = { _id: filter._id, ...(update.$setOnInsert || {}) };
        rows.set(doc._id, doc);
        return { upsertedCount: 1, modifiedCount: 0, matchedCount: 0 };
      }
      if (!doc) return { modifiedCount: 0, matchedCount: 0 };
      Object.assign(doc, update.$set || {});
      return { modifiedCount: 1, matchedCount: 1 };
    },
    updateMany: async (filter, update) => {
      let n = 0;
      for (const doc of rows.values()) if (matches(doc, filter)) { Object.assign(doc, update.$set || {}); n += 1; }
      return { modifiedCount: n, matchedCount: n };
    },
    findOneAndUpdate: async (filter, update) => {
      let doc = rows.get(filter._id);
      if (!doc) { doc = { _id: filter._id, sequence: 0, ...(update.$setOnInsert || {}) }; rows.set(doc._id, doc); }
      doc.sequence += update.$inc.sequence;
      return doc;
    },
  };
};

jest.mock('../../src/mongodb', () => ({ getDbSafe: async () => ({ collection: (name) => mockFakeCollection(name) }) }));

const hold = require('../../src/stages/integration-hold');

const integration = { id: 'int-1' };
const event = (n) => ({ id: `evt-${n}`, event_type: n % 2 ? 'ORDER_CREATED' : 'ORDER_UPDATED', payload: { n } });
const HOUR = 3600 * 1000;

describe('integration hold (issue #33)', () => {
  beforeEach(() => {
    for (const key of Object.keys(mockCollections)) delete mockCollections[key];
    delete process.env.HOLD_MAX_EVENTS;
    delete process.env.HOLD_TTL_HOURS;
  });

  it('stores events while held instead of dropping them', async () => {
    const first = await hold.enqueue({ orgId: 1, integration, event: event(1) });
    await hold.enqueue({ orgId: 1, integration, event: event(2) });
    expect(first.stored).toBe(true);
    expect((await hold.summary(1, 'int-1')).waiting).toBe(2);
  });

  it('stores the same event once', async () => {
    await hold.enqueue({ orgId: 1, integration, event: event(1) });
    const again = await hold.enqueue({ orgId: 1, integration, event: event(1) });
    expect(again.stored).toBe(true);
    expect((await hold.summary(1, 'int-1')).waiting).toBe(1);
  });

  it('stops storing at the cap and says why, without dropping what is already held', async () => {
    process.env.HOLD_MAX_EVENTS = '3';
    for (let n = 1; n <= 3; n += 1) await hold.enqueue({ orgId: 1, integration, event: event(n) });
    const over = await hold.enqueue({ orgId: 1, integration, event: event(4) });
    expect(over).toMatchObject({ stored: false, reason: 'HOLD_FULL' });
    const summary = await hold.summary(1, 'int-1');
    expect(summary).toMatchObject({ waiting: 3, cap: 3, full: true });
  });

  it('warns near the cap', async () => {
    process.env.HOLD_MAX_EVENTS = '10';
    for (let n = 1; n <= 7; n += 1) await hold.enqueue({ orgId: 1, integration, event: event(n) });
    expect((await hold.summary(1, 'int-1')).nearCap).toBe(false);
    await hold.enqueue({ orgId: 1, integration, event: event(8) });
    expect((await hold.summary(1, 'int-1')).nearCap).toBe(true);
  });

  it('expires held events after the TTL: they are no longer waiting, and say they expired', async () => {
    process.env.HOLD_TTL_HOURS = '24';
    const start = new Date('2026-12-01T00:00:00Z');
    await hold.enqueue({ orgId: 1, integration, event: event(1), clock: () => start });
    expect((await hold.summary(1, 'int-1', { clock: () => new Date(start.getTime() + 23 * HOUR) })).waiting).toBe(1);
    const later = await hold.summary(1, 'int-1', { clock: () => new Date(start.getTime() + 25 * HOUR) });
    expect(later).toMatchObject({ waiting: 0, ttlHours: 24 });
    const row = [...mockCollections.integration_held_events.values()][0];
    expect(row.state).toBe('EXPIRED');
    expect(row.expiredAt).toBeInstanceOf(Date);
  });

  it('a preview says what cancelling would discard', async () => {
    for (let n = 1; n <= 3; n += 1) await hold.enqueue({ orgId: 1, integration, event: event(n) });
    const preview = await hold.preview(1, 'int-1');
    expect(preview.waiting).toBe(3);
    expect(preview.byEventType).toEqual(expect.arrayContaining([{ eventType: 'ORDER_CREATED', count: 2 }, { eventType: 'ORDER_UPDATED', count: 1 }]));
  });

  it('cancel discards what the preview showed and keeps a record of it', async () => {
    for (let n = 1; n <= 3; n += 1) await hold.enqueue({ orgId: 1, integration, event: event(n) });
    const result = await hold.discard({ orgId: 1, integrationId: 'int-1', actor: 'user-7', expectedCount: 3 });
    expect(result).toMatchObject({ ok: true, cancelled: 3 });
    expect((await hold.summary(1, 'int-1')).waiting).toBe(0);
    const rows = [...mockCollections.integration_held_events.values()];
    expect(rows.every((r) => r.state === 'CANCELLED' && r.cancelledBy === 'user-7' && r.cancelledAt instanceof Date)).toBe(true);
  });

  it('cancel refuses when the held events changed since the preview', async () => {
    await hold.enqueue({ orgId: 1, integration, event: event(1) });
    const result = await hold.discard({ orgId: 1, integrationId: 'int-1', actor: 'u', expectedCount: 5 });
    expect(result).toMatchObject({ ok: false, reason: 'COUNT_CHANGED', waiting: 1 });
    expect((await hold.summary(1, 'int-1')).waiting).toBe(1);
  });

  it('holds are separate per integration and org', async () => {
    await hold.enqueue({ orgId: 1, integration, event: event(1) });
    await hold.enqueue({ orgId: 2, integration, event: event(1) });
    await hold.enqueue({ orgId: 1, integration: { id: 'int-2' }, event: event(1) });
    expect((await hold.summary(1, 'int-1')).waiting).toBe(1);
  });
});
