'use strict';

const { readArgs } = require('../../src/scripts/restore-backup');
const { restorePlan } = require('../../src/services/backups/restore');

describe('restore plan', () => {
  it('orders newest baseline, slices oldest to newest, newest state copy', () => {
    const files = ['state-20261214-0230', 'state-20261215-0230', 'slice-20261215-0230', 'slice-20261214-0230', 'baseline-20261201-0230', 'baseline-20261101-0230']
      .map((n) => ({ name: `${n}.icpbackup.gz` }));
    expect(restorePlan(files).map((f) => f.name.replace('.icpbackup.gz', ''))).toEqual(['baseline-20261201-0230', 'slice-20261214-0230', 'slice-20261215-0230', 'state-20261215-0230']);
  });
  it('leaves out slices that are older than the baseline, because the baseline already holds them', () => {
    const files = ['baseline-20261201-023000', 'slice-20261130-023000', 'slice-20261201-023100', 'state-20261201-023000'].map((n) => ({ name: `${n}.icpbackup.gz` }));
    expect(restorePlan(files).map((f) => f.name.split('.')[0])).toEqual(['baseline-20261201-023000', 'slice-20261201-023100', 'state-20261201-023000']);
  });
  it('needs --list or --into', () => {
    expect(() => readArgs([])).toThrow(/--list or --into/);
    expect(readArgs(['--into', 'x', '--yes'])).toMatchObject({ into: 'x', yes: true });
    expect(() => readArgs(['--nope'])).toThrow(/Unknown/);
  });
});
