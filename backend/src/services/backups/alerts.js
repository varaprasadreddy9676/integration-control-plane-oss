'use strict';

const { log } = require('../../logger');

const STATE_ID = 'alert';

function reason(result) {
  if (result.status === 'failed') return result.error || 'the backup did not complete';
  const bad = (result.items || []).filter((item) => item.check && !item.check.ok);
  return bad.map((item) => `${item.name}: ${item.check.message}`).join('; ') || 'a restore check did not match';
}

/**
 * Tells people when scheduled backups stop working, and when they work again. A problem stays "open" (stored,
 * so it survives a restart) until a good backup follows; every failed night alerts again.
 */
function createBackupAlerter({ getDb, raise, resolveOrg, now = () => new Date() }) {
  async function notify(result, trigger) {
    try {
      if (!result) return;
      const state = getDb().collection('backup_state');
      if (result.status === 'failed' || result.status === 'warning') {
        if (trigger !== 'schedule') return; // someone started it by hand and sees the result
        if (!(await state.findOne({ _id: STATE_ID }))) await state.insertOne({ _id: STATE_ID, since: now(), runId: result._id });
        const orgId = await resolveOrg();
        if (!orgId) { log('warn', 'A backup problem has no organization to alert'); return; }
        const failed = result.status === 'failed';
        await raise(orgId, {
          type: 'BACKUP_FAILED',
          status: 'FAILED',
          subject: failed ? 'The scheduled backup failed' : 'A backup was saved but could not be proven good',
          errorMessage: `${failed ? 'The backup did not complete' : 'The restore check did not match'}: ${reason(result)}. Open Settings, Backups to see the details.`,
          payload: { runId: result._id, status: result.status },
          windowEnd: now(),
        });
      } else if (result.status === 'ok') {
        if (!(await state.findOne({ _id: STATE_ID }))) return;
        await state.deleteMany({ _id: STATE_ID });
        const orgId = await resolveOrg();
        if (!orgId) return;
        await raise(orgId, {
          type: 'BACKUP_RECOVERED',
          status: 'RESOLVED',
          subject: 'Backups work again',
          payload: { runId: result._id },
          windowEnd: now(),
        });
      }
    } catch (error) {
      log('warn', 'Could not send the backup alert', { error: error.message });
    }
  }

  return { notify };
}

module.exports = { createBackupAlerter };
