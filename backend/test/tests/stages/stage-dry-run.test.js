'use strict';

/**
 * Dry runs (src/stages/dry-run.js): run one step or a delivery against a sample
 * event and get the same records a real run makes, with none of its side
 * effects — no delivery log, no attempt row, nothing scheduled.
 */

const { runDryRun, ORDER } = require('../../../src/stages/dry-run');

const fakeRunner = {
  run: async () => ({
    outcome: 'ok',
    value: { status: 'ACCEPTED', data: { accepted: true } },
    logs: [{ level: 'info', at: '2026-11-27T10:00:00.000Z', message: 'ran' }],
  }),
};

const deps = () => ({
  runners: new Map([['fake', fakeRunner]]),
  resolveCredential: async () => null,
  lookup: async () => undefined,
  policy: {},
});

const stage = (id, hook, overrides = {}) => ({
  id,
  name: id,
  hook,
  runner: { type: 'fake', config: {} },
  enabled: true,
  ...overrides,
});

const integration = (overrides = {}) => ({
  id: 'int-1',
  orgId: 1,
  variables: {},
  stages: [stage('build', 'before_send'), stage('check', 'after_response'), stage('later', 'after_delivery')],
  ...overrides,
});

describe('runDryRun', () => {
  it('runs the delivery\'s inline steps in hook order and returns their records', async () => {
    const result = await runDryRun({ integration: integration(), orgId: 1, deps: deps() });

    expect(result.outcome).toBe('ok');
    expect(result.records.map((record) => record.stage.id)).toEqual(['build', 'check']);
    expect(result.records[0]).toMatchObject({ status: 'ACCEPTED', outcome: 'ok' });
    expect(result.records[0].logs).toEqual([expect.objectContaining({ message: 'ran' })]);
    expect(result.status).toBe('ACCEPTED');
    expect(typeof result.durationMs).toBe('number');
  });

  it('never runs a deferred hook (after_delivery needs a real delivery)', async () => {
    const result = await runDryRun({ integration: integration(), orgId: 1, deps: deps() });

    expect(result.records.some((record) => record.stage.hook === 'after_delivery')).toBe(false);
    expect(ORDER).toEqual(['before_send', 'after_response']);
  });

  it('runs only the named steps', async () => {
    const result = await runDryRun({ integration: integration(), orgId: 1, stageIds: ['check'], deps: deps() });

    expect(result.records.map((record) => record.stage.id)).toEqual(['check']);
  });

  it('refuses an unknown step instead of silently running fewer', async () => {
    await expect(runDryRun({ integration: integration(), orgId: 1, stageIds: ['nope'], deps: deps() })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('can run one hook', async () => {
    const result = await runDryRun({ integration: integration(), orgId: 1, hook: 'before_send', deps: deps() });

    expect(result.records.map((record) => record.stage.id)).toEqual(['build']);
  });

  it('refuses a hook a dry run cannot execute', async () => {
    await expect(runDryRun({ integration: integration(), orgId: 1, hook: 'on_failure', deps: deps() })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('skips disabled and shadow stages', async () => {
    const result = await runDryRun({
      integration: integration({
        stages: [
          stage('build', 'before_send'),
          stage('off', 'after_response', { enabled: false }),
          stage('shadowed', 'after_response', { shadow: true }),
        ],
      }),
      orgId: 1,
      deps: deps(),
    });

    expect(result.records.map((record) => record.stage.id)).toEqual(['build']);
  });

  it('hands the sample event to the step', async () => {
    let seen = null;
    const capture = {
      runners: new Map([
        [
          'fake',
          {
            run: async (ctx) => {
              seen = ctx.scope.event;
              return { outcome: 'ok', value: { status: 'OK', data: {} }, logs: [] };
            },
          },
        ],
      ]),
      resolveCredential: async () => null,
      lookup: async () => undefined,
      policy: {},
    };

    await runDryRun({ integration: integration(), orgId: 1, scope: { event: { id: 7 } }, deps: capture });

    expect(seen).toEqual({ id: 7 });
  });

  it('does not write a delivery log', async () => {
    jest.doMock('../../../src/data', () => ({ recordLog: jest.fn() }));
    const data = require('../../../src/data');
    await runDryRun({ integration: integration(), orgId: 1, deps: deps() });
    expect(data.recordLog).not.toHaveBeenCalled();
    jest.dontMock('../../../src/data');
  });

  it('reads the stages of one action when asked', async () => {
    const multi = integration({
      stages: [],
      actions: [
        { name: 'First', stages: [stage('a1', 'before_send')] },
        { name: 'Second', stages: [stage('b1', 'before_send')] },
      ],
    });

    const result = await runDryRun({ integration: multi, orgId: 1, actionIndex: 1, deps: deps() });

    expect(result.records.map((record) => record.stage.id)).toEqual(['b1']);
  });
});
