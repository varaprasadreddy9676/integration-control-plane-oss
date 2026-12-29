'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const { createFakeDb } = require('../support/fake-mongo-db');
const settings = require('../../src/services/backups/settings');
const { createLocalDestination } = require('../../src/services/backups/destinations/local');
const { acquireLock } = require('../../src/services/backups/lock');
const { createDestination } = require('../../src/services/backups/destinations');

describe('backup settings', () => {
  it('starts off, with sensible defaults', () => {
    expect(settings.defaults({})).toMatchObject({ enabled: false, timeOfDay: '02:30', keepStateCopies: 14, keepLogDays: 35, restoreCheck: true, destination: { type: 'local', path: '/backups' } });
  });
  it('uses BACKUP_DIR for the default folder', () => {
    expect(settings.defaults({ BACKUP_DIR: '/data/b' }).destination.path).toBe('/data/b');
  });
  it('rejects values it cannot use, with a plain message', () => {
    expect(() => settings.validate({ timeOfDay: '25:00' })).toThrow(/02:30/);
    expect(() => settings.validate({ keepStateCopies: 0 })).toThrow(/whole number/);
    expect(() => settings.validate({ destination: { type: 'ftp' } })).toThrow(/list/);
    expect(() => settings.validate({ destination: { type: 'local', path: 'relative' } })).toThrow(/full path/);
    expect(() => settings.validate({ enabled: 'yes' })).toThrow(/on or off/);
  });
  it('saves and loads, and a partial change keeps the rest', async () => {
    const db = createFakeDb();
    await settings.save(db, { enabled: true, keepStateCopies: 7 }, 'a@b');
    const loaded = await settings.load(db);
    expect(loaded).toMatchObject({ enabled: true, keepStateCopies: 7, timeOfDay: '02:30' });
  });
  it('works out the next run time, tomorrow if today has passed, and none when off', () => {
    const cfg = { enabled: true, timeOfDay: '02:30' };
    const before = new Date(2026, 11, 15, 1, 0, 0);
    const after = new Date(2026, 11, 15, 3, 0, 0);
    expect(settings.nextRunAt(cfg, before)).toEqual(new Date(2026, 11, 15, 2, 30, 0));
    expect(settings.nextRunAt(cfg, after)).toEqual(new Date(2026, 11, 16, 2, 30, 0));
    expect(settings.nextRunAt({ ...cfg, enabled: false }, before)).toBeNull();
  });
});

describe('local destination', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icp-dest-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes, lists newest first, reads back and removes', async () => {
    const d = createLocalDestination({ path: dir });
    const put = await d.put('state-1.icpbackup.gz', Readable.from([Buffer.from('hello')]));
    expect(put.bytes).toBe(5);
    expect(put.sha256).toMatch(/^[0-9a-f]{64}$/);
    await d.put('state-2.icpbackup.gz', Readable.from([Buffer.from('x')]));
    expect((await d.list('state-')).map((f) => f.name)).toEqual(['state-2.icpbackup.gz', 'state-1.icpbackup.gz']);
    let text = ''; for await (const c of d.get('state-1.icpbackup.gz')) text += c;
    expect(text).toBe('hello');
    await d.remove('state-1.icpbackup.gz');
    expect((await d.list()).length).toBe(1);
  });
  it('leaves nothing half-written when the stream fails', async () => {
    const d = createLocalDestination({ path: dir });
    const bad = new Readable({ read() { this.destroy(new Error('boom')); } });
    await expect(d.put('x.gz', bad)).rejects.toThrow('boom');
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it('refuses names that could escape the folder and relative folders', () => {
    const d = createLocalDestination({ path: dir });
    expect(() => d.get('../etc/passwd')).toThrow(/Invalid/);
    expect(() => createLocalDestination({ path: 'rel' })).toThrow(/full path/);
  });
  it('test() reports ok with free space, or says why not', async () => {
    expect(await createLocalDestination({ path: dir }).test()).toMatchObject({ ok: true });
    const blocked = await createLocalDestination({ path: '/proc/nope/x' }).test();
    expect(blocked.ok).toBe(false);
    expect(blocked.message).toMatch(/Cannot write/);
  });
  it('is chosen by type, and an unknown type is refused', () => {
    expect(createDestination({ type: 'local', path: dir }).type).toBe('local');
    expect(() => createDestination({ type: 'ftp' })).toThrow(/Unsupported/);
  });
});

describe('backup lock', () => {
  it('lets one holder in, turns the second away, and frees on release', async () => {
    const held = new Map();
    const db = { collection: () => ({
      findOneAndUpdate: async (filter, update) => {
        const cur = held.get('lock');
        if (cur && !(cur.leaseUntil < filter.leaseUntil.$lt)) { throw Object.assign(new Error('dup'), { code: 11000 }); }
        held.set('lock', { ...(cur || {}), ...update.$set });
      },
      updateOne: async (filter, update) => { const cur = held.get('lock'); if (cur && cur.owner === filter.owner) Object.assign(cur, update.$set); },
    }) };
    const now = new Date('2026-12-15T21:00:00Z');
    const first = await acquireLock(db, { now });
    expect(first).not.toBeNull();
    expect(await acquireLock(db, { now: new Date(now.getTime() + 1000) })).toBeNull();
    await first.release();
    expect(await acquireLock(db, { now: new Date(now.getTime() + 2000) })).not.toBeNull();
  });
});
