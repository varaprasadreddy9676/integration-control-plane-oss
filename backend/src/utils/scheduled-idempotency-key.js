'use strict';

const crypto = require('crypto');

function scheduledIdempotencyKey(scheduled, actionIndex = 0) {
  const generation = scheduled.sendGeneration || 1;
  return `sched-${crypto.createHash('sha256').update(`${scheduled.id}:${actionIndex}:${generation}`).digest('hex')}`;
}

module.exports = { scheduledIdempotencyKey };
