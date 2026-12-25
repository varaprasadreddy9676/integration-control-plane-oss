'use strict';

/**
 * Alerts when failed deliveries pile up in an organization's dead-letter queue
 * (pending or retrying), and again when the backlog clears. One alert per
 * episode: it is raised at the threshold and cleared below half of it, so a
 * queue hovering around the threshold does not flap. The open alert is stored,
 * so a restart or a second process does not raise it again.
 */

const DEFAULT_THRESHOLD = Number(process.env.DLQ_ALERT_THRESHOLD) || 100;
const EPISODE = 'dlq-backlog';

function createDlqBacklogWatcher({ countBacklogByOrg, lastAlertType, episodes, raise, log, threshold = DEFAULT_THRESHOLD }) {
  /** Orgs whose alert history was read; alerts raised before episodes were stored are only found there. */
  const known = new Set();

  async function isOpen(orgId, stored) {
    if (stored.has(orgId)) return true;
    if (known.has(orgId)) return false;
    const open = (await lastAlertType(orgId)) === 'DLQ_BACKLOG';
    if (open) await episodes.openEpisode(EPISODE, orgId, { orgId });
    known.add(orgId);
    return open;
  }

  async function check() {
    const stored = new Set((await episodes.listEpisodes(EPISODE)).map((episode) => episode.orgId));
    const counts = await countBacklogByOrg();
    for (const orgId of new Set([...counts.keys(), ...stored])) {
      const count = counts.get(orgId) || 0;
      const alerted = await isOpen(orgId, stored);
      if (!alerted && count >= threshold) {
        if (!(await episodes.openEpisode(EPISODE, orgId, { orgId }))) continue;
        log('warn', 'Dead-letter queue backlog', { orgId, count });
        await raise(orgId, {
          type: 'DLQ_BACKLOG',
          status: 'FAILED',
          subject: `${count} failed deliveries are waiting in the dead-letter queue`,
          errorMessage: `The dead-letter queue holds ${count} deliveries waiting to be retried or resolved (alert threshold: ${threshold}).`,
          payload: { count },
          windowEnd: new Date(),
        });
      } else if (alerted && count < threshold / 2) {
        if (!(await episodes.closeEpisode(EPISODE, orgId))) continue;
        await raise(orgId, {
          type: 'DLQ_BACKLOG_CLEARED',
          status: 'RESOLVED',
          subject: `The dead-letter queue backlog has cleared (${count} waiting)`,
          payload: { count },
          windowEnd: new Date(),
        });
      }
    }
  }

  return { check };
}

module.exports = { createDlqBacklogWatcher, DEFAULT_THRESHOLD };
