'use strict';

const express = require('express');
const asyncHandler = require('../utils/async-handler');
const auth = require('../middleware/auth');
const mongodb = require('../mongodb');
const settingsStore = require('../services/backups/settings');
const { createDestination, destinationTypes } = require('../services/backups/destinations');
const { resolveInstanceAlertOrg } = require('../services/instance-alert-org');
const instanceSettings = require('../services/instance-settings');
const { withTimeoutFallback } = require('../services/dependency-health');

const STORAGE_ANSWER_MS = 8000; // the screen still opens when the backup storage is slow or down

/** Backups screen: settings, "Back up now", recent runs. Instance-wide, so super admins only. */
/** The organization whose Alert Center gets backup alerts; null when none can be found. */
async function alertOrgOf(db) {
  try {
    const values = await instanceSettings.getEffectiveValues(db);
    return await resolveInstanceAlertOrg({ db, setting: values.instanceAlertOrgId });
  } catch (_error) {
    return null;
  }
}

/** What could be restored, or why the storage could not be read (never mistaken for "no backups"). */
function readRestorePoints(scheduler) {
  const reading = scheduler.restorePoints().then(
    (restorePoints) => ({ restorePoints, destinationError: null }),
    (error) => ({ restorePoints: [], destinationError: error.message })
  );
  return withTimeoutFallback(reading, STORAGE_ANSWER_MS, { restorePoints: [], destinationError: 'The storage did not answer in time.' });
}

function createBackupsRouter({ getScheduler }) {
  const router = express.Router();
  router.use(auth.requireRole(['SUPER_ADMIN']));

  async function overview() {
    const db = mongodb.getDb();
    const [settings, status, runs, restores, cleanups, stored, alertOrgId] = await Promise.all([
      settingsStore.load(db),
      getScheduler().status(),
      db.collection('backup_runs').find({}).sort({ startedAt: -1 }).limit(20).toArray(),
      db.collection('backup_restores').find({}).sort({ startedAt: -1 }).limit(5).toArray(),
      db.collection('backup_cleanups').find({}).sort({ at: -1 }).limit(5).toArray(),
      readRestorePoints(getScheduler()),
      alertOrgOf(db),
    ]);
    // The nightly time is on the server's clock, so the screen can say what that is for the person reading it.
    const serverUtcOffsetMinutes = -new Date().getTimezoneOffset();
    return { settings: settingsStore.publicView(settings), destinationTypes, serverUtcOffsetMinutes, ...status, runs, restores, cleanups, ...stored, alertOrgId };
  }

  router.get('/', asyncHandler(async (_req, res) => res.json(await overview())));

  router.put('/settings', asyncHandler(async (req, res) => {
    const saved = await settingsStore.save(mongodb.getDb(), req.body, req.user?.email);
    await getScheduler().arm();
    res.json({ settings: settingsStore.publicView(saved) });
  }));

  router.post('/test-destination', asyncHandler(async (req, res) => {
    const current = await settingsStore.load(mongodb.getDb());
    const candidate = settingsStore.validate({ destination: req.body?.destination || current.destination }, current).destination;
    res.json(await createDestination(candidate).test());
  }));

  router.post('/run', asyncHandler(async (_req, res) => {
    const { started } = getScheduler().start({ trigger: 'manual' });
    res.status(started ? 202 : 409).json({ started, message: started ? 'Backup started' : 'A backup is already running' });
  }));

  // Restore: into a separate preview copy first, or (live) adding back what is missing. Never overwrites or deletes.
  router.post('/restore', asyncHandler(async (req, res) => {
    const live = req.body?.live === true;
    if (live && req.body?.confirm !== true) return res.status(400).json({ error: 'Confirm that you want to add missing records back into live data' });
    const { started } = getScheduler().startRestore({ live });
    res.status(started ? 202 : 409).json({ started, message: started ? 'Restore started' : 'A backup or restore is already running' });
  }));

  router.delete('/restore/preview', asyncHandler(async (_req, res) => {
    await getScheduler().removePreview();
    res.json({ removed: true });
  }));

  router.get('/cleanup/preview', asyncHandler(async (_req, res) => res.json({ preview: await getScheduler().previewCleanup() })));

  router.post('/cleanup/run', asyncHandler(async (_req, res) => res.json({ cleanup: await getScheduler().cleanupNow() })));

  router.get('/runs', asyncHandler(async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    res.json({ runs: await mongodb.getDb().collection('backup_runs').find({}).sort({ startedAt: -1 }).limit(limit).toArray() });
  }));

  return router;
}

module.exports = { createBackupsRouter };
