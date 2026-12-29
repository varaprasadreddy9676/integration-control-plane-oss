'use strict';

const crypto = require('crypto');
const { PassThrough, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, paginateListObjectsV2 } = require('@aws-sdk/client-s3');
const { Upload } = require('@aws-sdk/lib-storage');
const { decrypt } = require('../../../utils/secret-crypto');

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// Sizes are not known in advance, so files go up in parts. S3 allows 10,000 parts: 16 MB each is 160 GB a file.
const PART_BYTES = 16 * 1024 * 1024;

function safeName(name) {
  if (typeof name !== 'string' || !SAFE_NAME.test(name)) throw new Error('Invalid backup file name');
  return name;
}

const PLAIN_ERRORS = {
  NoSuchBucket: 'There is no bucket with this name. Check the spelling and the region.',
  InvalidAccessKeyId: 'The access key ID is not recognised.',
  SignatureDoesNotMatch: 'The secret access key is wrong.',
  AccessDenied: 'These keys are not allowed to do this. They need to list, read, write and delete in the bucket.',
  Forbidden: 'These keys are not allowed to do this. They need to list, read, write and delete in the bucket.',
  PermanentRedirect: 'The bucket is in another region.',
  AuthorizationHeaderMalformed: 'The bucket is in another region.',
  CredentialsProviderError: 'No access key was given, and this server has no AWS role to use instead.',
  ENOTFOUND: 'The storage address could not be found.',
  ECONNREFUSED: 'The storage address refused the connection.',
  TimeoutError: 'The storage did not answer in time.',
};

/** What went wrong, in words an operator can act on. */
function explain(error) {
  const known = PLAIN_ERRORS[error?.name] || PLAIN_ERRORS[error?.Code] || PLAIN_ERRORS[error?.code];
  if (known) return known;
  if (error?.$metadata?.httpStatusCode === 403) return PLAIN_ERRORS.AccessDenied;
  return error?.message || 'The storage could not be reached';
}

const plain = (error) => Object.assign(new Error(explain(error)), { cause: error });

function createClient({ region, endpoint, accessKeyId, secretAccessKeyEncrypted }) {
  return new S3Client({
    region: region || 'us-east-1',
    // Without keys the SDK looks for the server's own AWS role.
    ...(accessKeyId ? { credentials: { accessKeyId, secretAccessKey: decrypt(secretAccessKeyEncrypted) } } : {}),
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
    // Many S3-compatible stores reject the newer optional checksums. Every copy is checked by SHA-256 instead.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 3,
    requestHandler: { connectionTimeout: 10_000, socketTimeout: 120_000 },
  });
}

/** A bucket on Amazon S3, or on any store that speaks the same protocol (set `endpoint`). */
function createS3Destination(config, { client = createClient(config) } = {}) {
  const { bucket, prefix = '' } = config;
  const base = prefix ? `${prefix}/` : '';
  const at = (name) => ({ Bucket: bucket, Key: `${base}${safeName(name)}` });

  async function list(start = '') {
    const out = [];
    try {
      for await (const page of paginateListObjectsV2({ client }, { Bucket: bucket, Prefix: `${base}${start}` })) {
        for (const object of page.Contents || []) {
          const name = object.Key.slice(base.length);
          if (SAFE_NAME.test(name)) out.push({ name, bytes: object.Size, modifiedAt: object.LastModified });
        }
      }
    } catch (error) { throw plain(error); }
    return out.sort((a, b) => (a.name < b.name ? 1 : -1));
  }

  return {
    type: 's3',
    describe: () => `s3://${bucket}/${base}`,
    /** The file appears in the bucket only once every part has arrived; a failed upload is cancelled. */
    async put(name, readable) {
      const hash = crypto.createHash('sha256');
      let bytes = 0;
      const body = new Transform({
        transform(chunk, _encoding, done) { hash.update(chunk); bytes += chunk.length; done(null, chunk); },
      });
      const upload = new Upload({ client, params: { ...at(name), Body: body, ContentType: 'application/gzip' }, partSize: PART_BYTES, queueSize: 2 });
      const reading = pipeline(readable, body);
      const sending = upload.done().catch((error) => {
        // Stop reading the database when the storage gives up.
        body.destroy(error);
        throw error;
      });
      const [read, sent] = await Promise.allSettled([reading, sending]);
      if (sent.status === 'rejected' || read.status === 'rejected') {
        await upload.abort().catch(() => {});
        throw plain(sent.status === 'rejected' ? sent.reason : read.reason);
      }
      return { bytes, sha256: hash.digest('hex') };
    },
    get(name) {
      const command = new GetObjectCommand(at(name));
      const out = new PassThrough();
      client.send(command)
        .then(({ Body }) => pipeline(Body, out))
        .catch((error) => out.destroy(plain(error)));
      return out;
    },
    list,
    async remove(name) {
      try { await client.send(new DeleteObjectCommand(at(name))); }
      catch (error) { throw plain(error); }
    },
    /** Writes, lists, reads back and removes a small file: everything a backup needs to be allowed to do. */
    async test() {
      const name = `icp-write-test-${Date.now()}`;
      let written = false;
      try {
        await client.send(new PutObjectCommand({ ...at(name), Body: 'ok' }));
        written = true;
        const { Body } = await client.send(new GetObjectCommand(at(name)));
        if ((await Body.transformToString()) !== 'ok') return { ok: false, message: 'Wrote a test file but could not read it back' };
        if (!(await list(name)).length) return { ok: false, message: 'Wrote a test file but could not find it in the list' };
        await client.send(new DeleteObjectCommand(at(name)));
        written = false;
        return { ok: true, message: 'Wrote, read and removed a test file' };
      } catch (error) {
        return { ok: false, message: explain(error) };
      } finally {
        if (written) await client.send(new DeleteObjectCommand(at(name))).catch(() => {});
      }
    },
  };
}

module.exports = { createS3Destination, explain };
