'use strict';

jest.mock('../../../src/config', () => ({ security: {}, worker: {}, stages: {} }));

const condition = require('../../../src/stages/runners/condition');
const runners = require('../../../src/stages/runners');
const { validateStages } = require('../../../src/stages/config');

describe('condition runner', () => {
  it('evaluates safe expressions against ctx and returns a branch', async () => {
    const result = await condition.run({ stage: { runner: { config: { if: "ctx.stages.whatsapp.output.deliveryStatus === 'SUCCESS'", then: 'continue', else: 'goto:sms' } } }, scope: { stages: { whatsapp: { output: { deliveryStatus: 'FAILED' } } } }, inputs: {} });
    expect(result.value.data.branch).toBe('goto:sms');
  });

  it('rejects eval, calls and computed properties through the shared parser', () => {
    expect(condition.validate({ if: 'ctx.foo()', then: 'continue', else: 'skip_rest' })).not.toEqual([]);
    expect(condition.validate({ if: 'ctx["x"]', then: 'continue', else: 'skip_rest' })).not.toEqual([]);
    expect(condition.validate({ if: 'ctx.foo', then: 'continue', else: 'skip_rest' })).toEqual([]);
  });

  it('validates goto destinations as forward-only, existing stage IDs', () => {
    const stages = [
      { id: 'branch', name: 'Branch', hook: 'after_delivery', runner: { type: 'condition', config: { if: 'ctx.event.ok', then: 'goto:later', else: 'continue' } } },
      { id: 'later', name: 'Later', hook: 'after_delivery', runner: { type: 'wait', config: { afterSeconds: 1 } } },
    ];
    expect(validateStages(stages, { runners }).ok).toBe(true);
    stages[0].runner.config.then = 'goto:missing';
    expect(validateStages(stages, { runners }).errors).toEqual(expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining('existing later stage') })]));
  });
});
