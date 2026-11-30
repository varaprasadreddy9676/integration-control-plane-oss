'use strict';

const assert = require('node:assert/strict');
const { scenarios, summarize } = require('./catalog');
const { parseArgs, selectScenarios } = require('../run');

assert.equal(scenarios.length, 45, 'the catalog contains all requested scenarios');
assert.equal(new Set(scenarios.map((scenario) => scenario.id)).size, 45, 'scenario ids are unique');
assert.ok(
  scenarios.every(
    (scenario) =>
      scenario.expected &&
      scenario.uiEvidence.scheduledList &&
      scenario.uiEvidence.scheduledStats &&
      scenario.uiEvidence.executionLogs &&
      scenario.uiEvidence.trace
  ),
  'each scenario defines an expectation and console evidence paths'
);
assert.deepEqual(summarize(scenarios), { NOT_RUN: 45 });
assert.deepEqual(parseArgs(['--dry-run', '--only', 'due-in-future-not-early']), {
  help: false,
  dryRun: true,
  only: 'due-in-future-not-early',
  groupA: false,
  groupB: false,
  all: false,
});
assert.deepEqual(parseArgs(['--group-b']), {
  help: false,
  dryRun: false,
  only: null,
  groupA: false,
  groupB: true,
  all: false,
});
assert.deepEqual(parseArgs(['--all']), {
  help: false,
  dryRun: false,
  only: null,
  groupA: false,
  groupB: false,
  all: true,
});
assert.equal(selectScenarios({ groupA: true }).length, 23);
assert.equal(selectScenarios({ groupB: true }).length, 22);
assert.equal(selectScenarios({ all: true }).length, 45);
assert.equal(selectScenarios('due-in-future-not-early').length, 1);
assert.throws(() => parseArgs(['--execute']), /Unknown option/);
assert.throws(() => selectScenarios('missing'), /Unknown scenario id/);

process.stdout.write('scheduled torture catalog helper tests passed\n');
