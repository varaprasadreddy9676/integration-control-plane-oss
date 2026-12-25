'use strict';

/**
 * Starts the checks that turn trouble into alerts: integrations that keep
 * failing, a growing dead-letter queue, events that were never finished, and
 * stopped workers. Each has its own trigger, so none depends on the console's
 * "Realtime updates" setting.
 */

const { createMongoChangeWakeup } = require('./mongo-change-wakeup');
const { createThrottledCheck } = require('./throttled-check');
const { createDeliveryFailureHealthWatcher } = require('./delivery-failure-health');
const { createDlqBacklogWatcher } = require('./dlq-backlog-health');
const { createUnfinishedEventsWatcher } = require('./unfinished-events');
const { createWorkerHealthWatcher } = require('./worker-health');

function startAlertChecks({
  data,
  countBacklogByOrg,
  episodes = require('../data/alert-episodes'),
  getDb,
  raise,
  sendAlertEmail,
  resolveOrg,
  getWorkers,
  isPaused,
  log,
  createWakeup = createMongoChangeWakeup,
}) {
  const failing = createDeliveryFailureHealthWatcher({
    listCandidates: (alertedIds) => data.listFailingOrAlertedIntegrations(alertedIds),
    episodes,
    // Alert Center plus the org's alert channels (Slack, email lists, webhooks…).
    recordAlert: raise,
    // Also the org's failure-report email.
    notify: async (orgId, alert) => {
      const result = await sendAlertEmail(orgId, alert);
      if (!result.sent) log('warn', 'Integration alert not emailed', { orgId, reason: result.reason });
    },
    log,
  });
  const backlog = createDlqBacklogWatcher({
    countBacklogByOrg,
    lastAlertType: (orgId) => data.latestAlertType(orgId, ['DLQ_BACKLOG', 'DLQ_BACKLOG_CLEARED']),
    episodes,
    raise,
    log,
  });
  // Events received but never finished (dropped mid-way) raise an alert.
  const unfinished = createUnfinishedEventsWatcher({ getDb, recordAlert: raise, log });
  const workers = createWorkerHealthWatcher({ getStatus: getWorkers, episodes, resolveOrg, raise, isPaused, log });

  const failingCheck = createThrottledCheck({ name: 'delivery failures', check: failing.check });
  const backlogCheck = createThrottledCheck({ name: 'dead-letter queue backlog', check: backlog.check });

  const wakeups = [
    // Only changes to the failure count, not every delivery or edit. A server that does not
    // report changed fields for such an update reports the whole document replaced.
    createWakeup({
      collection: 'integration_configs',
      checkpointId: 'alert-delivery-failures',
      pipeline: [{ $match: { $or: [{ 'updateDescription.updatedFields.failuresInARow': { $exists: true } }, { operationType: 'replace' }] } }],
      onChange: async () => failingCheck.trigger(),
    }),
    createWakeup({
      collection: 'failed_deliveries',
      checkpointId: 'alert-dlq-backlog',
      pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace', 'delete'] } } }],
      onChange: async () => backlogCheck.trigger(),
    }),
    createWakeup({
      collection: 'event_audit',
      checkpointId: 'alert-unfinished-events',
      pipeline: [{ $match: { operationType: 'insert' } }],
      onChange: async () => unfinished.poke(),
    }),
  ];

  failingCheck.trigger();
  backlogCheck.trigger();
  void unfinished.start();
  workers.start();
  for (const wakeup of wakeups) wakeup.start();

  return async function stopAlertChecks() {
    workers.stop();
    unfinished.stop();
    await Promise.all([failingCheck.stop(), backlogCheck.stop(), ...wakeups.map((wakeup) => wakeup.stop())]);
  };
}

module.exports = { startAlertChecks };
