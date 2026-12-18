'use strict';

// Issue #16: no code path may pick a destination to send to by indexing integration.actions with a
// position that was stored earlier (on a log, dead letter, scheduled item or saved step). Sending code
// resolves the destination with processor/resolve-destination.js. This test fails if a new
// `actions[...Index...]` appears in backend/src outside the files below, each of which only indexes
// with a position it has just computed from the current integration.

const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '../../src');

const ALLOWED = {
  'processor/resolve-destination.js': 'the resolver: the index it reads was just found in the current array',
  'stages/targets.js': 'targetOf reads the live position its callers got from the resolver or from the delivery being made',
  'utils/action-ids.js': 'actionIdOf reads a live position',
  'stages/action-steps.js': 'builds steps from the current array, in order',
  'stages/actions-converter.js': 'preview only: indexes steps it has just built from the current array',
  'routes/stages.js': 'editor and dry-run paths: build a path string for the stage being edited, nothing is sent',
  'stages/dry-run.js': 'dry run: nothing is sent',
};

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

const PATTERN = /actions\s*\)?\s*\[[^\]]*[Ii]ndex[^\]]*\]/;

describe('no sending code indexes actions with a stored position', () => {
  const offenders = walk(SRC)
    .map((file) => path.relative(SRC, file).split(path.sep).join('/'))
    .filter((file) => PATTERN.test(fs.readFileSync(path.join(SRC, file), 'utf8')))
    .filter((file) => !ALLOWED[file]);

  it('finds nothing outside the allowed files', () => {
    expect(offenders).toEqual([]);
  });

  it('the retry, replay, dead-letter, scheduler and verification code use the resolver', () => {
    for (const file of ['processor/retry-handler.js', 'processor/dlq-worker.js', 'processor/scheduler-worker.js', 'stages/verified-replay.js', 'stages/executor.js']) {
      expect(fs.readFileSync(path.join(SRC, file), 'utf8')).toMatch(/resolve-destination/);
    }
  });
});
