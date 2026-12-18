'use strict';

const { normalizeStage, LIMITS } = require('./config');
const store = require('./store');
const jobs = require('./store/jobs');

/** Runtime-only projection of legacy actions into a durable deferred send chain. */
function mapActionsToStages(integration, delayMs = 0, triggerType = 'EVENT') {
  const actions = Array.isArray(integration.actions) ? integration.actions : [];
  const stages = [];
  for (let index = 0; index < actions.length; index += 1) {
    const action = actions[index] || {};
    const conditionId = `action_${index + 1}_condition`;
    const sendId = `action_${index + 1}_send`;
    const nextId = actions[index + 1] ? (actions[index + 1].condition ? `action_${index + 2}_condition` : `action_${index + 2}_send`) : null;
    if (action.condition) stages.push(normalizeStage({
      id: conditionId, name: `${action.name || `Action ${index + 1}`} condition`, hook: 'after_delivery', effect: 'observe',
      runner: { type: 'condition', config: { if: action.condition, then: 'continue', else: nextId ? `goto:${nextId}` : 'skip_rest', legacyActionCondition: true } },
    }));
    const targetUrl = action.targetUrl || integration.targetUrl;
    stages.push(normalizeStage({
      id: sendId, name: action.name || `Action ${index + 1}`, hook: 'after_delivery', effect: 'observe',
      runner: { type: 'send', config: {
        target: { url: targetUrl || 'https://invalid.invalid', method: action.httpMethod || integration.httpMethod || 'POST', body: '{{ event }}' },
        // The permanent id names the destination when the step runs, possibly after the actions were reordered.
        actionIndex: index, ...(action.id ? { actionId: action.id } : {}), triggerType,
        ...(index > 0 && delayMs > 0 ? { delay: { afterMilliseconds: delayMs } } : {}),
      } },
    }));
  }
  if (stages.length > LIMITS.maxStages) throw Object.assign(new Error(`Actions-as-steps is limited to ${LIMITS.maxStages} generated steps`), { code: 'TOO_MANY_STEPS' });
  return stages;
}

async function enqueueActionsAsSteps({ integration, evt, executionLogger, traceId, delayMs = 0, triggerType = 'EVENT' }) {
  const stages = mapActionsToStages(integration, delayMs, triggerType);
  if (!stages.length) return null;
  const orgId = evt.orgId || integration.orgId;
  const deliveryId = executionLogger && executionLogger.executionLogId;
  if (!deliveryId) throw Object.assign(new Error('A parent execution log is required for actions-as-steps'), { code: 'PARENT_LOG_UNAVAILABLE' });
  const hashes = {};
  for (const stage of stages) hashes[stage.id] = await store.definitions.saveDefinition(orgId, stage);
  const now = new Date();
  return jobs.createJob({
    orgId, deliveryId: String(deliveryId), stageId: stages[0].id, trigger: 'accepted', failureSeq: 0,
    ...(triggerType === 'SCHEDULED' && (evt.id || evt.eventId) ? { logicalDeliveryKey: `scheduled:${evt.id || evt.eventId}` } : {}),
    integrationId: String(integration.id || integration._id), integrationRevision: integration.updatedAt || null,
    definitionHash: hashes[stages[0].id], acceptedAt: now, firstRunAt: now,
    lastRunBy: new Date(now.getTime() + LIMITS.maxAgeSeconds * 1000),
    chainStageIds: stages.map((stage) => stage.id), chainStages: stages,
    input: { event: evt.payload || {}, eventType: evt.event_type || null, eventId: evt.id || evt.eventId || null, sendGeneration: evt.sendGeneration || null },
    traceId: traceId || null,
  });
}

module.exports = { mapActionsToStages, enqueueActionsAsSteps };
