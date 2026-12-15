'use strict';

const { createDueTimer } = require('../due-timer');
const { createDestination } = require('./destinations');
const { createRunner } = require('./runner');
const settingsStore = require('./settings');
const { log } = require('../../logger');

/**
 * Runs the backup once a day at the time set on the Backups screen. One timer, armed for the
 * next run (never a fixed-interval poll); settings changes re-arm it.
 */
function createBackupScheduler({ getDb, now = () => new Date() }) {
  let running = null;
  let lastResult = null;

  const timer = createDueTimer({
    name: 'backups',
    nextDueAt: async () => settingsStore.nextRunAt(await settingsStore.load(getDb()), now()),
    onDue: async () => {
      await start({ trigger: 'schedule' }).done;
      await timer.arm();
    },
  });

  async function runNow(trigger) {
    const db = getDb();
    const settings = await settingsStore.load(db);
    const destination = createDestination(settings.destination);
    const scratchDb = db.client.db(`${db.databaseName}_backup_check`);
    const runner = createRunner({ db, scratchDb, destination, settings, now });
    const result = await runner.run({ trigger });
    lastResult = { status: result.status, at: now(), error: result.error };
    if (result.status === 'failed' || result.status === 'warning') log('error', 'Backup did not complete cleanly', { status: result.status, error: result.error });
    else log('info', 'Backup finished', { status: result.status });
    return result;
  }

  /** Starts a run in the background; returns at once with a promise for the finished run. */
  function start({ trigger = 'manual' } = {}) {
    if (running) return { started: false, done: running };
    running = runNow(trigger).catch((error) => {
      log('error', 'Backup could not start', { error: error.message });
      lastResult = { status: 'failed', at: now(), error: error.message };
      return { status: 'failed', error: error.message };
    }).finally(() => { running = null; });
    return { started: true, done: running };
  }

  return {
    start,
    arm: () => timer.arm(),
    stop: () => timer.stop(),
    async status() {
      const settings = await settingsStore.load(getDb());
      return { running: Boolean(running), nextRunAt: settingsStore.nextRunAt(settings, now()), lastResult };
    },
  };
}

module.exports = { createBackupScheduler };
