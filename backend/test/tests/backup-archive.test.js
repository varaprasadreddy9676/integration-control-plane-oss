'use strict';

const { createFakeDb, idAt } = require('../support/fake-mongo-db');
const { createArchive, restoreArchive } = require('../../src/services/backups/archive');

async function bytes(stream) { const parts = []; for await (const part of stream) parts.push(part); return Buffer.concat(parts); }
const { Readable } = require('stream');

describe('backup archive', () => {
  it('writes documents and reads them back, keeping ids, dates and indexes', async () => {
    const id = idAt(Date.UTC(2026, 11, 1));
    const source = createFakeDb({ widgets: [{ _id: id, name: 'a', at: new Date('2026-12-01T00:00:00Z') }, { _id: idAt(Date.UTC(2026, 11, 2)), name: 'b' }] });
    await source.collection('widgets').createIndex({ name: 1 }, { name: 'name_idx', unique: true });
    const { stream, counts } = createArchive(source, [{ collection: 'widgets' }]);
    const data = await bytes(stream);
    expect(counts.widgets).toBe(2);

    const target = createFakeDb();
    const read = await restoreArchive(Readable.from([data]), target);
    expect(read).toEqual({ widgets: 2 });
    const docs = []; for await (const d of target.collection('widgets').find({})) docs.push(d);
    expect(String(docs[0]._id)).toBe(String(id));
    expect(docs[0].at).toEqual(new Date('2026-12-01T00:00:00Z'));
    expect((await target.collection('widgets').indexes()).some((i) => i.name === 'name_idx')).toBe(true);
  });

  it('only includes documents matching the plan query', async () => {
    const old = idAt(Date.UTC(2026, 0, 1)); const fresh = idAt(Date.UTC(2026, 11, 1));
    const source = createFakeDb({ logs: [{ _id: old }, { _id: fresh }] });
    const { stream, counts } = createArchive(source, [{ collection: 'logs', query: { _id: { $gte: idAt(Date.UTC(2026, 5, 1)) } } }]);
    await bytes(stream);
    expect(counts.logs).toBe(1);
  });

  it('skips documents that already exist so overlapping slices restore cleanly', async () => {
    const a = idAt(1); const b = idAt(2);
    const source = createFakeDb({ logs: [{ _id: a }, { _id: b }] });
    const data = await bytes(createArchive(source, [{ collection: 'logs' }]).stream);
    const target = createFakeDb({ logs: [{ _id: a }] });
    await restoreArchive(Readable.from([data]), target);
    expect(await target.collection('logs').countDocuments({})).toBe(2);
  });

  it('refuses something that is not a backup', async () => {
    const zlib = require('zlib');
    const bad = zlib.gzipSync('{"t":"doc","c":"x","d":{}}\n');
    await expect(restoreArchive(Readable.from([bad]), createFakeDb())).rejects.toThrow(/header/);
    await expect(restoreArchive(Readable.from([Buffer.from('not gzip')]), createFakeDb())).rejects.toThrow();
  });
});
