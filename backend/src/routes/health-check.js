'use strict';

const express = require('express');
const asyncHandler = require('../utils/async-handler');
const auth = require('../middleware/auth');

/** Settings, Health check: run the post-restart check and see earlier results. Super admins only. */
function createHealthCheckRouter({ runner }) {
  const router = express.Router();
  router.use(auth.requireRole(['SUPER_ADMIN']));

  router.get('/', asyncHandler(async (_req, res) => res.json(await runner.overview())));

  router.post('/run', asyncHandler(async (req, res) => {
    const result = await runner.start({ by: req.user?.email || '' });
    if (!result.started) return res.status(409).json({ error: 'A check is already running', running: true });
    if (result.running) return res.status(202).json({ running: true, id: result.id });
    return res.json({ run: result.run });
  }));

  return router;
}

module.exports = { createHealthCheckRouter };
