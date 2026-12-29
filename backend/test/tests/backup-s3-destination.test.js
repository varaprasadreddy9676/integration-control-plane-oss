'use strict';

const crypto = require('crypto');
const { Readable } = require('stream');
const { startFakeS3 } = require('../support/fake-s3-server');
const { createFakeDb } = require('../support/fake-mongo-db');
const settings = require('../../src/services/backups/settings');
const { createDestination } = require('../../src/services/backups/destinations');

const KEYS = { accessKeyId: 'AKIATEST', secretAccessKey: 'very-secret' };
const read = async (stream) => { const parts = []; for await (const chunk of stream) parts.push(chunk); return Buffer.concat(parts); };

describe('S3 backup destination', () => {
  let s3;
  const place = (change = {}) => createDestination(settings.validate({
    destination: { type: 's3', bucket: 'my-backups', prefix: 'gateway', endpoint: s3.endpoint, ...KEYS, ...change },
  }).destination);
  beforeEach(async () => { s3 = await startFakeS3(); });
  afterEach(() => s3.stop());

  it('writes into the folder, lists newest first, reads back and removes', async () => {
    const d = place();
    const put = await d.put('state-1.icpbackup.gz', Readable.from([Buffer.from('hel'), Buffer.from('lo')]));
    expect(put).toEqual({ bytes: 5, sha256: crypto.createHash('sha256').update('hello').digest('hex') });
    expect([...s3.objects.keys()]).toEqual(['gateway/state-1.icpbackup.gz']);
    await d.put('state-2.icpbackup.gz', Readable.from([Buffer.from('x')]));
    expect((await d.list('state-')).map((f) => f.name)).toEqual(['state-2.icpbackup.gz', 'state-1.icpbackup.gz']);
    expect((await read(d.get('state-1.icpbackup.gz'))).toString()).toBe('hello');
    await d.remove('state-1.icpbackup.gz');
    expect(await d.list()).toHaveLength(1);
    expect(d.describe()).toBe('s3://my-backups/gateway/');
  });

  it('ignores files in the bucket that are not in its folder', async () => {
    s3.objects.set('state-other.gz', { body: Buffer.from('x'), at: new Date() });
    s3.objects.set('gateway/deeper/state-9.gz', { body: Buffer.from('x'), at: new Date() });
    expect(await place().list()).toEqual([]);
  });

  it('sends a large file in parts and reads the same bytes back', async () => {
    const block = crypto.randomBytes(1024 * 1024);
    const put = await place().put('baseline-1.gz', Readable.from(Array.from({ length: 40 }, () => block)));
    expect(put.bytes).toBe(40 * block.length);
    expect(s3.state.partUploads).toBe(3);
    expect(crypto.createHash('sha256').update(await read(place().get('baseline-1.gz'))).digest('hex')).toBe(put.sha256);
  });

  it('leaves nothing behind when reading the database fails part-way', async () => {
    async function* broken() { yield crypto.randomBytes(20 * 1024 * 1024); throw new Error('database went away'); }
    await expect(place().put('state-1.gz', Readable.from(broken()))).rejects.toThrow('database went away');
    expect(s3.objects.size).toBe(0);
    expect(s3.uploads.size).toBe(0);
  });

  it('stops, instead of hanging, when the storage refuses the upload', async () => {
    const block = Buffer.alloc(1024 * 1024);
    await expect(place({ bucket: 'missing' }).put('state-1.gz', Readable.from(Array.from({ length: 40 }, () => block)))).rejects.toThrow(/no bucket with this name/);
  });

  it('tests everything a backup needs, cleans up, and explains problems in plain words', async () => {
    expect(await place().test()).toMatchObject({ ok: true });
    expect(s3.objects.size).toBe(0);
    expect((await place({ bucket: 'missing' }).test()).message).toMatch(/no bucket with this name/);
    expect((await place({ accessKeyId: 'WRONG' }).test()).message).toMatch(/not recognised/);
    s3.state.denyDelete = true;
    expect(await place().test()).toMatchObject({ ok: false, message: expect.stringMatching(/list, read, write and delete/) });
  });

  it('reports a missing file as an error on the stream', async () => {
    await expect(read(place().get('state-404.gz'))).rejects.toThrow();
    expect(() => place().get('../x')).toThrow(/Invalid/);
  });
});

describe('S3 backup settings', () => {
  const s3 = { type: 's3', bucket: 'my-backups', region: 'ap-south-1', ...KEYS };

  it('stores the secret key encrypted and never shows it', async () => {
    const db = createFakeDb();
    const saved = await settings.save(db, { destination: s3 }, 'a@b');
    expect(JSON.stringify(saved)).not.toContain('very-secret');
    const shown = settings.publicView(await settings.load(db));
    expect(shown.destination).toEqual({ type: 's3', bucket: 'my-backups', region: 'ap-south-1', prefix: '', endpoint: null, accessKeyId: 'AKIATEST', hasSecretKey: true });
  });

  it('keeps the saved secret when it is left blank, but not for another account or address', async () => {
    const db = createFakeDb();
    const first = await settings.save(db, { destination: s3 });
    const again = await settings.save(db, { destination: { ...s3, secretAccessKey: '', prefix: 'new' } });
    expect(again.destination).toMatchObject({ prefix: 'new', secretAccessKeyEncrypted: first.destination.secretAccessKeyEncrypted });
    await expect(settings.save(db, { destination: { ...s3, secretAccessKey: '', accessKeyId: 'OTHER' } })).rejects.toThrow(/secret access key/);
    await expect(settings.save(db, { destination: { ...s3, secretAccessKey: '', endpoint: 'https://other.example.com' } })).rejects.toThrow(/secret access key/);
  });

  it('ignores an encrypted key sent by the browser', () => {
    expect(() => settings.validate({ destination: { ...s3, secretAccessKey: '', secretAccessKeyEncrypted: 'a:b:c' } })).toThrow(/secret access key/);
  });

  it('allows no keys on Amazon S3 only, where the server can have its own role', () => {
    const role = { ...s3, accessKeyId: '', secretAccessKey: '' };
    expect(settings.validate({ destination: role }).destination.accessKeyId).toBe('');
    expect(() => settings.validate({ destination: { ...role, endpoint: 'https://s.example.com' } })).toThrow(/access key/);
  });

  it('says plainly what is wrong with what was typed', () => {
    const check = (change) => () => settings.validate({ destination: { ...s3, ...change } });
    expect(check({ bucket: 's3://my-backups' })).toThrow(/bucket name only/);
    expect(check({ region: '' })).toThrow(/region/);
    expect(check({ endpoint: 'storage' })).toThrow(/https:\/\/storage/);
    expect(check({ endpoint: 'http://storage.example.com' })).toThrow(/must start with https/);
    expect(check({ endpoint: 'http://10.evil.example' })).toThrow(/must start with https/);
    expect(check({ endpoint: 'http://169.254.169.254' })).toThrow(/not allowed/);
    expect(check({ endpoint: 'http://192.168.1.5:9000' })).not.toThrow();
    expect(check({ endpoint: 'http://minio:9000' })).not.toThrow();
  });
});
