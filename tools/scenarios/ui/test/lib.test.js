'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanText, collectSpecSecrets, containsSecret, STATUS_LABELS, mergeUiResults, uiClassify } = require('../lib');

test('bad-text detector catches data artifacts and stack traces without flagging ordinary language', () => {
  for (const value of ['undefined', 'null', 'NaN', '[object Object]', 'Invalid Date', 'Error: nope\n    at fn (file.js:1:2)']) assert.equal(cleanText(value), false, value);
  for (const value of ['A null result is expected', 'No data available', 'Delivery succeeded', 'Server error: 500', 'scenario script-undefined']) assert.equal(cleanText(value), true, value);
});

test('secret scanner finds values in DOM text, attributes, and fake XHR bodies', () => {
  const secrets = collectSpecSecrets({ headers: { 'X-Api-Key': 'secret-api-key-448' }, body: 'plain' });
  assert.equal(containsSecret('secret-api-key-448', secrets), true);
  assert.equal(containsSecret({ title: 'secret-api-key-448' }, secrets), true);
  assert.equal(containsSecret({ responseText: 'secret-api-key-448' }, secrets), true);
  assert.equal(containsSecret('safe response', secrets), false);
});

test('status map covers status values emitted by delivery and retry code', () => {
  const backendDeliveryStatuses = ['SUCCESS', 'FAILED', 'RETRYING', 'PENDING', 'PROCESSING', 'QUEUED', 'SKIPPED', 'SKIPPED_LOCKED', 'SCHEDULED', 'ABANDONED', 'DLQ', 'DEAD_LETTER', 'DELIVERED', 'COMPLETED', 'CANCELLED', 'CANCELED', 'REJECTED', 'EXPIRED', 'UNKNOWN', 'TIMEOUT', 'SENT', 'OVERDUE', 'MIGRATING', 'RESOLVED', 'ERROR'];
  for (const status of backendDeliveryStatuses) assert.ok(STATUS_LABELS[status], `missing ${status}`);
});

test('UI report merges by scenario id and classifies each result', () => {
  const merged = mergeUiResults([{ id: 'ok' }, { id: 'bad' }], [{ id: 'bad', classification: 'BUG-SUSPECT', reason: 'leak' }, { id: 'ok', classification: 'PASS' }]);
  assert.deepEqual(merged.map((row) => row.ui.classification), ['PASS', 'BUG-SUSPECT']);
  assert.equal(uiClassify([{ pass: true }, { pass: false }]), 'FAIL');
  assert.equal(uiClassify([{ pass: false, severity: 'BUG-SUSPECT' }]), 'BUG-SUSPECT');
  assert.equal(uiClassify([{ pass: true, severity: 'BUG-SUSPECT' }]), 'PASS');
});
