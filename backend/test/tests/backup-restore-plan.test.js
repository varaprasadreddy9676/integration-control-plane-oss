'use strict';

const { restorePlan, readArgs } = require('../../src/scripts/restore-backup');

describe('restore plan', () => {
  it('orders newest baseline, slices oldest to newest, newest state copy', () => {
    const files = ['state-20261214-0230', 'state-20261215-0230', 'slice-20261215-0230', 'slice-20261214-0230', 'baseline-20261201-0230', 'baseline-20261101-0230']
      .map((n) => ({ name: `${n}.icpbackup.gz` }));
    expect(restorePlan(files).map((f) => f.name.replace('.icpbackup.gz', ''))).toEqual(['baseline-20261201-0230', 'slice-20261214-0230', 'slice-20261215-0230', 'state-20261215-0230']);
  });
  it('needs --list or --into', () => {
    expect(() => readArgs([])).toThrow(/--list or --into/);
    expect(readArgs(['--into', 'x', '--yes'])).toMatchObject({ into: 'x', yes: true });
    expect(() => readArgs(['--nope'])).toThrow(/Unknown/);
  });
});
