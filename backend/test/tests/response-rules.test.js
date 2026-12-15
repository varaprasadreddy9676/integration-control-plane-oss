'use strict';

const { evaluateResponseRules, validateResponseRules } = require('../../src/services/response-rules');

describe('response rules', () => {
  const rules = [
    { status: [200], bodyPath: 'status', equals: 'failed', outcome: 'PERMANENT', reason: 'Provider rejected the message' },
    { status: ['4xx'], bodyPath: 'error.code', in: ['BUSY', 'RATE_LIMIT'], outcome: 'RETRY' },
    { status: [409], outcome: 'SUCCESS', reason: 'Already exists at the destination' },
    { bodyContains: 'template not approved', outcome: 'PERMANENT' },
  ];

  it('turns a 200 whose body says it failed into a permanent failure', () => {
    expect(evaluateResponseRules(rules, { status: 200, bodyText: '{"status":"failed"}' }))
      .toEqual({ outcome: 'PERMANENT', reason: 'Provider rejected the message', ruleIndex: 0 });
  });

  it('leaves a real 200 alone', () => {
    expect(evaluateResponseRules(rules, { status: 200, bodyText: '{"status":"queued"}' })).toBeNull();
  });

  it('matches status classes and nested body paths', () => {
    expect(evaluateResponseRules(rules, { status: 400, bodyText: '{"error":{"code":"BUSY"}}' }).outcome).toBe('RETRY');
    expect(evaluateResponseRules(rules, { status: 400, bodyText: '{"error":{"code":"BAD"}}' })).toBeNull();
  });

  it('can accept a status that would otherwise fail', () => {
    expect(evaluateResponseRules(rules, { status: 409, bodyText: '' }).outcome).toBe('SUCCESS');
  });

  it('matches raw text and survives a non-JSON body', () => {
    expect(evaluateResponseRules(rules, { status: 200, bodyText: 'Error: template not approved' }).outcome).toBe('PERMANENT');
  });

  it('first matching rule wins; no rules means no verdict', () => {
    expect(evaluateResponseRules([{ outcome: 'RETRY' }, { outcome: 'PERMANENT' }], { status: 500 }).outcome).toBe('RETRY');
    expect(evaluateResponseRules([], { status: 500 })).toBeNull();
    expect(evaluateResponseRules(undefined, { status: 500 })).toBeNull();
  });

  it('validates rules when an integration is saved', () => {
    expect(validateResponseRules(undefined)).toEqual([]);
    expect(validateResponseRules(rules)).toEqual([]);
    expect(validateResponseRules('x')).toEqual(['responseRules must be a list']);
    expect(validateResponseRules([{ outcome: 'MAYBE' }])[0]).toMatch(/outcome must be/);
    expect(validateResponseRules([{ outcome: 'RETRY', status: 500 }])[0]).toMatch(/status must be a list/);
  });
});
