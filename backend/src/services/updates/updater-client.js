'use strict';

const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const STALL_MS = 3 * 60 * 1000; // the host updater reports every 30 s while it works
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const LOG_LINES = 150;

class UpdaterError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Talks to the host updater through a shared folder: we write request.txt, it writes status.json
 * and update.log. The app never controls Docker itself; the host service does the work.
 */
function createUpdaterClient({ dir = process.env.UPDATER_DIR || '/updater', now = Date.now } = {}) {
  const file = (name) => path.join(dir, name);

  async function readStatus() {
    try {
      return JSON.parse(await fs.readFile(file('status.json'), 'utf8'));
    } catch {
      return null; // missing folder, no updater installed, or a half-written file
    }
  }

  function classify(status) {
    const working = status && ['checking', 'applying', 'restarting'].includes(status.state);
    const age = status?.heartbeatAt ? now() - Date.parse(status.heartbeatAt) : Infinity;
    const stalled = Boolean(working) && !(age < STALL_MS);
    return { busy: Boolean(working) && !stalled, stalled };
  }

  async function overview() {
    const status = await readStatus();
    if (!status) return { installed: false, busy: false, stalled: false };
    return { installed: true, ...status, ...classify(status) };
  }

  async function log() {
    try {
      const text = await fs.readFile(file('update.log'), 'utf8');
      return { lines: text.split('\n').filter(Boolean).slice(-LOG_LINES) };
    } catch {
      return { lines: [] };
    }
  }

  async function request(action, { target = '', by = '' } = {}) {
    const current = await overview();
    if (!current.installed) throw new UpdaterError('The updater is not installed on this server', 409);
    if (current.busy) throw new UpdaterError('An update or check is already running', 409);
    if (target && !SHA_PATTERN.test(target)) throw new UpdaterError('Target must be a full commit id', 400);
    if (action === 'apply') {
      if (!current.latest?.sha) throw new UpdaterError('Check for updates first', 409);
      if (target && target !== current.latest.sha) {
        throw new UpdaterError('A newer version appeared since you looked. Check again', 409);
      }
    }
    const id = crypto.randomBytes(12).toString('hex');
    const requester = String(by).replace(/[^A-Za-z0-9@._+-]/g, '').slice(0, 80);
    const body = `id=${id}\naction=${action}\ntarget=${action === 'apply' ? current.latest.sha : ''}\nby=${requester}\n`;
    // Written in place (not renamed) so the host's file watcher sees exactly one change.
    await fs.writeFile(file('request.txt'), body, { mode: 0o660 });
    return { requested: true, id };
  }

  return { overview, log, request };
}

module.exports = { createUpdaterClient, UpdaterError };
