'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLocalUrl, assertProject, assertContainerName, assertChaosContainer } = require('../lib/safety');

test('safety guard allows localhost and refuses remote URLs, projects, and containers', () => {
  assert.equal(assertLocalUrl('http://localhost:4788').port, '4788');
  assert.throws(() => assertLocalUrl('https://example.com'), /localhost/);
  assert.throws(() => assertLocalUrl('file:///etc/passwd'), /localhost/);
  assert.equal(assertProject('icp-qa'), undefined);
  assert.throws(() => assertProject('other'), /icp-qa/);
  assert.throws(() => assertContainerName('icp-qa-mongodb-1'), /scenario target/);
  assert.equal(assertChaosContainer('icp-qa-clickhouse-1'), undefined);
  assert.throws(() => assertChaosContainer('icp-qa-mongodb-1'), /icp-qa-clickhouse-1/);
});
