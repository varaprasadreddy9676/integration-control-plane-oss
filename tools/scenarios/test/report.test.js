'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, buildReport, buildDefects } = require('../lib/report');

test('report generator classifies expected, ordinary failures, and suspicious failures', () => {
  assert.equal(classify({ pass: true }), 'PASS');
  assert.equal(classify({ pass: false, actual: 'assertion mismatch', evidence: 'value differed' }), 'FAIL');
  assert.equal(classify({ pass: false, actual: 'HTTP 500', evidence: 'gateway crash' }), 'BUG-SUSPECT');
  assert.equal(classify({ pass: true, suspicious: true, actual: 'internal target accepted' }), 'BUG-SUSPECT');
  const report = buildReport([{ id: 'a', family: 'x', expected: 'ok', actual: 'ok', pass: true }]);
  assert.match(report.markdown, /\| a \| x \| ok \| ok \| PASS \|/);
  assert.match(report.markdown, /Family totals/);
  assert.match(buildDefects([{ id: 'b', family: 'x', expected: '403', actual: '200', suspicious: true, repro: { request: 'GET /logs' } }]), /Minimal repro/);
});
