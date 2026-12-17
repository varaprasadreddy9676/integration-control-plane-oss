'use strict';

const crypto = require('crypto');
const { log } = require('../logger');

const COLLECTION = 'post_restart_check_runs';
const KEEP_RUNS = 20;
const SHOWN_RUNS = 10;
const OBSERVE_MS = 15000; // shorter than the 60 s the command-line check watches, so the screen answers in about 20 s
const WAIT_MS = 45000; // stay under a load balancer's 60 s request limit; a slower run finishes in the background

/**
 * Runs the post-restart check from the console and keeps the results, so they are still there after the
 * restart they were meant to check. One run at a time.
 */
function createCheckRunner({ getDb, runGate, observeMs = OBSERVE_MS, waitMs = WAIT_MS, now = () => new Date() }) {
  let running = null;

  async function store(doc) {
    try {
      const collection = getDb().collection(COLLECTION);
      await collection.insertOne(doc);
      const all = await collection.find({}).toArray();
      const old = all.sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt)).slice(KEEP_RUNS);
      for (const row of old) await collection.deleteMany({ _id: row._id });
    } catch (error) {
      log('warn', 'Could not store the health check result', { error: error.message });
    }
  }

  async function execute(id, startedAt, by) {
    let outcome;
    try {
      const result = await runGate({ observeMs });
      outcome = { status: result.ok ? 'passed' : 'failed', paused: Boolean(result.paused), checks: result.checks || [] };
    } catch (error) {
      outcome = { status: 'failed', paused: false, checks: [{ name: 'check', ok: false, detail: `Could not run: ${error.message}` }] };
    }
    const doc = { _id: id, startedAt, finishedAt: now(), by, ...outcome };
    await store(doc);
    return doc;
  }

  async function start({ by = '' } = {}) {
    if (running) return { started: false, running: true, id: running.id };
    const id = crypto.randomBytes(8).toString('hex');
    const promise = execute(id, now(), String(by).slice(0, 120)).finally(() => { running = null; });
    running = { id, promise };
    const waited = await Promise.race([promise, new Promise((resolve) => { const t = setTimeout(() => resolve(null), waitMs); t.unref?.(); })]);
    return waited ? { started: true, run: waited } : { started: true, running: true, id };
  }

  async function overview() {
    const runs = await getDb().collection(COLLECTION).find({}).toArray();
    runs.sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
    return { running: Boolean(running), runs: runs.slice(0, SHOWN_RUNS) };
  }

  return { start, overview };
}

module.exports = { createCheckRunner };
