'use strict';

const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { BlobServiceClient, StorageSharedKeyCredential } = require('@azure/storage-blob');
const { decrypt } = require('../../../utils/secret-crypto');

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// Sizes are not known in advance, so files go up in blocks. Azure allows 50,000 blocks: 16 MB each is 800 GB a file.
const BLOCK_BYTES = 16 * 1024 * 1024;
const IDLE_MS = 5 * 60 * 1000;
const TEST_MS = 30 * 1000;

function safeName(name) {
  if (typeof name !== 'string' || !SAFE_NAME.test(name)) throw new Error('Invalid backup file name');
  return name;
}

const NOT_ALLOWED = 'The storage account does not allow this. Check the access key, the network rules of the account, and that access with account keys is on.';
const PLAIN_ERRORS = {
  ContainerNotFound: 'There is no container with this name in the storage account.',
  ContainerBeingDeleted: 'This container is being deleted.',
  AuthenticationFailed: 'The access key is wrong for this storage account.',
  AuthorizationFailure: NOT_ALLOWED,
  AuthorizationPermissionMismatch: NOT_ALLOWED,
  KeyBasedAuthenticationNotPermitted: NOT_ALLOWED,
  AccountIsDisabled: 'This storage account is disabled.',
  BlobNotFound: 'This backup file is no longer in the container.',
  ENOTFOUND: 'There is no storage account with this name. Check the spelling.',
  ECONNREFUSED: 'The storage address refused the connection.',
  AbortError: 'The storage did not answer in time.',
};

/** What went wrong, in words an operator can act on. */
function explain(error) {
  const known = PLAIN_ERRORS[error?.code] || PLAIN_ERRORS[error?.details?.errorCode] || PLAIN_ERRORS[error?.name];
  if (known) return known;
  // The library wraps network errors and keeps the original code only in the text.
  const network = /\b(ENOTFOUND|ECONNREFUSED)\b/.exec(error?.message || '');
  if (network) return PLAIN_ERRORS[network[1]];
  if (error?.statusCode === 403) return NOT_ALLOWED;
  // Azure adds request ids and times on the lines after the first.
  return String(error?.message || '').split('\n')[0].trim() || 'The storage could not be reached';
}

const plain = (error) => Object.assign(new Error(explain(error)), { cause: error });

/**
 * Runs one storage call and gives up when nothing has moved for a while: the library itself waits for ever
 * on a silent connection. The call gets the signal to pass on, and `moved` to report progress.
 */
async function guarded(ms, call) {
  const controller = new AbortController();
  let timer;
  const moved = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), ms);
  };
  moved();
  try { return await call(controller.signal, moved); }
  finally { clearTimeout(timer); }
}

function createClient({ account, container, endpoint, accountKeyEncrypted }) {
  const credential = new StorageSharedKeyCredential(account, decrypt(accountKeyEncrypted));
  const service = new BlobServiceClient(endpoint || `https://${account}.blob.core.windows.net`, credential, {
    retryOptions: { maxTries: 3, retryDelayInMs: 1000, maxRetryDelayInMs: 8000 },
  });
  return service.getContainerClient(container);
}

/** A container in Azure Blob Storage. */
function createAzureDestination(config, { client = createClient(config), idleMs = IDLE_MS } = {}) {
  const { account, container, prefix = '' } = config;
  const base = prefix ? `${prefix}/` : '';
  const blob = (name) => client.getBlockBlobClient(`${base}${safeName(name)}`);

  async function list(start = '') {
    const out = [];
    try {
      await guarded(idleMs, async (abortSignal, moved) => {
        for await (const item of client.listBlobsFlat({ prefix: `${base}${start}`, abortSignal })) {
          moved();
          const name = item.name.slice(base.length);
          if (SAFE_NAME.test(name)) out.push({ name, bytes: item.properties.contentLength, modifiedAt: item.properties.lastModified });
        }
      });
    } catch (error) { throw plain(error); }
    return out.sort((a, b) => (a.name < b.name ? 1 : -1));
  }

  return {
    type: 'azure',
    describe: () => `azure://${account}/${container}/${base}`,
    /**
     * The file appears in the container only once every block has arrived; Azure drops the blocks of a failed upload.
     * Blocks are sent here, not with the library's uploadStream: that one ignores the abort signal and can hang.
     */
    async put(name, readable) {
      const target = blob(name);
      const hash = crypto.createHash('sha256');
      const blockIds = [];
      let bytes = 0;
      let waiting = [];
      let waitingBytes = 0;
      const send = async () => {
        const block = Buffer.concat(waiting, waitingBytes);
        waiting = [];
        waitingBytes = 0;
        const id = Buffer.from(String(blockIds.length).padStart(8, '0')).toString('base64');
        await guarded(idleMs, (abortSignal, moved) => target.stageBlock(id, block, block.length, { abortSignal, onProgress: moved }));
        blockIds.push(id);
      };
      try {
        // Leaving this loop with an error also stops reading the database.
        for await (const chunk of readable) {
          hash.update(chunk);
          bytes += chunk.length;
          waiting.push(chunk);
          waitingBytes += chunk.length;
          if (waitingBytes >= BLOCK_BYTES) await send();
        }
        if (waitingBytes) await send();
        await guarded(idleMs, (abortSignal) => target.commitBlockList(blockIds, { abortSignal, blobHTTPHeaders: { blobContentType: 'application/gzip' } }));
      } catch (error) { throw plain(error); }
      return { bytes, sha256: hash.digest('hex') };
    },
    get(name) {
      const source = blob(name);
      let onMove = () => {};
      const out = new Transform({ transform(chunk, _encoding, done) { onMove(); done(null, chunk); } });
      guarded(idleMs, async (abortSignal, moved) => {
        onMove = moved;
        const { readableStreamBody } = await source.download(0, undefined, { abortSignal });
        await pipeline(readableStreamBody, out);
      }).catch((error) => out.destroy(plain(error)));
      return out;
    },
    list,
    async remove(name) {
      try { await guarded(idleMs, (abortSignal) => blob(name).deleteIfExists({ abortSignal })); }
      catch (error) { throw plain(error); }
    },
    /** Writes, lists, reads back and removes a small file: everything a backup needs to be allowed to do. */
    async test() {
      const name = `icp-write-test-${Date.now()}`;
      const target = blob(name);
      const abortSignal = AbortSignal.timeout(TEST_MS);
      let written = false;
      try {
        await target.upload('ok', 2, { abortSignal });
        written = true;
        if ((await target.downloadToBuffer(0, undefined, { abortSignal })).toString() !== 'ok') return { ok: false, message: 'Wrote a test file but could not read it back' };
        if (!(await list(name)).length) return { ok: false, message: 'Wrote a test file but could not find it in the list' };
        await target.delete({ abortSignal });
        written = false;
        return { ok: true, message: 'Wrote, read and removed a test file' };
      } catch (error) {
        return { ok: false, message: explain(error) };
      } finally {
        if (written) await target.deleteIfExists({ abortSignal: AbortSignal.timeout(TEST_MS) }).catch(() => {});
      }
    },
  };
}

module.exports = { createAzureDestination, explain };
