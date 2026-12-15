const express = require('express');
const inboundIntegrationsRouter = require('./integrations');

const router = express.Router();
const { sendingPausedResponse } = require('../services/sending-guard');
const config = require('../config');

const runtimeHandler = inboundIntegrationsRouter.handleInboundRuntime;
const parseInboundRuntimeRequest = inboundIntegrationsRouter.parseInboundRuntimeRequest;

if (typeof runtimeHandler !== 'function' || typeof parseInboundRuntimeRequest !== 'function') {
  throw new Error('Inbound runtime handler is not available');
}

router.post('/:type', (req, res, next) => config.sending.paused ? sendingPausedResponse(res) : next(), parseInboundRuntimeRequest, runtimeHandler);
router.put('/:type', (req, res, next) => config.sending.paused ? sendingPausedResponse(res) : next(), parseInboundRuntimeRequest, runtimeHandler);
router.get('/:type', parseInboundRuntimeRequest, runtimeHandler);

module.exports = router;
