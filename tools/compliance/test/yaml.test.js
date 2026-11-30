'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseYaml, parseFrontMatter } = require('../lib/yaml');

test('parseYaml parses nested maps, inline arrays, block scalars, and sequences of maps', () => {
  const doc = parseYaml(`
schemaVersion: "1.0"
controls:
  - id: CTRL-01
    title: "Test: Control #1"
    frameworks:
      hipaa: ["164.312(a)(2)(i)"]
      asvs: []
    status: partial
    summary: >
      Line one
      line two.
    gaps:
      - "First gap"
      - "Second gap"
    evidence:
      files:
        - backend/src/config.js
      tests:
        - file: backend/test/tests/auth.test.js
          name: Webhook Authentication
`);
  assert.equal(doc.schemaVersion, '1.0');
  assert.equal(doc.controls.length, 1);
  assert.equal(doc.controls[0].id, 'CTRL-01');
  assert.equal(doc.controls[0].title, 'Test: Control #1');
  assert.deepEqual(doc.controls[0].frameworks.hipaa, ['164.312(a)(2)(i)']);
  assert.deepEqual(doc.controls[0].frameworks.asvs, []);
  assert.equal(doc.controls[0].summary, 'Line one line two.');
  assert.deepEqual(doc.controls[0].gaps, ['First gap', 'Second gap']);
  assert.deepEqual(doc.controls[0].evidence.tests, [
    { file: 'backend/test/tests/auth.test.js', name: 'Webhook Authentication' },
  ]);
});

test('parseFrontMatter extracts YAML front matter and markdown body', () => {
  const md = `---
id: POL-99
title: Test Policy
controls: [CTRL-01, CTRL-02]
---
# Heading
Body text.
`;
  const parsed = parseFrontMatter(md);
  assert.equal(parsed.frontMatter.id, 'POL-99');
  assert.deepEqual(parsed.frontMatter.controls, ['CTRL-01', 'CTRL-02']);
  assert.match(parsed.body, /^# Heading/);
});
