'use strict';

const express = require('express');
const asyncHandler = require('../utils/async-handler');
const auth = require('../middleware/auth');
const mongodb = require('../mongodb');
const settingsStore = require('../services/backups/settings');
const { createDestination, destinationTypes } = require('../services/backups/destinations');

/** Backups screen: settings, "Back up now", recent runs. Instance-wide, so super admins only. */
function createBackupsRouter({ getScheduler }) {
  const router = express.Router();
  router.use(auth.requireRole(['SUPER_ADMIN']));

  async function overview() {
    const db = mongodb.getDb();
    const [settings, status, runs] = await Promise.all([
      settingsStore.load(db),
      getScheduler().status(),
      db.collection('backup_runs').find({}).sort({ startedAt: -1 }).limit(20).toArray(),
    ]);
    return { settings, destinationTypes, ...status, runs };
  }

  router.get('/', asyncHandler(async (_req, res) => res.json(await overview())));

  router.put('/settings', asyncHandler(async (req, res) => {
    const saved = await settingsStore.save(mongodb.getDb(), req.body, req.user?.email);
    await getScheduler().arm();
    res.json({ settings: saved });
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

  router.get('/runs', asyncHandler(async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    res.json({ runs: await mongodb.getDb().collection('backup_runs').find({}).sort({ startedAt: -1 }).limit(limit).toArray() });
  }));

  return router;
}

module.exports = { createBackupsRouter };
