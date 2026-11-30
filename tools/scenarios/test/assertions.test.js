'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { canonicalJson, canonicalHash, equalJson, assertTrace } = require('../lib/assertions');

test('canonical JSON compares object keys without changing array order', () => {
  assert.equal(canonicalJson({ z: 1, a: { y: 2, x: 3 } }), '{"a":{"x":3,"y":2},"z":1}');
  assert.equal(equalJson({ b: 2, a: 1 }, { a: 1, b: 2 }), true);
  assert.equal(equalJson([1, 2], [2, 1]), false);
  assert.equal(canonicalHash({ b: 2, a: 1 }), canonicalHash({ a: 1, b: 2 }));
});

test('trace assertions require the real response shape and expected evidence', () => {
  assert.equal(assertTrace(null).ok, false);
  const result = assertTrace({ success: true, data: { delivery: { status: 'SUCCESS' }, attempts: [{ steps: [{ stepId: 's1', outcome: 'ok' }] }] } }, {
    fields: { 'delivery.status': 'SUCCESS' }, stageOutcomes: [{ id: 's1', outcome: 'ok' }], mustNotContain: ['scenario-secret'],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(assertTrace({ success: true, data: { delivery: { status: 'FAILED' }, attempts: [{ steps: [{ stepId: 'send' }] }] } }, { fields: { 'delivery.status': 'SUCCESS' } }).errors, ['trace.delivery.status: expected "SUCCESS", got "FAILED"']);
});
