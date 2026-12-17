'use strict';

const { createDueTimer } = require('../due-timer');
const { createDestination } = require('./destinations');
const { createRunner } = require('./runner');
const { createRestorer } = require('./restore');
const { previewCleanup, runCleanup } = require('./retention');
const settingsStore = require('./settings');
const { log } = require('../../logger');

/**
 * Runs the backup once a day at the time set on the Backups screen. One timer, armed for the
 * next run (never a fixed-interval poll); settings changes re-arm it.
 */
function createBackupScheduler({ getDb, onFinished, now = () => new Date() }) {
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

  // Tells whoever asked (the alerter) how a run ended. Never lets a problem there break a backup.
  async function finished(result, trigger) {
    try {
      await onFinished?.(result, trigger);
    } catch (error) {
      log('warn', 'Backup follow-up failed', { error: error.message });
    }
  }

  async function runNow(trigger) {
    const db = getDb();
    const settings = await settingsStore.load(db);
    const destination = createDestination(settings.destination);
    const scratchDb = db.client.db(`${db.databaseName}_backup_check`);
    const runner = createRunner({ db, scratchDb, destination, settings, now });
    const result = await runner.run({ trigger });
    lastResult = { status: result.status, at: now(), error: result.error };
    if (result.status === 'ok' && trigger === 'schedule' && settings.logRetentionDays) {
      await runCleanup(db, destination, { days: settings.logRetentionDays, now: now() })
        .catch((error) => log('error', 'Removing old logs failed', { error: error.message }));
    }
    if (result.status === 'failed' || result.status === 'warning') log('error', 'Backup did not complete cleanly', { status: result.status, error: result.error });
    else log('info', 'Backup finished', { status: result.status });
    await finished(result, trigger);
    return result;
  }

  /** Starts a run in the background; returns at once with a promise for the finished run. */
  function start({ trigger = 'manual' } = {}) {
    if (running) return { started: false, done: running };
    running = runNow(trigger).catch(async (error) => {
      log('error', 'Backup could not start', { error: error.message });
      lastResult = { status: 'failed', at: now(), error: error.message };
      const result = { status: 'failed', error: error.message };
      await finished(result, trigger);
      return result;
    }).finally(() => { running = null; });
    return { started: true, done: running };
  }

  function background(task, label) {
    if (running) return { started: false, done: running };
    running = task().catch((error) => {
      log('error', `${label} failed`, { error: error.message });
      return { status: 'failed', error: error.message };
    }).finally(() => { running = null; });
    return { started: true, done: running };
  }

  /** Puts the newest backups back: into a separate preview database, or (live) into the live one, adding only what is missing. */
  async function restoreTarget(live) {
    const db = getDb();
    const settings = await settingsStore.load(db);
    const restorer = createRestorer({ db, destination: createDestination(settings.destination), now });
    const targetName = live ? db.databaseName : `${db.databaseName}_restore_preview`;
    return restorer.run({ targetDb: live ? db : db.client.db(targetName), targetName, live });
  }

  async function restorePoints() {
    const db = getDb();
    const settings = await settingsStore.load(db);
    return createRestorer({ db, destination: createDestination(settings.destination), now }).plan();
  }

  return {
    start,
    startRestore: ({ live = false } = {}) => background(() => restoreTarget(live), 'Restore'),
    restorePoints,
    async removePreview() { const db = getDb(); await db.client.db(`${db.databaseName}_restore_preview`).dropDatabase(); },
    async previewCleanup() {
      const db = getDb();
      const { logRetentionDays } = await settingsStore.load(db);
      return logRetentionDays ? previewCleanup(db, { days: logRetentionDays, now: now() }) : null;
    },
    async cleanupNow() {
      const db = getDb();
      const settings = await settingsStore.load(db);
      if (!settings.logRetentionDays) throw Object.assign(new Error('Turn on removing old logs first'), { statusCode: 400 });
      return runCleanup(db, createDestination(settings.destination), { days: settings.logRetentionDays, now: now() });
    },
    arm: () => timer.arm(),
    stop: () => timer.stop(),
    async status() {
      const settings = await settingsStore.load(getDb());
      return { running: Boolean(running), nextRunAt: settingsStore.nextRunAt(settings, now()), lastResult };
    },
  };
}

module.exports = { createBackupScheduler };
