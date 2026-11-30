'use strict';

const { parseCondition } = require('../../processor/condition-evaluator');

const ACTION = /^(?:continue|skip_rest|goto:[A-Za-z][A-Za-z0-9_-]{0,63})$/;

function validate(config) {
  const errors = [];
  if (typeof config.if !== 'string' || !config.if.trim()) errors.push({ path: 'if', message: 'if is a condition expression' });
  for (const key of ['then', 'else']) if (!ACTION.test(String(config[key] || ''))) errors.push({ path: key, message: `${key} is continue, skip_rest or goto:<stageId>` });
  if (typeof config.if === 'string' && config.if.trim()) {
    try { parseCondition(config.if, { ctx: {} }); } catch (error) { errors.push({ path: 'if', message: error.message }); }
  }
  return errors;
}

async function run(ctx) {
  try {
    const event = ctx.scope.event || {};
    const conditionContext = {
      ctx: { ...ctx.scope, inputs: ctx.inputs },
      ...(ctx.stage.runner.config.legacyActionCondition ? {
        eventType: ctx.scope.eventType || event.event_type,
        orgId: ctx.meta.orgId,
        payload: event,
      } : {}),
    };
    const matched = Boolean(parseCondition(ctx.stage.runner.config.if, conditionContext));
    const action = matched ? ctx.stage.runner.config.then : ctx.stage.runner.config.else;
    return { outcome: 'ok', value: { status: matched ? 'MATCH' : 'NO_MATCH', data: { branch: action } }, logs: [] };
  } catch (error) {
    return { outcome: 'error', errorCode: 'INVALID_CONDITION', error: error.message, logs: [] };
  }
}

module.exports = {
  type: 'condition', label: 'Condition', description: 'Choose the next step from values in this delivery',
  hooks: ['after_delivery'],
  configSchema: { fields: [
    { name: 'if', label: 'If', widget: 'text', required: true },
    { name: 'then', label: 'Then', widget: 'text', required: true },
    { name: 'else', label: 'Else', widget: 'text', required: true },
  ] },
  presentation: { icon: 'transform', summary: [{ field: 'if' }], mayDecide: true, outputs: {}, defaultConfig: { if: 'ctx.event.enabled === true', then: 'continue', else: 'skip_rest' } },
  validate, outputs: () => [{ name: 'branch', type: 'string' }], run,
};
