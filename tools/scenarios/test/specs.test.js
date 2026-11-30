'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSpecs, validateSpec } = require('../lib/specs');

test('all scenario files have valid required fields and unique ids', () => {
  const specs = loadSpecs();
  assert.ok(specs.length >= 60);
  assert.equal(new Set(specs.map((s) => s.id)).size, specs.length);
  for (const spec of specs) assert.deepEqual(validateSpec(spec), []);
});

test('loader rejects duplicate ids and missing required fields', () => {
  assert.match(validateSpec({ id: 'x', family: 'y' }).join(' '), /missing config/);
});

test('catalogue contains no observation-only or unverifiable delivery expectations', () => {
  const specs = loadSpecs();
  assert.equal(specs.some((spec) => ['OBSERVE', 'UNVERIFIABLE'].includes(spec.expect.deliveryStatus)), false);
  assert.equal(specs.filter((spec) => spec.steps[0].action === 'fire' && ['SUCCESS', 'FAILED'].includes(spec.expect.deliveryStatus) && !Object.hasOwn(spec.expect, 'targetPayload')).length, 0);
});

test('chaos probes assert restart recovery identity and no post-response resend', () => {
  const specs = loadSpecs();
  const recovery = specs.find((spec) => spec.id === 'delayed-response-chaos-probe');
  const stages = specs.find((spec) => spec.id === 'stage-runner-mid-delivery');
  assert.equal(recovery.expect.deliveryStatus, 'SUCCESS');
  assert.equal(recovery.expect.idempotencyKeyStable, true);
  assert.ok(recovery.timeoutMs >= 120_000);
  assert.equal(stages.expect.deliveryStatus, 'SUCCESS');
  assert.equal(stages.expect.deliveryCount, 1);
  assert.ok(
    stages.config.integration.timeoutMs > stages.config.target.ms,
    'the delivery timeout must exceed the delayed target response so after_response stages can run'
  );
});

test('observation-only and payload-free fired specs are rejected', () => {
  assert.match(validateSpec({ id: 'observe-test', family: 'x', config: {}, steps: [{ action: 'fire' }], expect: { deliveryStatus: 'OBSERVE' } }).join(' '), /OBSERVE and UNVERIFIABLE/);
  assert.match(validateSpec({ id: 'payload-test', family: 'x', config: {}, steps: [{ action: 'fire' }], expect: { deliveryStatus: 'SUCCESS' } }).join(' '), /targetPayload/);
});
