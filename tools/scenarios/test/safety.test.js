'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLocalUrl, assertProject, assertContainerName, assertChaosContainer } = require('../lib/safety');

test('safety guard allows localhost and refuses remote URLs, projects, and containers', () => {
  assert.equal(assertLocalUrl('http://localhost:3645').port, '3645');
  assert.throws(() => assertLocalUrl('https://example.com'), /localhost/);
  assert.throws(() => assertLocalUrl('file:///etc/passwd'), /localhost/);
  assert.equal(assertProject('icptest'), undefined);
  assert.throws(() => assertProject('other'), /icptest/);
  assert.throws(() => assertContainerName('icptest-mongodb-1'), /scenario target/);
  assert.equal(assertChaosContainer('icptest-clickhouse-1'), undefined);
  assert.throws(() => assertChaosContainer('icptest-mongodb-1'), /icptest-clickhouse-1/);
});
