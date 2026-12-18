/**
 * The one line above the delivery log table: how many rows are shown, and what
 * they are a part of. The KPI strip above counts every status on purpose, so a
 * status filter must not read as "0 records" — that looks like an empty system.
 */
export const logsCountLabel = ({
  filteredCount,
  paginationTotal,
  statusFilter,
  allStatusesTotal,
}: {
  filteredCount: number;
  paginationTotal?: number | null;
  statusFilter?: string | null;
  allStatusesTotal?: number | null;
}): string => {
  // The server filters before it paginates, so what matches is its total, not the length of this page.
  if (statusFilter) return `${paginationTotal ?? filteredCount} matching · ${allStatusesTotal ?? 0} total`;
  if (paginationTotal && paginationTotal > filteredCount) return `Showing ${filteredCount} of ${paginationTotal}`;
  return `${filteredCount} record${filteredCount === 1 ? '' : 's'}`;
};
