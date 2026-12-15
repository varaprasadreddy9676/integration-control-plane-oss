'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function safeName(name) {
  if (typeof name !== 'string' || !SAFE_NAME.test(name)) throw new Error('Invalid backup file name');
  return name;
}

/** A folder on this machine (or a mounted drive). Files are written under a temporary name, then renamed. */
function createLocalDestination({ path: dir }) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('The backup folder must be a full path');
  const file = (name) => path.join(dir, safeName(name));
  return {
    type: 'local',
    describe: () => dir,
    async put(name, readable) {
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      const target = file(name);
      const temp = `${target}.part`;
      const hash = crypto.createHash('sha256');
      let bytes = 0;
      readable.on('data', (chunk) => { hash.update(chunk); bytes += chunk.length; });
      try {
        await pipeline(readable, fs.createWriteStream(temp, { mode: 0o600 }));
        await fs.promises.rename(temp, target);
      } catch (error) {
        await fs.promises.rm(temp, { force: true });
        throw error;
      }
      return { bytes, sha256: hash.digest('hex') };
    },
    get(name) { return fs.createReadStream(file(name)); },
    async list(prefix = '') {
      let names;
      try { names = await fs.promises.readdir(dir); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      const out = [];
      for (const name of names) {
        if (!SAFE_NAME.test(name) || !name.startsWith(prefix) || name.endsWith('.part')) continue;
        const stat = await fs.promises.stat(path.join(dir, name));
        if (stat.isFile()) out.push({ name, bytes: stat.size, modifiedAt: stat.mtime });
      }
      return out.sort((a, b) => (a.name < b.name ? 1 : -1));
    },
    async remove(name) { await fs.promises.rm(file(name), { force: true }); },
    /** Writes, reads back and removes a small file; says in plain words what is wrong if it cannot. */
    async test() {
      const name = `.icp-write-test-${Date.now()}`;
      try {
        await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
        await fs.promises.writeFile(path.join(dir, name), 'ok');
        const back = await fs.promises.readFile(path.join(dir, name), 'utf8');
        await fs.promises.rm(path.join(dir, name), { force: true });
        if (back !== 'ok') return { ok: false, message: 'Wrote a test file but could not read it back' };
        const stat = await fs.promises.statfs(dir);
        return { ok: true, message: 'Folder is writable', freeBytes: Number(stat.bavail) * Number(stat.bsize) };
      } catch (error) {
        return { ok: false, message: `Cannot write to this folder: ${error.code || error.message}` };
      }
    },
  };
}

module.exports = { createLocalDestination };
