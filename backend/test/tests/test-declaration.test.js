'use strict';

const { declare, revisionOf, destinationCount } = require('../../src/utils/test-declaration');

describe('declare', () => {
  it('builds the declaration', () => {
    expect(declare({ kind: 'simulation', target: 'unsaved', stepsRun: ['s1'], stubbed: ['http'], networkEffects: 'none' })).toEqual({
      kind: 'simulation', target: 'unsaved', stepsRun: ['s1'], stubbed: ['http'], omitted: [], networkEffects: 'none',
    });
  });
  it('carries "tested 1 of 2 destinations"', () => {
    expect(declare({ kind: 'live', target: 'r1', networkEffects: 'live_partner', destinations: { tested: 1, total: 2 } }).destinations).toEqual({ tested: 1, total: 2 });
  });
  it('refuses a kind or effect it does not know, and a simulation that reaches a partner', () => {
    expect(() => declare({ kind: 'dry', networkEffects: 'none' })).toThrow();
    expect(() => declare({ kind: 'live', networkEffects: 'everything' })).toThrow();
    expect(() => declare({ kind: 'simulation', networkEffects: 'live_partner' })).toThrow();
  });
});

describe('helpers', () => {
  it('a revision is when the integration last changed', () => {
    expect(revisionOf({ updatedAt: new Date('2026-12-01T10:00:00Z') })).toBe('2026-12-01T10:00:00.000Z');
    expect(revisionOf({})).toBe('saved');
  });
  it('an integration with no actions has one destination', () => {
    expect(destinationCount({})).toBe(1);
    expect(destinationCount({ actions: [{}, {}] })).toBe(2);
  });
});
