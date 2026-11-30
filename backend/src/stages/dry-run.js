'use strict';

/**
 * Dry-run one step, or a delivery's steps, and return the same records a real
 * run produces.
 *
 * A dry run answers "what will this step do" without the side effects: no
 * delivery log, no attempt row, no outbox intent, no follow-up. It runs the
 * hooks in order against a sample event and hands back the executor's records —
 * the calls its HTTP helper made (stubbed unless the caller opts into live),
 * its script logs, its result and its error.
 */

const { normalizeStage } = require('./config');
const { runInlineHook } = require('./inline');

const ORDER = ['before_send', 'after_response'];
const DEFAULT_BUDGET_MS = 5000;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Every stage of the integration, wherever it lives (integration level or one action). */
function stagesOf(integration, actionIndex = null) {
  const own = Array.isArray(integration.stages) ? integration.stages : [];
  const actions = Array.isArray(integration.actions) ? integration.actions : [];
  const source =
    actionIndex === null || actionIndex === undefined
      ? own
      : Array.isArray(actions[actionIndex] && actions[actionIndex].stages)
        ? actions[actionIndex].stages
        : null;
  if (source === null) return null;
  return source.filter((stage) => stage && stage.enabled !== false && !stage.shadow).map(normalizeStage);
}

/**
 * @param {object} input
 * @param {object} input.integration The stored integration (already scoped to the caller's org).
 * @param {number|string} input.orgId
 * @param {string[]|null} [input.stageIds] Only these stages; null means the whole delivery.
 * @param {object} [input.scope] `{ event, request, response }` the steps see.
 * @param {number|null} [input.actionIndex] Which action in a multi-action integration.
 * @param {string|null} [input.hook] Only this hook.
 * @param {object|null} [input.deps] Executor deps (the route passes its stubbed HTTP).
 * @returns {Promise<{ records: object[], outcome: string, status: string|null, durationMs: number }>}
 */
async function runDryRun({
  integration,
  orgId,
  stageIds = null,
  scope = {},
  actionIndex = null,
  hook = null,
  deps = null,
}) {
  const startedAt = Date.now();
  const source = isPlainObject(integration) ? integration : {};
  const stages = stagesOf(source, actionIndex === null || actionIndex === undefined ? null : Number(actionIndex));
  if (stages === null) {
    throw Object.assign(new Error('Integration action not found'), { code: 'NOT_FOUND' });
  }

  let due = stages;
  if (Array.isArray(stageIds) && stageIds.length > 0) {
    const wanted = new Set(stageIds.map(String));
    const found = new Set(stages.map((stage) => stage.id));
    const missing = [...wanted].filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw Object.assign(new Error(`Unknown step(s): ${missing.join(', ')}`), { code: 'NOT_FOUND' });
    }
    due = stages.filter((stage) => wanted.has(stage.id));
  }

  const hooks = hook ? ORDER.filter((name) => name === hook) : ORDER;
  if (hook && hooks.length === 0) {
    throw Object.assign(new Error(`A dry run can run ${ORDER.join(' or ')}`), { code: 'VALIDATION_ERROR' });
  }

  const runDeps = deps || require('./executor').executeDeps();
  const budgetMs = Number(source.stageBudgetMs) || DEFAULT_BUDGET_MS;
  const meta = {
    orgId,
    deliveryId: null,
    integrationId: String(source.id || source._id || ''),
    integrationRevision: null,
    deliveryAttempt: 1,
  };
  const sample = isPlainObject(scope) ? scope : {};
  const runScope = {
    event: isPlainObject(sample.event) ? sample.event : {},
    delivery: {
      attempt: 1,
      request: isPlainObject(sample.request) ? sample.request : null,
      response: isPlainObject(sample.response) ? sample.response : null,
    },
    stages: {},
    vars: isPlainObject(source.variables) ? source.variables : {},
  };

  const records = [];
  let outcome = 'ok';
  for (const name of hooks) {
    const dueHere = due.filter((stage) => stage.hook === name);
    if (dueHere.length === 0) continue;
    const result = await runInlineHook({
      hook: name,
      stages: dueHere,
      integration: source,
      scope: runScope,
      budgetDeadline: startedAt + budgetMs,
      meta,
      hashes: {},
      deps: runDeps,
    });
    records.push(...result.records);
    for (const [stageId, output] of Object.entries(result.outputs)) {
      const record = result.records.filter((r) => r.stage.id === stageId).pop();
      runScope.stages[stageId] = { status: record ? record.status : null, output };
    }
    if (result.decision === 'fail' || result.decision === 'retry') {
      outcome = 'failed';
      break;
    }
    if (result.decision === 'skip') {
      outcome = 'skipped';
      break;
    }
  }

  const last = records[records.length - 1] || null;
  return {
    records,
    outcome,
    status: last ? last.status : null,
    durationMs: Date.now() - startedAt,
  };
}

module.exports = { runDryRun, ORDER };
