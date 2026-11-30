'use strict';

const express = require('express');
const { isEnabled, handleDemoRequest, MAX_BODY_BYTES } = require('../examples/demo-target');

const router = express.Router();
router.use((req, res, next) => {
  if (!isEnabled()) return res.status(404).json({ error: 'Not found' });
  next();
});
router.post(['/echo', '/flaky', '/slow'], express.raw({ type: '*/*', limit: MAX_BODY_BYTES }), async (req, res) => {
  const result = await handleDemoRequest({ url: `http://demo.invalid${req.originalUrl}`, method: req.method, body: req.body, headers: req.headers });
  if (!result) return res.status(404).json({ error: 'Not found' });
  res.status(result.status).set(result.headers).send(result.body);
});
router.all('*', (_req, res) => res.status(404).json({ error: 'Not found' }));

module.exports = router;
