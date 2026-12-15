'use strict';

const config = require('../config');

// One source of truth: config.sending.paused (from SENDING_PAUSED at startup).
function isSendingPaused() { return Boolean(config.sending && config.sending.paused); }
function setSendingPausedForTests(value) { config.sending = { ...(config.sending || {}), paused: Boolean(value) }; }

function assertSendingAllowed(action = 'send') {
  if (!isSendingPaused()) return;
  const error = new Error('Sending is paused on this instance');
  error.code = 'SENDING_PAUSED';
  error.statusCode = 503;
  error.action = action;
  throw error;
}

function sendingPausedResponse(res) {
  return res.status(503).json({ error: 'Sending is paused on this instance', code: 'SENDING_PAUSED' });
}

module.exports = { assertSendingAllowed, sendingPausedResponse, isSendingPaused, setSendingPausedForTests };
