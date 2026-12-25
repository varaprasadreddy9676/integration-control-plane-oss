import { useState } from 'react';
import { DEFAULT_PAGE_SIZE } from './Pagination';
import type { TableRow } from './table-model';
import type { TablePaginationConfig } from './table-types';

/**
 * Page and page size for a table. `current` belongs to the caller when given. A `pageSize` given
 * without a change handler is only a starting value, so the page-size menu still works.
 */
export function useTablePagination(pagination: false | TablePaginationConfig | undefined, rowCount: number) {
  const config = pagination || {};
  const [ownPage, setOwnPage] = useState(1);
  const [ownSize, setOwnSize] = useState<{ size: number; startedFrom?: number }>();

  const isSizeControlled = config.pageSize !== undefined && Boolean(config.onChange || config.onShowSizeChange);
  const hasOwnSize = !isSizeControlled && ownSize !== undefined && ownSize.startedFrom === config.pageSize;
  const pageSize = hasOwnSize ? ownSize.size : config.pageSize ?? DEFAULT_PAGE_SIZE;
  const total = config.total || rowCount;
  const current = Math.min(config.current ?? ownPage, Math.max(1, Math.ceil(total / pageSize)));

  const goTo = (page: number, size: number) => {
    setOwnPage(page);
    if (size !== pageSize) setOwnSize({ size, startedFrom: config.pageSize });
    config.onChange?.(page, size);
  };

  const pageOf = <T,>(rows: TableRow<T>[]): TableRow<T>[] => {
    if (pagination === false) return rows;
    // Fewer rows than the total: the server already sent one page.
    if (rows.length < total && rows.length <= pageSize) return rows;
    return rows.slice((current - 1) * pageSize, current * pageSize);
  };

  return { config, current, pageSize, total, goTo, pageOf };
}
