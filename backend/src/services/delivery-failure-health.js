'use strict';

/**
 * Alerts when an integration's DELIVERIES keep failing, even while its event
 * source is healthy: services/event-source-health.js only watches whether a
 * source is still producing events, not whether they are being delivered.
 *
 * data/delivery.js keeps, for every integration, how many deliveries failed in
 * a row and since when (4xx answers included; they never open the circuit).
 * An integration is alerted once it has been failing for FAILING_ALERT_AFTER_MS
 * with at least MIN_FAILURES in a row, and once more when it recovers. The open
 * alert is a stored episode, so restarts and a second process do not repeat it.
 */

const { formatDuration } = require('../utils/format-duration');

const FAILING_ALERT_AFTER_MS = 60 * 60 * 1000; // longer than the source watcher's 30 min: a single bad delivery batch is normal, sustained failure across circuit-breaker retries is not.
const MIN_FAILURES = 3;
const EPISODE = 'integration-failing';

/**
 * @param {{
 *   listCandidates: (alertedIds: string[]) => Promise<Array<{id, orgId, name, failuresInARow, failingSince, lastFailureMessage}>>,
 *   episodes: { openEpisode: Function, closeEpisode: Function, listEpisodes: Function },
 *   recordAlert: (orgId: number, alert: object) => Promise<unknown>,
 *   log: (level: string, message: string, meta?: object) => void,
 *   notify?: (orgId: number, alert: object) => Promise<unknown>,
 *   now?: () => number,
 *   alertAfterMs?: number,
 *   minFailures?: number,
 * }} deps
 * notify sends the alert to people (email); recordAlert only writes the Alert Center.
 */
function createDeliveryFailureHealthWatcher({
  listCandidates,
  episodes,
  recordAlert,
  log,
  notify = async () => undefined,
  now = () => Date.now(),
  alertAfterMs = FAILING_ALERT_AFTER_MS,
  minFailures = MIN_FAILURES,
}) {
  async function raise(orgId, alert) {
    try {
      await recordAlert(orgId, { channel: 'SYSTEM', recipients: [], ...alert });
    } catch (error) {
      log('error', 'Could not record delivery failure health alert', { orgId, error: error.message });
    }
    try {
      await notify(orgId, alert);
    } catch (error) {
      log('error', 'Could not send delivery failure health alert', { orgId, error: error.message });
    }
  }

  async function alertFailing(integration, since, current) {
    if (!(await episodes.openEpisode(EPISODE, integration.id, { since: new Date(since), orgId: integration.orgId }))) return;
    const subject = `Integration deliveries failing: ${integration.name} has failed every delivery for ${formatDuration(current - since)}`;
    log('error', subject, { orgId: integration.orgId, integrationId: integration.id, error: integration.lastFailureMessage });
    await raise(integration.orgId, {
      type: 'INTEGRATION_DELIVERY_FAILING',
      status: 'FAILED',
      subject,
      errorMessage: integration.lastFailureMessage || 'Unknown error',
      payload: { integrationId: integration.id, integrationName: integration.name },
      windowStart: new Date(since),
      windowEnd: new Date(current),
    });
  }

  async function alertRecovered(integration, episode, current) {
    if (!(await episodes.closeEpisode(EPISODE, integration.id))) return;
    const subject = `Integration deliveries recovered: ${integration.name}`;
    log('info', subject, { orgId: integration.orgId, integrationId: integration.id });
    await raise(integration.orgId, {
      type: 'INTEGRATION_DELIVERY_RECOVERED',
      status: 'RESOLVED',
      subject,
      payload: { integrationId: integration.id, integrationName: integration.name },
      windowStart: new Date(episode.since),
      windowEnd: new Date(current),
    });
  }

  /** Resolves to the time the next integration reaches the limit, or null. */
  async function check() {
    const open = new Map((await episodes.listEpisodes(EPISODE)).map((episode) => [episode.ref, episode]));
    const candidates = await listCandidates([...open.keys()]);
    const current = now();
    let nextDueAt = null;

    for (const integration of candidates) {
      let episode = open.get(integration.id);
      open.delete(integration.id);
      const since = integration.failingSince ? new Date(integration.failingSince).getTime() : null;

      // Working again, or it worked in between and a new run of failures has begun.
      if (episode && (since === null || since > new Date(episode.since).getTime())) {
        await alertRecovered(integration, episode, current);
        episode = null;
      }
      if (episode || since === null || integration.failuresInARow < minFailures) continue;
      if (current - since >= alertAfterMs) await alertFailing(integration, since, current);
      else nextDueAt = Math.min(nextDueAt ?? Infinity, since + alertAfterMs);
    }

    // A deactivated or deleted integration is dropped without a recovered
    // alert — it stopped failing because it stopped running, not because
    // whatever was wrong got fixed.
    for (const id of open.keys()) await episodes.closeEpisode(EPISODE, id);
    return nextDueAt;
  }

  return { check };
}

module.exports = { createDeliveryFailureHealthWatcher, FAILING_ALERT_AFTER_MS, MIN_FAILURES };
