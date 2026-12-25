'use strict';

const data = require('../data');
const { log } = require('../logger');
const { sleep } = require('./event-utils');

// Waits before writing the log of an accepted send again.
const RETRY_DELAYS_MS = [200, 1000];

/**
 * Write the log row of one attempt. When the partner accepted the message (SUCCESS), a failed write is
 * repeated a few times: only the write, never the send. Throws when it still fails; the caller must then
 * report the send as accepted all the same.
 */
async function recordAttemptLog(orgId, row) {
  const delays = row.status === 'SUCCESS' ? RETRY_DELAYS_MS : [];
  for (let attempt = 0; ; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await data.recordLog(orgId, row);
    } catch (error) {
      if (attempt >= delays.length) throw error;
      log('error', 'The message was accepted, but its log could not be written; writing the log again', {
        orgId, integrationId: row.integrationConfigId, eventId: row.eventId, traceId: row.traceId, attempt: attempt + 1, error: error.message,
      });
      // eslint-disable-next-line no-await-in-loop
      await sleep(delays[attempt]);
    }
  }
}

module.exports = { recordAttemptLog, RETRY_DELAYS_MS };
