import { describe, expect, it } from 'vitest';
import { logsCountLabel } from '../features/logs/utils/countLabel';

describe('logsCountLabel', () => {
  it('counts records plainly when nothing is filtered', () => {
    expect(logsCountLabel({ filteredCount: 2, paginationTotal: 2, allStatusesTotal: 2 })).toBe('2 records');
    expect(logsCountLabel({ filteredCount: 1, paginationTotal: 1, allStatusesTotal: 1 })).toBe('1 record');
    expect(logsCountLabel({ filteredCount: 0, paginationTotal: 0, allStatusesTotal: 0 })).toBe('0 records');
  });

  it('says what a page shows out of a larger set', () => {
    expect(logsCountLabel({ filteredCount: 25, paginationTotal: 120 })).toBe('Showing 25 of 120');
  });

  it('never reads as an empty system when a status filter is on', () => {
    expect(logsCountLabel({ filteredCount: 0, paginationTotal: 0, statusFilter: 'ABANDONED', allStatusesTotal: 2 })).toBe(
      '0 matching · 2 total'
    );
    expect(logsCountLabel({ filteredCount: 1, statusFilter: 'FAILED', allStatusesTotal: 1 })).toBe('1 matching · 1 total');
  });
});
