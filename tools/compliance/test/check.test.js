'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runChecks } = require('../check');

function makeFixtureRepo() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'icp-check-'));
  fs.mkdirSync(path.join(tmp, 'docs', 'compliance', 'policies'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'backend', 'src'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'backend', 'test'), { recursive: true });

  fs.writeFileSync(path.join(tmp, 'backend', 'src', 'app.js'), 'module.exports = {};\n');
  fs.writeFileSync(path.join(tmp, 'backend', 'test', 'app.test.js'), "describe('app suite', () => {});\n");

  fs.writeFileSync(
    path.join(tmp, 'docs', 'compliance', 'policies', 'sec.md'),
    `---
id: POL-01
title: InfoSec
owner: Security Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-01]
---
# InfoSec
## Purpose
Purpose text.
## Scope
Scope text.
## Owner
Security Lead.
## Rules
Supports CTRL-01.
## Review Cycle
Quarterly.
## Version History
- 1.0.0 Initial
`
  );

  fs.writeFileSync(
    path.join(tmp, 'docs', 'compliance', 'controls.yaml'),
    `schemaVersion: "1.0"
controls:
  - id: CTRL-01
    title: Sample Control
    category: Access
    frameworks:
      hipaa: ["164.312(a)(1)"]
      soc2: ["CC6.1"]
      iso27001: ["A.5.15"]
      gdpr: ["Art. 32"]
      dpdp: ["Sec. 8(5)"]
      asvs: ["V4.1"]
    status: partial
    summary: Supports partial enforcement.
    gaps:
      - "Remaining gap"
    evidence:
      files:
        - backend/src/app.js
      tests:
        - file: backend/test/app.test.js
          name: app suite
    policy: docs/compliance/policies/sec.md
    evidenceCommandId: routes-authz
    owner: Engineering Lead
    reviewDate: "2027-02-28"
`
  );

  return tmp;
}

test('runChecks passes on the real repository compliance pack', () => {
  const repoRoot = path.resolve(__dirname, '../../..');
  const res = runChecks({ rootDir: repoRoot });
  assert.equal(res.ok, true, 'Expected check.js to pass: ' + res.errors.join('; '));
  assert.equal(res.summary.total, 35);
});

test('runChecks fails when a referenced evidence file does not exist', () => {
  const tmp = makeFixtureRepo();
  try {
    fs.unlinkSync(path.join(tmp, 'backend', 'src', 'app.js'));
    const res = runChecks({ rootDir: tmp });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('backend/src/app.js')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runChecks fails when docs/compliance contains a prohibited compliance claim', () => {
  const tmp = makeFixtureRepo();
  try {
    fs.writeFileSync(path.join(tmp, 'docs', 'compliance', 'TRUST.md'), 'We are HIPAA ' + ['cert', 'ified'].join('') + '.\n');
    const res = runChecks({ rootDir: tmp });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('prohibited compliance claim')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runChecks fails when policy front matter is missing', () => {
  const tmp = makeFixtureRepo();
  try {
    fs.writeFileSync(path.join(tmp, 'docs', 'compliance', 'policies', 'sec.md'), '# No Front Matter\n');
    const res = runChecks({ rootDir: tmp });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('missing YAML front matter')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runChecks fails when inline control status drifts from controls.yaml', () => {
  const tmp = makeFixtureRepo();
  try {
    fs.writeFileSync(path.join(tmp, 'docs', 'compliance', 'TRUST.md'), 'Control CTRL-01 (`met`) is active.\n');
    const res = runChecks({ rootDir: tmp });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('status drift for CTRL-01')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
