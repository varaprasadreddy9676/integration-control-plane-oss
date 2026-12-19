'use strict';

// Issue #38: saved views reproduce the live filters, and never leak across organizations or users.

const mockRows = new Map();
const mockMatches = (doc, filter) =>
  Object.entries(filter).every(([key, cond]) => (key === '$or' ? cond.some((f) => mockMatches(doc, f)) : doc[key] === cond));
const mockCollection = {
  find: (filter) => {
    let list = [...mockRows.values()].filter((d) => mockMatches(d, filter));
    const cursor = { sort: () => { list = list.sort((a, b) => a.name.localeCompare(b.name)); return cursor; }, toArray: async () => list };
    return cursor;
  },
  findOne: async (filter) => [...mockRows.values()].find((d) => mockMatches(d, filter)) || null,
  countDocuments: async (filter) => [...mockRows.values()].filter((d) => mockMatches(d, filter)).length,
  insertOne: async (doc) => { mockRows.set(doc._id, doc); },
  updateOne: async (filter, update) => {
    const doc = [...mockRows.values()].find((d) => mockMatches(d, filter));
    if (doc) Object.assign(doc, update.$set);
    return { modifiedCount: doc ? 1 : 0 };
  },
  deleteOne: async (filter) => {
    const doc = [...mockRows.values()].find((d) => mockMatches(d, filter));
    if (doc) mockRows.delete(doc._id);
    return { deletedCount: doc ? 1 : 0 };
  },
};
jest.mock('../../src/mongodb', () => ({ getDbSafe: async () => ({ collection: () => mockCollection }) }));

const views = require('../../src/data/saved-views');
const { resolveRange } = require('../../src/utils/saved-view-range');
const { appliedFilters } = require('../../src/utils/log-filter-contract');

const input = (extra = {}) => ({
  list: 'logs', name: 'Failed orders', filters: { status: 'FAILED', provider: 'Acme', integrationId: 'int-1' },
  dateRange: { kind: 'relative', preset: 'last_7d' }, ...extra,
});
const NOW = new Date('2026-12-18T10:30:00.000Z');

describe('saved views (issue #38)', () => {
  beforeEach(() => mockRows.clear());

  describe('reproduces the live filters', () => {
    it('a saved view stands for exactly the query the same filters make by hand', async () => {
      const view = await views.create({ orgId: 1, userId: 'u1', input: input() });
      const { query } = views.toLogQuery(view, { now: NOW });
      const live = { status: 'FAILED', provider: 'Acme', integrationId: 'int-1', startDate: '2026-12-12T00:00:00.000Z', endDate: NOW.toISOString(), timezoneOffset: 0 };
      expect(query).toEqual(live);
      // The list, its count and its exports read filters through one contract: both say the same.
      expect(appliedFilters(query)).toEqual(appliedFilters(live));
    });

    it('keeps grouping, so the count means the same unit', async () => {
      const view = await views.create({ orgId: 1, userId: 'u1', input: input({ filters: { status: 'FAILED', grouping: 'message' } }) });
      expect(views.toLogQuery(view, { now: NOW }).query.groupBy).toBe('message');
    });

    it('never saves free-text search or client addresses', async () => {
      const view = await views.create({ orgId: 1, userId: 'u1', input: input({ filters: { status: 'FAILED', search: 'jane@example.com', clientIp: '10.0.0.1' } }) });
      expect(view.filters).toEqual({ status: 'FAILED' });
    });
  });

  describe('relative dates are resolved deliberately', () => {
    it('is saved as relative and resolved when opened, with a label', async () => {
      const view = await views.create({ orgId: 1, userId: 'u1', input: input({ dateRange: { kind: 'relative', preset: 'last_7d' } }) });
      expect(view.dateRange).toEqual({ kind: 'relative', preset: 'last_7d' });
      const later = views.toLogQuery(view, { now: new Date('2026-12-20T09:00:00.000Z') });
      expect(later.range).toMatchObject({ label: 'Last 7 days', relative: true, start: '2026-12-14T00:00:00.000Z', end: '2026-12-20T09:00:00.000Z' });
    });

    it('"today" starts at the viewer\'s midnight', () => {
      // 10:30 UTC at UTC+5:30 (offset -330 minutes) is 16:00 local on 18 December.
      expect(resolveRange({ kind: 'relative', preset: 'today' }, { now: NOW, timezoneOffset: -330 }).start).toBe('2026-12-17T18:30:00.000Z');
    });

    it('a fixed range stays fixed, and "all time" has no dates', () => {
      expect(resolveRange({ kind: 'absolute', start: '2026-12-01T00:00:00Z', end: '2026-12-02T00:00:00Z' }, { now: NOW })).toMatchObject({ start: '2026-12-01T00:00:00.000Z', relative: false });
      expect(resolveRange({ kind: 'all' }, { now: NOW })).toMatchObject({ start: null, end: null });
    });

    it('rejects a range it does not know', async () => {
      await expect(views.create({ orgId: 1, userId: 'u1', input: input({ dateRange: { kind: 'relative', preset: 'next_week' } }) })).rejects.toThrow(/Unknown date range/);
    });
  });

  describe('no leakage across organizations or users', () => {
    it('a private view is visible only to its owner', async () => {
      const mine = await views.create({ orgId: 1, userId: 'u1', input: input() });
      expect(await views.list({ orgId: 1, userId: 'u2', list: 'logs' })).toEqual([]);
      await expect(views.get({ orgId: 1, userId: 'u2', id: mine.id })).rejects.toThrow(/not found/i);
      expect((await views.list({ orgId: 1, userId: 'u1', list: 'logs' })).map((v) => v.id)).toEqual([mine.id]);
    });

    it('a shared view is visible to the organization, never to another one', async () => {
      const shared = await views.create({ orgId: 1, userId: 'u1', input: input({ shared: true }), canShare: true });
      expect((await views.list({ orgId: 1, userId: 'u2', list: 'logs' })).map((v) => v.id)).toEqual([shared.id]);
      expect(await views.list({ orgId: 2, userId: 'u2', list: 'logs' })).toEqual([]);
      await expect(views.get({ orgId: 2, userId: 'u1', id: shared.id })).rejects.toThrow(/not found/i);
      await expect(views.get({ orgId: 2, userId: 'u2', id: shared.id })).rejects.toThrow(/not found/i);
    });

    it('only the owner can change or delete a shared view', async () => {
      const shared = await views.create({ orgId: 1, userId: 'u1', input: input({ shared: true }), canShare: true });
      await expect(views.update({ orgId: 1, userId: 'u2', id: shared.id, input: { name: 'Mine now' } })).rejects.toThrow(/owner/);
      await expect(views.remove({ orgId: 1, userId: 'u2', id: shared.id })).rejects.toThrow(/owner/);
      expect((await views.get({ orgId: 1, userId: 'u2', id: shared.id })).name).toBe('Failed orders');
    });

    it('a view\'s owner cannot read it from another organization even with its id', async () => {
      const mine = await views.create({ orgId: 1, userId: 'u1', input: input() });
      await expect(views.get({ orgId: 2, userId: 'u1', id: mine.id })).rejects.toThrow(/not found/i);
    });
  });

  describe('sharing needs explicit permission', () => {
    it('refuses to share without it, on create and on update', async () => {
      await expect(views.create({ orgId: 1, userId: 'u1', input: input({ shared: true }) })).rejects.toThrow(/permission/);
      const mine = await views.create({ orgId: 1, userId: 'u1', input: input() });
      await expect(views.update({ orgId: 1, userId: 'u1', id: mine.id, input: { shared: true } })).rejects.toThrow(/permission/);
      const shared = await views.update({ orgId: 1, userId: 'u1', id: mine.id, input: { shared: true }, canShare: true });
      expect(shared.shared).toBe(true);
    });
  });

  describe('input rules', () => {
    it('needs a name, a known list, and a unique name per person', async () => {
      await expect(views.create({ orgId: 1, userId: 'u1', input: input({ name: '  ' }) })).rejects.toThrow(/name/);
      await expect(views.create({ orgId: 1, userId: 'u1', input: input({ list: 'secrets' }) })).rejects.toThrow(/does not support/);
      await views.create({ orgId: 1, userId: 'u1', input: input() });
      await expect(views.create({ orgId: 1, userId: 'u1', input: input() })).rejects.toThrow(/already have/);
      await expect(views.create({ orgId: 1, userId: 'u2', input: input() })).resolves.toBeDefined();
    });

    it('updates name, filters and sort, and deletes', async () => {
      const mine = await views.create({ orgId: 1, userId: 'u1', input: input() });
      const changed = await views.update({ orgId: 1, userId: 'u1', id: mine.id, input: { name: 'Failed this week', filters: { status: 'ABANDONED' }, sort: { field: 'createdAt', order: 'asc' } } });
      expect(changed).toMatchObject({ name: 'Failed this week', filters: { status: 'ABANDONED' }, sort: { field: 'createdAt', order: 'asc' } });
      await expect(views.update({ orgId: 1, userId: 'u1', id: mine.id, input: { sort: { field: 'payload', order: 'asc' } } })).rejects.toThrow(/sort/);
      await views.remove({ orgId: 1, userId: 'u1', id: mine.id });
      expect(await views.list({ orgId: 1, userId: 'u1', list: 'logs' })).toEqual([]);
    });
  });
});
