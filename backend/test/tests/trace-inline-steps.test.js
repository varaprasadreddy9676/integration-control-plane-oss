'use strict';

const { buildDeliveryTrace } = require('../../src/stages/trace');

describe('inline stage trace projection', () => {
  it('includes recorded inline steps in order with skip reasons and timing', () => {
    const trace = buildDeliveryTrace({ id: 'log-1', status: 'SUCCESS', stageProjection: [
      { seq: 1, stage: { id: 'before', hook: 'before_send' }, outcome: 'ok', at: '2026-11-29T00:00:00Z', durationMs: 4 },
      { seq: 2, stage: { id: 'skip', hook: 'after_response' }, outcome: 'skipped', reason: 'response was not successful', at: '2026-11-29T00:00:01Z', durationMs: 0 },
    ] });
    expect(trace.attempts[0].steps.map((step) => step.stepId)).toEqual(['before', 'skip']);
    expect(trace.attempts[0].steps[1]).toMatchObject({ status: 'SKIPPED', reason: 'response was not successful', durationMs: 0 });
  });
});
