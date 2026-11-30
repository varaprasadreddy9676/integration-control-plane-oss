'use strict';

const { mapActionsToStages } = require('./action-steps');

function safeHost(value) {
  try { return new URL(value).host; } catch (_error) { return value ? '[configured]' : null; }
}

function previewActionsAsSteps(integration, delayMs = 0) {
  const actions = Array.isArray(integration.actions) ? integration.actions : [];
  const stages = mapActionsToStages(integration, delayMs);
  const before = actions.map((action, index) => ({
    index,
    name: action.name || `Action ${index + 1}`,
    kind: action.kind || 'HTTP',
    method: action.httpMethod || integration.httpMethod || 'POST',
    target: safeHost(action.targetUrl || integration.targetUrl),
    condition: action.condition || null,
    headers: Object.keys(action.customHeaders || {}),
    delayAfterMs: index < actions.length - 1 ? delayMs : 0,
  }));
  const after = stages.map((stage) => ({
    id: stage.id,
    name: stage.name,
    type: stage.runner.type,
    ...(stage.runner.type === 'send' ? {
      actionIndex: stage.runner.config.actionIndex,
      method: stage.runner.config.target.method,
      target: safeHost(stage.runner.config.target.url),
      headers: Object.keys(actions[stage.runner.config.actionIndex]?.customHeaders || {}),
      delayAfterMs: stage.runner.config.delay?.afterMilliseconds || 0,
    } : { condition: true }),
  }));
  return {
    integrationId: String(integration.id || integration._id),
    integrationName: integration.name || '',
    optIn: integration.useStepsForActions === true,
    defaultRemainsActions: true,
    actionCount: actions.length,
    stepCount: stages.length,
    before,
    after,
  };
}

module.exports = { previewActionsAsSteps, safeHost };
