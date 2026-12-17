'use strict';

const express = require('express');
const asyncHandler = require('../utils/async-handler');
const auth = require('../middleware/auth');
const { log } = require('../logger');

/** Settings, Updates: look for a new version, install it, or restart the gateway. Instance-wide, so super admins only. */
function createUpdatesRouter({ client }) {
  const router = express.Router();
  router.use(auth.requireRole(['SUPER_ADMIN']));

  const handle = (action) => asyncHandler(async (req, res) => {
    const by = req.user?.email || '';
    const result = await client.request(action, { target: req.body?.target, by });
    log('info', `Update ${action} requested`, { by, requestId: result.id });
    res.status(202).json(result);
  });

  router.get('/', asyncHandler(async (_req, res) => res.json(await client.overview())));
  router.get('/log', asyncHandler(async (_req, res) => res.json(await client.log())));
  router.post('/check', handle('check'));
  router.post('/apply', handle('apply'));
  router.post('/restart', handle('restart'));

  return router;
}

module.exports = { createUpdatesRouter };
