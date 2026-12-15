'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFakeDb, idAt } = require('../support/fake-mongo-db');
const { createRunner } = require('../../src/services/backups/runner');
const { createRestorer } = require('../../src/services/backups/restore');
const { previewCleanup, runCleanup } = require('../../src/services/backups/retention');
const { createLocalDestination } = require('../../src/services/backups/destinations/local');
const settings = require('../../src/services/backups/settings');

const DAY = 24 * 3600 * 1000;
const NOW = Date.UTC(2026, 11, 15, 21, 0, 0);
let dir; let destination;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icp-rc-')); destination = createLocalDestination({ path: dir }); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function source() {
  return createFakeDb({
    integrations: [{ _id: 'i1' }, { _id: 'i2' }],
    execution_logs: [{ _id: idAt(NOW - 100 * DAY) }, { _id: idAt(NOW - 40 * DAY) }, { _id: idAt(NOW - 1000) }],
    event_audit: [{ _id: idAt(NOW - 95 * DAY) }, { _id: idAt(NOW - 500) }],
  });
}
const backup = (db) => createRunner({ db, scratchDb: createFakeDb(), destination, settings: { keepStateCopies: 5, keepLogDays: 5, restoreCheck: true }, now: () => new Date(NOW), lock: null }).run();

describe('restore from the screen', () => {
  it('puts everything back into an empty database, and records what it did', async () => {
    const db = source(); await backup(db);
    const target = createFakeDb();
    const record = await createRestorer({ db, destination, now: () => new Date(NOW), lock: null }).run({ targetDb: target, targetName: 'preview', live: false });
    expect(record.status).toBe('ok');
    expect(await target.collection('integrations').countDocuments({})).toBe(2);
    expect(await target.collection('execution_logs').countDocuments({})).toBe(3);
    expect((await db.collection('backup_restores').findOne({ _id: record._id })).status).toBe('ok');
  });

  it('into live data it only adds what is missing and never changes or removes what is there', async () => {
    const db = source(); await backup(db);
    await db.collection('integrations').deleteMany({}); await db.collection('integrations').insertMany([{ _id: 'i1', edited: true }]);
    const record = await createRestorer({ db, destination, now: () => new Date(NOW), lock: null }).run({ targetDb: db, targetName: 'live', live: true });
    expect(record.status).toBe('ok');
    const rows = []; for await (const d of db.collection('integrations').find({})) rows.push(d);
    expect(rows.find((d) => d._id === 'i1').edited).toBe(true); // untouched
    expect(rows.some((d) => d._id === 'i2')).toBe(true); // brought back
  });

  it('says so plainly when there is nothing to restore, and when another job holds the lock', async () => {
    const db = createFakeDb();
    const empty = await createRestorer({ db, destination, lock: null }).run({ targetDb: createFakeDb(), targetName: 'p', live: false });
    expect(empty.status).toBe('failed');
    expect(empty.error).toMatch(/no backups/);
    expect((await createRestorer({ db, destination, lock: async () => null }).run({ targetDb: db, targetName: 'x' })).status).toBe('skipped');
  });
});

describe('removing old logs', () => {
  it('previews how many rows are older than the limit without changing anything', async () => {
    const db = source();
    const preview = await previewCleanup(db, { days: 90, now: new Date(NOW) });
    expect(preview.counts).toEqual({ execution_logs: 1, event_audit: 1 });
    expect(preview.total).toBe(2);
    expect(await db.collection('execution_logs').countDocuments({})).toBe(3);
  });

  it('refuses to remove anything until a checked full copy of the logs exists', async () => {
    const db = source();
    await expect(runCleanup(db, destination, { days: 90, now: new Date(NOW) })).rejects.toThrow(/Run a backup first/);
    expect(await db.collection('execution_logs').countDocuments({})).toBe(3);
  });

  it('removes only rows older than the limit after a clean backup, and records it', async () => {
    const db = source(); await backup(db);
    const record = await runCleanup(db, destination, { days: 90, now: new Date(NOW) });
    expect(record.deleted).toEqual({ execution_logs: 1, event_audit: 1 });
    expect(await db.collection('execution_logs').countDocuments({})).toBe(2);
    expect(await db.collection('event_audit').countDocuments({})).toBe(1);
  });

  it('is refused when the newest backup did not finish cleanly', async () => {
    const db = source(); await backup(db);
    await db.collection('backup_runs').insertOne({ _id: 'bad', status: 'failed', startedAt: new Date(NOW + 1000) });
    await expect(runCleanup(db, destination, { days: 90, now: new Date(NOW) })).rejects.toThrow(/Run a backup first/);
  });
});

describe('log retention setting', () => {
  it('is off by default and accepts 7 to 3650 days', () => {
    expect(settings.defaults({}).logRetentionDays).toBeNull();
    expect(settings.validate({ logRetentionDays: 90 }).logRetentionDays).toBe(90);
    expect(settings.validate({ logRetentionDays: null }).logRetentionDays).toBeNull();
    expect(() => settings.validate({ logRetentionDays: 3 })).toThrow(/Days of logs to keep/);
  });
});
