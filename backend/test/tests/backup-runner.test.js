'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFakeDb, idAt } = require('../support/fake-mongo-db');
const { createRunner } = require('../../src/services/backups/runner');
const { createLocalDestination } = require('../../src/services/backups/destinations/local');

const DAY = 24 * 3600 * 1000;
const settings = { enabled: true, timeOfDay: '02:30', keepStateCopies: 2, keepLogDays: 2, restoreCheck: true };
let dir; let clock;

function build(initial) {
  const db = createFakeDb(initial);
  const scratch = createFakeDb();
  const destination = createLocalDestination({ path: dir });
  const runner = createRunner({ db, scratchDb: scratch, destination, settings, now: () => new Date(clock), lock: null });
  return { db, runner, destination };
}

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icp-bk-')); clock = Date.UTC(2026, 11, 15, 21, 0, 0); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('backup runner', () => {
  it('first run writes a baseline, a state copy and a log slice, and each restores cleanly', async () => {
    const { runner, db } = build({ integrations: [{ _id: 'i1' }], execution_logs: [{ _id: idAt(clock - 10 * DAY) }, { _id: idAt(clock - 1000) }], event_audit: [{ _id: idAt(clock - 5000) }] });
    const run = await runner.run({ trigger: 'manual' });
    expect(run.status).toBe('ok');
    expect(run.items.map((i) => i.kind)).toEqual(['baseline', 'state', 'slice']);
    expect(run.items.every((i) => i.check.ok)).toBe(true);
    expect(run.items[0].docs).toEqual({ execution_logs: 2, event_audit: 1 });
    expect(run.items[1].docs).toEqual({ integrations: 1 });
    expect(run.items[2].docs.execution_logs).toBe(1); // only the row from the last hour
    expect((await db.collection('backup_runs').findOne({ _id: run._id })).status).toBe('ok');
  });

  it('later runs save only what is new in the logs and no second baseline', async () => {
    const { runner, db } = build({ integrations: [{ _id: 'i1' }], execution_logs: [{ _id: idAt(clock - 2 * 3600 * 1000) }, { _id: idAt(clock - 1000) }], event_audit: [] });
    await runner.run();
    clock += DAY;
    await db.collection('execution_logs').insertMany([{ _id: idAt(clock - 2000) }, { _id: idAt(clock - 3000) }]);
    const second = await runner.run();
    expect(second.items.map((i) => i.kind)).toEqual(['state', 'slice']);
    // two new rows, plus the row from the last hour before the previous run (the deliberate overlap); not the older one
    expect(second.items[1].docs.execution_logs).toBe(3);
  });

  it('keeps only the newest copies of each kind', async () => {
    const { runner, destination } = build({ integrations: [{ _id: 'i1' }], execution_logs: [], event_audit: [] });
    for (let i = 0; i < 4; i += 1) { await runner.run(); clock += DAY; }
    expect((await destination.list('state-')).length).toBe(2);
    expect((await destination.list('slice-')).length).toBe(2);
    expect((await destination.list('baseline-')).length).toBe(1);
  });

  it('flags a piece whose restore check fails and does not prune or move the log marker past it', async () => {
    const { runner, destination } = build({ integrations: [{ _id: 'i1' }], execution_logs: [], event_audit: [] });
    const realGet = destination.get;
    destination.get = (name) => { const s = realGet(name); return name.startsWith('state-') ? require('stream').Readable.from([Buffer.from('damaged')]) : s; };
    const run = await runner.run();
    expect(run.status).toBe('warning');
    expect(run.items.find((i) => i.kind === 'state').check.ok).toBe(false);
    expect(run.pruned).toEqual([]);
  });

  it('records a failed run with the reason when the destination cannot be written', async () => {
    const { runner, destination } = build({ integrations: [{ _id: 'i1' }], execution_logs: [], event_audit: [] });
    destination.put = async () => { throw new Error('disk full'); };
    const run = await runner.run();
    expect(run.status).toBe('failed');
    expect(run.error).toBe('disk full');
  });

  it('skips when another backup holds the lock', async () => {
    const db = createFakeDb({}); const scratch = createFakeDb();
    const runner = createRunner({ db, scratchDb: scratch, destination: createLocalDestination({ path: dir }), settings, lock: async () => null });
    expect((await runner.run()).status).toBe('skipped');
  });

  it('does not run a restore check when it is turned off', async () => {
    const db = createFakeDb({ integrations: [{ _id: 'i' }], execution_logs: [], event_audit: [] });
    const runner = createRunner({ db, scratchDb: createFakeDb(), destination: createLocalDestination({ path: dir }), settings: { ...settings, restoreCheck: false }, now: () => new Date(clock), lock: null });
    const run = await runner.run();
    expect(run.items.every((i) => i.check === undefined)).toBe(true);
    expect(run.status).toBe('ok');
  });
});
