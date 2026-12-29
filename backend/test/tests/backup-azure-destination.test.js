'use strict';

const crypto = require('crypto');
const { Readable } = require('stream');
const { startFakeAzure } = require('../support/fake-azure-server');
const { createFakeDb } = require('../support/fake-mongo-db');
const settings = require('../../src/services/backups/settings');
const { createDestination } = require('../../src/services/backups/destinations');
const { createAzureDestination, explain } = require('../../src/services/backups/destinations/azure');

// Set AZURITE_URL (http://127.0.0.1:10000/devstoreaccount1, with a container `backups`) to run the first
// group against Microsoft's emulator, which also checks the key. The key below is the emulator's published one.
const AZURITE = process.env.AZURITE_URL;
const accountKey = 'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==';
const read = async (stream) => { const parts = []; for await (const chunk of stream) parts.push(chunk); return Buffer.concat(parts); };
const input = (change) => ({ destination: { type: 'azure', account: 'devstoreaccount1', container: 'backups', accountKey, ...change } });

describe('Azure backup destination', () => {
  let azure;
  let prefix;
  const config = (change) => settings.validate(input({ prefix, endpoint: azure?.endpoint || AZURITE, ...change })).destination;
  const place = (change) => createDestination(config(change));
  beforeEach(async () => {
    prefix = `t${crypto.randomUUID()}`;
    if (!AZURITE) azure = await startFakeAzure();
  });
  afterEach(() => azure?.stop());

  it('writes into the folder, lists newest first, reads back and removes', async () => {
    const d = place();
    const put = await d.put('state-1.icpbackup.gz', Readable.from([Buffer.from('hel'), Buffer.from('lo')]));
    expect(put).toEqual({ bytes: 5, sha256: crypto.createHash('sha256').update('hello').digest('hex') });
    await d.put('state-2.icpbackup.gz', Readable.from([Buffer.from('x')]));
    await place({ prefix: `${prefix}/deeper` }).put('state-9.gz', Readable.from([Buffer.from('x')]));
    const files = await d.list('state-');
    expect(files.map((f) => f.name)).toEqual(['state-2.icpbackup.gz', 'state-1.icpbackup.gz']);
    expect(files[1]).toMatchObject({ bytes: 5, modifiedAt: expect.any(Date) });
    expect((await read(d.get('state-1.icpbackup.gz'))).toString()).toBe('hello');
    await d.remove('state-1.icpbackup.gz');
    await d.remove('state-1.icpbackup.gz'); // already gone is fine
    expect(await d.list()).toHaveLength(1);
    expect(d.describe()).toBe(`azure://devstoreaccount1/backups/${prefix}/`);
  });

  it('sends a large file in blocks and reads the same bytes back', async () => {
    const block = crypto.randomBytes(1024 * 1024);
    const put = await place().put('baseline-1.gz', Readable.from(Array.from({ length: 40 }, () => block)));
    expect(put.bytes).toBe(40 * block.length);
    if (azure) expect(azure.state.blockUploads).toBe(3);
    expect(crypto.createHash('sha256').update(await read(place().get('baseline-1.gz'))).digest('hex')).toBe(put.sha256);
  });

  it('shows no file when reading the database fails part-way', async () => {
    async function* broken() { yield crypto.randomBytes(20 * 1024 * 1024); throw new Error('database went away'); }
    await expect(place().put('state-1.gz', Readable.from(broken()))).rejects.toThrow('database went away');
    expect(await place().list()).toEqual([]);
  });

  it('stops, instead of hanging, when the storage refuses the upload', async () => {
    const block = Buffer.alloc(1024 * 1024);
    await expect(place({ container: 'missing' }).put('state-1.gz', Readable.from(Array.from({ length: 80 }, () => block)))).rejects.toThrow(/no container with this name/);
  });

  it('tests everything a backup needs, cleans up, and explains problems in plain words', async () => {
    expect(await place().test()).toEqual({ ok: true, message: 'Wrote, read and removed a test file' });
    expect(await place().list()).toEqual([]);
    expect((await place({ container: 'missing' }).test()).message).toMatch(/no container with this name/);
    if (AZURITE) expect((await place({ accountKey: 'd3Jvbmc=' }).test()).message).toMatch(/access key/);
    if (azure) {
      azure.state.denyDelete = true;
      expect(await place().test()).toMatchObject({ ok: false, message: expect.stringMatching(/does not allow this/) });
    }
  });

  it('reports a missing file as an error on the stream', async () => {
    await expect(read(place().get('state-404.gz'))).rejects.toThrow(/no longer in the container/);
    expect(() => place().get('../x')).toThrow(/Invalid/);
  });

  it('gives up when the storage goes silent', async () => {
    if (!azure) return;
    azure.state.silent = true;
    const d = createAzureDestination(config(), { idleMs: 200 });
    await expect(d.put('state-1.gz', Readable.from([Buffer.from('x')]))).rejects.toThrow(/did not answer in time/);
    await expect(read(d.get('state-1.gz'))).rejects.toThrow(/did not answer in time/);
    await expect(d.list()).rejects.toThrow(/did not answer in time/);
    await expect(d.remove('state-1.gz')).rejects.toThrow(/did not answer in time/);
  });
});

describe('Azure backup settings', () => {
  it('stores the key encrypted and never shows it', async () => {
    const db = createFakeDb();
    const saved = await settings.save(db, input({ prefix: '/gateway/' }), 'a@b');
    expect(JSON.stringify(saved)).not.toContain(accountKey);
    const shown = settings.publicView(await settings.load(db));
    expect(shown.destination).toEqual({ type: 'azure', account: 'devstoreaccount1', container: 'backups', prefix: 'gateway', endpoint: null, hasSecretKey: true });
  });

  it('keeps the saved key when it is left blank, but not for another account, address or kind of storage', async () => {
    const db = createFakeDb();
    const first = await settings.save(db, input());
    const again = await settings.save(db, input({ accountKey: '', prefix: 'new' }));
    expect(again.destination).toMatchObject({ prefix: 'new', accountKeyEncrypted: first.destination.accountKeyEncrypted });
    await expect(settings.save(db, input({ accountKey: '', account: 'other' }))).rejects.toThrow(/access key/);
    await expect(settings.save(db, input({ accountKey: '', endpoint: 'https://other.example.com' }))).rejects.toThrow(/access key/);
    expect(() => settings.validate(input({ accountKey: '', accountKeyEncrypted: 'a:b:c' }))).toThrow(/access key/);
  });

  it('says plainly what is wrong with what was typed', () => {
    const check = (change) => () => settings.validate(input(change));
    expect(check({ account: 'https://x.blob.core.windows.net' })).toThrow(/account name only/);
    expect(check({ container: 'My Container' })).toThrow(/container name only/);
    expect(check({ accountKey: 'DefaultEndpointsProtocol=https;AccountName=x;AccountKey=abc==' })).toThrow(/not the connection string/);
    expect(check({ endpoint: 'http://storage.example.com' })).toThrow(/must start with https/);
  });

  it('explains network errors the library wraps', () => {
    expect(explain(new Error('getaddrinfo ENOTFOUND nope.blob.core.windows.net'))).toMatch(/no storage account with this name/);
  });
});
