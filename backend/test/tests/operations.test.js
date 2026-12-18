'use strict';

// Issue #39: one record for every background operation; it survives reload, says how it ended,
// and a request that is still waiting is never reported as a finished job.

const mockRows = new Map();
const mockMatch = (doc, filter) =>
  Object.entries(filter).every(([key, cond]) => {
    const value = key.includes('.') ? key.split('.').reduce((o, k) => (o ? o[k] : undefined), doc) : doc[key];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if (cond.$in) return cond.$in.includes(value);
      if (cond.$lte) return value != null && value <= cond.$lte;
    }
    return value === cond;
  });
const mockCollection = {
  updateOne: async (filter, update, opts = {}) => {
    const doc = [...mockRows.values()].find((d) => mockMatch(d, filter));
    if (!doc) {
      if (opts.upsert && update.$setOnInsert) { mockRows.set(update.$setOnInsert._id, { ...update.$setOnInsert }); return { upsertedCount: 1 }; }
      return { modifiedCount: 0 };
    }
    Object.assign(doc, update.$set || {});
    return { modifiedCount: 1 };
  },
  updateMany: async (filter, update) => {
    let n = 0;
    for (const d of mockRows.values()) if (mockMatch(d, filter)) { Object.assign(d, update.$set); n += 1; }
    return { modifiedCount: n };
  },
  findOne: async (filter) => [...mockRows.values()].find((d) => mockMatch(d, filter)) || null,
  find: (filter) => {
    let rows = [...mockRows.values()].filter((d) => mockMatch(d, filter));
    const cursor = { sort: () => { rows = rows.sort((a, b) => b.createdAt - a.createdAt); return cursor; }, limit: (n) => { rows = rows.slice(0, n); return cursor; }, toArray: async () => rows };
    return cursor;
  },
};
jest.mock('../../src/mongodb', () => ({ getDbSafe: async () => ({ collection: () => mockCollection }) }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const ops = require('../../src/data/operations');

const T0 = new Date('2026-12-18T10:00:00Z');
const at = (minutes) => () => new Date(T0.getTime() + minutes * 60000);

describe('background operations (issue #39)', () => {
  beforeEach(() => mockRows.clear());

  it.each(ops.KINDS)('a %s operation creates a record', async (kind) => {
    const op = await ops.start({ orgId: 1, kind, scope: { label: 'x' }, requestedBy: 'u1', clock: at(0) });
    expect(op).toMatchObject({ kind, state: 'requested', requestedBy: 'u1' });
    expect(mockRows.size).toBe(1);
  });

  it('refuses a kind or state it does not know', () => {
    expect(() => ops.start({ orgId: 1, kind: 'nonsense' })).toThrow(/Unknown operation kind/);
    expect(() => ops.start({ orgId: 1, kind: 'export', state: 'done' })).toThrow(/Unknown operation state/);
  });

  describe('survives a reload', () => {
    it('keeps progress, and a reload reads it back', async () => {
      const op = await ops.start({ orgId: 1, kind: 'export', requestedBy: 'u1', total: 100, clock: at(0) });
      await ops.update(op.id, 1, { state: 'running', done: 40 }, { clock: at(1) });
      const { running } = await ops.list({ orgId: 1, userId: 'u1', clock: at(2) });
      expect(running).toEqual([expect.objectContaining({ id: op.id, state: 'running', progress: { done: 40, total: 100 } })]);
    });

    it('lists finished operations as recent, with how they ended and a link to the result', async () => {
      const op = await ops.start({ orgId: 1, kind: 'export', requestedBy: 'u1', clock: at(0) });
      await ops.finish(op.id, 1, 'completed', { done: 100, total: 100, resultLink: '/api/v1/logs/export/jobs/x/download' }, { clock: at(1) });
      const { running, recent } = await ops.list({ orgId: 1, userId: 'u1', clock: at(2) });
      expect(running).toEqual([]);
      expect(recent[0]).toMatchObject({ state: 'completed', resultLink: '/api/v1/logs/export/jobs/x/download', progress: { done: 100, total: 100 } });
    });
  });

  describe('no browser request is reported as a completed job', () => {
    it('work inside a request is running until it returns, then completed', async () => {
      let during;
      await ops.track({ orgId: 1, kind: 'bulk', scope: { label: 'Disable 3' }, requestedBy: 'u1', total: 3 }, async (op) => {
        during = (await ops.list({ orgId: 1, userId: 'u1' })).running.map((r) => r.id);
        expect(during).toEqual([op.id]);
        return { operationSummary: { done: 3, total: 3, failed: 0 } };
      });
      const { running, recent } = await ops.list({ orgId: 1, userId: 'u1' });
      expect(running).toEqual([]);
      expect(recent[0]).toMatchObject({ state: 'completed', progress: { done: 3, total: 3 } });
    });

    it('some failures make it partially completed; all failing makes it failed; a throw is failed and still thrown', async () => {
      await ops.track({ orgId: 1, kind: 'bulk', requestedBy: 'u1' }, async () => ({ operationSummary: { done: 2, total: 3, failed: 1 } }));
      await ops.track({ orgId: 1, kind: 'bulk', requestedBy: 'u1' }, async () => ({ operationSummary: { done: 0, total: 3, failed: 3 } }));
      await expect(ops.track({ orgId: 1, kind: 'import', requestedBy: 'u1' }, async () => { throw new Error('bad file'); })).rejects.toThrow('bad file');
      const states = [...mockRows.values()].map((r) => r.state).sort();
      expect(states).toEqual(['failed', 'failed', 'partially_completed']);
    });

    it('one that stops reporting is outcome unknown, not completed and not still running', async () => {
      const op = await ops.start({ orgId: 1, kind: 'import', requestedBy: 'u1', state: 'running', clock: at(0) });
      const early = await ops.list({ orgId: 1, userId: 'u1', clock: at(5) });
      expect(early.running.map((r) => r.id)).toEqual([op.id]);
      const late = await ops.list({ orgId: 1, userId: 'u1', clock: at(30) });
      expect(late.running).toEqual([]);
      expect(late.recent[0]).toMatchObject({ id: op.id, state: 'outcome_unknown' });
    });

    it('a finished operation is never moved back or overwritten', async () => {
      const op = await ops.start({ orgId: 1, kind: 'export', requestedBy: 'u1', clock: at(0) });
      await ops.finish(op.id, 1, 'failed', { message: 'disk full' }, { clock: at(1) });
      await ops.update(op.id, 1, { state: 'running', done: 5 }, { clock: at(2) });
      await ops.finish(op.id, 1, 'completed', {}, { clock: at(3) });
      expect(mockRows.get(op.id)).toMatchObject({ state: 'failed', message: 'disk full' });
    });
  });

  describe('recording never breaks the work', () => {
    it('a failing database does not throw into the producer', async () => {
      const broken = mockCollection.updateOne;
      mockCollection.updateOne = async () => { throw new Error('db down'); };
      await expect(ops.start({ orgId: 1, kind: 'export', requestedBy: 'u1' })).resolves.toMatchObject({ kind: 'export' });
      await expect(ops.finish('x', 1, 'completed')).resolves.toBeNull();
      mockCollection.updateOne = broken;
    });
  });

  describe('who sees what', () => {
    it('a person sees their own; someone who may read operations sees the organization\'s; never another organization\'s', async () => {
      await ops.start({ orgId: 1, kind: 'export', requestedBy: 'u1', clock: at(0) });
      await ops.start({ orgId: 1, kind: 'export', requestedBy: 'u2', clock: at(1) });
      await ops.start({ orgId: 2, kind: 'export', requestedBy: 'u1', clock: at(2) });
      expect((await ops.list({ orgId: 1, userId: 'u1', clock: at(3) })).running).toHaveLength(1);
      expect((await ops.list({ orgId: 1, userId: 'u1', seeAll: true, clock: at(3) })).running).toHaveLength(2);
      expect((await ops.list({ orgId: 2, userId: 'u2', clock: at(3) })).running).toHaveLength(0);
    });

    it('get is scoped the same way', async () => {
      const op = await ops.start({ orgId: 1, kind: 'export', requestedBy: 'u1' });
      expect(await ops.get({ orgId: 1, userId: 'u2', id: op.id })).toBeNull();
      expect(await ops.get({ orgId: 2, userId: 'u1', id: op.id })).toBeNull();
      expect(await ops.get({ orgId: 1, userId: 'u2', seeAll: true, id: op.id })).toMatchObject({ id: op.id });
    });
  });

  describe('cancelling reports what was already done', () => {
    it('cancels through the kind\'s own way, and says how far it got', async () => {
      const canceller = jest.fn().mockResolvedValue({ done: 12 });
      ops.registerCanceller('held_release', canceller);
      const op = await ops.start({ orgId: 1, kind: 'held_release', requestedBy: 'u1', total: 40, state: 'running' });
      await ops.update(op.id, 1, { done: 12 });
      const result = await ops.cancel({ orgId: 1, userId: 'u1', id: op.id });
      expect(canceller).toHaveBeenCalled();
      expect(result).toMatchObject({ cancelled: true, done: 12, total: 40 });
      expect(result.operation).toMatchObject({ state: 'cancelled' });
      expect(result.operation.message).toBe('Cancelled after 12 of 40. Work already done is not undone.');
    });

    it('refuses kinds that cannot be cancelled and finished ones', async () => {
      const op = await ops.start({ orgId: 1, kind: 'bulk', requestedBy: 'u1', state: 'running' });
      expect(await ops.cancel({ orgId: 1, userId: 'u1', id: op.id })).toMatchObject({ cancelled: false, reason: 'NOT_CANCELLABLE' });
      await ops.finish(op.id, 1, 'completed');
      expect(await ops.cancel({ orgId: 1, userId: 'u1', id: op.id })).toMatchObject({ cancelled: false, reason: 'ALREADY_FINISHED' });
      expect(await ops.cancel({ orgId: 1, userId: 'u9', id: op.id })).toEqual({ found: false });
    });
  });

  it('finds a job\'s unfinished run, so a second run can be refused', async () => {
    const op = await ops.start({ orgId: 1, kind: 'job_run', scope: { jobId: 'job-1' }, requestedBy: 'u1', state: 'running' });
    expect(await ops.activeFor({ orgId: 1, kind: 'job_run', key: 'jobId', value: 'job-1' })).toMatchObject({ _id: op.id });
    await ops.finish(op.id, 1, 'completed');
    expect(await ops.activeFor({ orgId: 1, kind: 'job_run', key: 'jobId', value: 'job-1' })).toBeNull();
  });
});
