'use strict';

/**
 * Shadow versions (src/services/integration-shadow.js): run a saved revision and
 * the live configuration on the same sample event and say what would differ.
 *
 * Both runs use the dry-run path with a fake partner, so the comparison is
 * reproducible and nothing is sent or stored.
 */

const { compareRevision, compareRuns, candidateFrom } = require('../../src/services/integration-shadow');

const runnerReturning = (statusOf) => ({
  run: async (ctx) => ({
    outcome: 'ok',
    value: { status: statusOf(ctx.stage), data: { id: ctx.stage.id } },
    logs: [],
  }),
});

const depsFor = (statusOf) => ({
  runners: new Map([['fake', runnerReturning(statusOf)]]),
  resolveCredential: async () => null,
  lookup: async () => undefined,
  policy: {},
});

const stage = (id, hook = 'before_send') => ({
  id,
  name: id,
  hook,
  runner: { type: 'fake', config: {} },
  enabled: true,
});

const integration = (stages) => ({
  id: 'int-1',
  orgId: 33,
  name: 'Orders',
  targetUrl: 'https://partner.example.test/hooks',
  httpMethod: 'POST',
  outgoingAuthType: 'NONE',
  stages,
});

describe('compareRevision', () => {
  it('says two identical versions do the same thing', async () => {
    const current = integration([stage('build'), stage('check', 'after_response')]);

    const result = await compareRevision({
      orgId: 33,
      integration: current,
      snapshot: { stages: current.stages },
      deps: depsFor(() => 'OK'),
    });

    expect(result.same).toBe(true);
    expect(result.differences).toEqual([]);
    expect(result.current.steps).toHaveLength(2);
    expect(result.candidate.steps).toHaveLength(2);
  });

  it('names the step whose answer changed', async () => {
    const current = integration([stage('build')]);

    const result = await compareRevision({
      orgId: 33,
      integration: current,
      // The revision's build step answered ACCEPTED instead of OK.
      snapshot: { stages: [{ ...stage('build'), runner: { type: 'fake', config: { status: 'ACCEPTED' } } }] },
      deps: depsFor((s) => s.runner.config.status || 'OK'),
    });

    expect(result.same).toBe(false);
    expect(result.differences).toEqual([
      { kind: 'status', stepId: 'build', name: 'build', current: 'OK', candidate: 'ACCEPTED' },
    ]);
  });

  it('reports a step the revision adds or removes', async () => {
    const current = integration([stage('build')]);
    const added = await compareRevision({
      orgId: 33,
      integration: current,
      snapshot: { stages: [stage('build'), stage('extra')] },
      deps: depsFor(() => 'OK'),
    });
    expect(added.differences).toContainEqual({ kind: 'added', stepId: 'extra', name: 'extra', current: null, candidate: 'extra' });

    const removed = await compareRevision({
      orgId: 33,
      integration: integration([stage('build'), stage('check', 'after_response')]),
      snapshot: { stages: [stage('build')] },
      deps: depsFor(() => 'OK'),
    });
    expect(removed.differences).toContainEqual({ kind: 'removed', stepId: 'check', name: 'check', current: 'check', candidate: null });
  });

  it('keeps the identity of the live integration when merging a snapshot', () => {
    const candidate = candidateFrom(integration([]), { id: 'other', orgId: 99, name: 'Renamed', stages: [] });

    expect(candidate).toMatchObject({ id: 'int-1', orgId: 33, name: 'Renamed' });
  });
});

describe('compareRuns', () => {
  it('reports a different overall outcome', () => {
    const run = (outcome) => ({ outcome, status: null, durationMs: 1, records: [] });

    expect(compareRuns(run('ok'), run('skipped'))).toEqual([
      { kind: 'outcome', current: 'ok', candidate: 'skipped' },
    ]);
  });

  it('reports a step that ran a different number of times', () => {
    const record = (status) => ({ runId: `r-${status}`, stage: { id: 'build', name: 'build' }, status, outcome: 'ok' });
    const once = { outcome: 'ok', status: null, durationMs: 1, records: [record('OK')] };
    const twice = { outcome: 'ok', status: null, durationMs: 1, records: [record('OK'), record('OK')] };

    expect(compareRuns(once, twice)).toEqual([{ kind: 'runs', stepId: 'build', name: 'build', current: 1, candidate: 2 }]);
  });
});
