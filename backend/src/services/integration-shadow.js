'use strict';

/**
 * Shadow-compare a saved revision with the configuration that is live now.
 *
 * The history already stores a snapshot per save and can restore one. What it
 * could not answer is the question that stops people restoring: "would this
 * change have done anything different?" So both versions run the same sample
 * event through the same step engine (the dry-run path, stubbed HTTP — nothing
 * is sent, nothing is stored) and the answers are compared step by step.
 *
 * Only inline hooks can be compared: `after_delivery` and `on_failure` need a
 * real delivery to exist, and pretending otherwise would be a lie in the UI.
 */

const { runDryRun, ORDER } = require('../stages/dry-run');
const { executeDeps } = require('../stages/executor');

/** Answers every HTTP call the same way: a comparison must be reproducible. */
const stubRequest = async () => ({ status: 200, headers: {}, body: '{}', durationMs: 1, redirects: [], bodyTruncated: false });

/** The fields a revision snapshot restores; identity and tenancy stay the live ones. */
function candidateFrom(integration, snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  return { ...integration, ...source, id: integration.id, orgId: integration.orgId };
}

const byId = (records) => {
  const map = new Map();
  for (const record of records) {
    const id = (record.stage && record.stage.id) || record.runId;
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(record);
  }
  return map;
};

const stepLabel = (record) =>
  (record.stage && (record.stage.name || record.stage.id)) || record.stageId || 'step';

/**
 * Compare two runs. A difference is a step whose answer changed, a step that only
 * one version has, or a whole run that ends in a different state.
 */
function compareRuns(current, candidate) {
  const differences = [];
  if (current.outcome !== candidate.outcome) {
    differences.push({ kind: 'outcome', current: current.outcome, candidate: candidate.outcome });
  }

  const left = byId(current.records);
  const right = byId(candidate.records);
  const ids = new Set([...left.keys(), ...right.keys()]);
  for (const id of ids) {
    const a = left.get(id) || [];
    const b = right.get(id) || [];
    if (a.length === 0) {
      differences.push({ kind: 'added', stepId: id, name: stepLabel(b[0]), current: null, candidate: stepLabel(b[0]) });
      continue;
    }
    if (b.length === 0) {
      differences.push({ kind: 'removed', stepId: id, name: stepLabel(a[0]), current: stepLabel(a[0]), candidate: null });
      continue;
    }
    if (a.length !== b.length) {
      differences.push({ kind: 'runs', stepId: id, name: stepLabel(a[0]), current: a.length, candidate: b.length });
    }
    // Compare the last run of each step: the answer the run ended with.
    const lastA = a[a.length - 1];
    const lastB = b[b.length - 1];
    if (String(lastA.status || '') !== String(lastB.status || '')) {
      differences.push({
        kind: 'status',
        stepId: id,
        name: stepLabel(lastA),
        current: lastA.status || lastA.outcome,
        candidate: lastB.status || lastB.outcome,
      });
    }
  }
  return differences;
}

const summarize = (run) => ({
  outcome: run.outcome,
  status: run.status,
  durationMs: run.durationMs,
  steps: run.records.map((record) => ({
    stepId: (record.stage && record.stage.id) || record.runId,
    name: stepLabel(record),
    hook: (record.stage && record.stage.hook) || null,
    status: record.status || record.outcome,
    durationMs: record.durationMs,
    calls: record.calls ? record.calls.length : 0,
    logs: record.logs ? record.logs.length : 0,
    error: record.error || null,
  })),
});

/**
 * @param {object} input
 * @param {number|string} input.orgId
 * @param {object} input.integration The live integration.
 * @param {object} input.snapshot The revision to compare with it.
 * @param {object} [input.sample] The event both versions see.
 * @param {Function} [input.request] Injected for tests.
 */
async function compareRevision({ orgId, integration, snapshot, sample = {}, request = stubRequest, deps = null }) {
  const candidate = candidateFrom(integration, snapshot);
  const runDeps = deps || { ...executeDeps(), request };
  const scope = { event: sample && typeof sample === 'object' ? sample : {} };

  // Sequentially, so the two runs cannot interfere through any shared state.
  const currentRun = await runDryRun({ integration, orgId, scope, deps: runDeps });
  const candidateRun = await runDryRun({ integration: candidate, orgId, scope, deps: runDeps });

  const differences = compareRuns(currentRun, candidateRun);
  return {
    comparableHooks: ORDER,
    // Both runs see the same canned partner answer, so a step that reacts to the
    // response is compared against that answer, not a real one.
    stubbedResponse: { status: 200, body: '{}' },
    note: 'Partner calls were answered with HTTP 200 and an empty body; steps that depend on a real response may behave differently live.',
    current: summarize(currentRun),
    candidate: summarize(candidateRun),
    differences,
    same: differences.length === 0,
  };
}

module.exports = { compareRevision, compareRuns, candidateFrom, stubRequest };
