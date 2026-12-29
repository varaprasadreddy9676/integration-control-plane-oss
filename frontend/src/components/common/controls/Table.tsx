import { useState } from 'react';
import type { CSSProperties, Key } from 'react';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Pagination } from './Pagination';
import { TableBody } from './TableBody';
import { TableHeaderCells } from './TableHeader';
import {
  EXPAND_COLUMN_WIDTH,
  SELECTION_COLUMN_WIDTH,
  activeSort,
  arrangeRows,
  columnId,
  describeFilters,
  describeSort,
  initialSort,
  toRows,
} from './table-model';
import type { SortState, TableRow } from './table-model';
import type { ColumnType, FilterValue, SortOrder, TableChangeExtra, TableProps } from './table-types';
import { useRowSelection } from './useRowSelection';
import { useResponsiveColumns } from './useTableBreakpoints';
import { useTablePagination } from './useTablePagination';
import './table.css';

export type {
  ColumnType,
  SorterResult,
  SortOrder,
  TableColumnsType,
  TableExpandable,
  TablePaginationConfig,
  TableProps,
  TableRowSelection,
} from './table-types';

const PAGER_SIDE = { bottomLeft: 'left', bottomCenter: 'center', bottomRight: 'right' } as const;

/** Trailing columns without a width get no <col>: phone cards rely on the table collapsing to one column. */
const sizedColumns = <T,>(columns: ColumnType<T>[]) =>
  columns.slice(0, columns.reduce((last, column, index) => (column.width === undefined ? last : index + 1), 0));

function layoutStyle<T>({ tableLayout, scroll }: TableProps<T>, columns: ColumnType<T>[]): CSSProperties {
  const needsFixedLayout = scroll?.y !== undefined || columns.some((column) => column.ellipsis);
  return {
    tableLayout: tableLayout ?? (needsFixedLayout ? 'fixed' : 'auto'),
    ...(scroll?.x !== undefined && { width: scroll.x === true ? 'auto' : scroll.x, minWidth: '100%' }),
  };
}

/** Data table on a real `<table>`: sorting, filters, selection, expandable rows, fixed columns and paging. */
export function Table<T = any>(props: TableProps<T>) {
  const { dataSource, rowKey, size = 'middle', scroll, loading, rowSelection, expandable, onChange } = props;
  const columns = useResponsiveColumns(props.columns ?? []);
  const [ownSort, setOwnSort] = useState<SortState<T> | null>(() => initialSort(columns));
  const [filters, setFilters] = useState<Record<string, FilterValue[]>>({});
  const [ownExpanded, setOwnExpanded] = useState<readonly Key[]>([]);

  const sort = activeSort(columns, ownSort);
  const allRows = toRows(dataSource ?? [], rowKey);
  const arranged = loading ? allRows : arrangeRows(allRows, columns, filters, sort);
  const pager = useTablePagination(props.pagination, arranged.length);
  const pageRows = pager.pageOf(arranged);
  const selection = useRowSelection(rowSelection, pageRows, allRows);

  const report = (
    action: TableChangeExtra['action'],
    next: { page?: number; pageSize?: number; sort?: SortState<T> | null; filters?: Record<string, FilterValue[]> }
  ) => {
    const nextSort = next.sort === undefined ? sort : next.sort;
    const nextFilters = next.filters ?? filters;
    // While loading, the rows are placeholders with nothing to compare.
    const rows = loading ? allRows : arrangeRows(allRows, columns, nextFilters, nextSort);
    onChange?.(
      {
        ...pager.config,
        current: next.page ?? pager.current,
        pageSize: next.pageSize ?? pager.pageSize,
        total: pager.config.total || rows.length,
      },
      describeFilters(columns, nextFilters),
      describeSort(nextSort),
      { action, currentDataSource: rows.map(({ record }) => record) }
    );
  };

  const changeSort = (column: ColumnType<T>, id: string, order: SortOrder) => {
    const next = order ? { id, order, column } : null;
    setOwnSort(next);
    report('sort', { sort: next });
  };
  const changeFilter = (id: string, values: FilterValue[]) => {
    const next = { ...filters, [id]: values };
    setFilters(next);
    if (props.pagination !== false) pager.goTo(1, pager.pageSize);
    report('filter', { filters: next, page: 1 });
  };
  const changePage = (page: number, pageSize: number) => {
    pager.goTo(page, pageSize);
    report('paginate', { page, pageSize });
  };

  const expandedKeys = expandable?.expandedRowKeys ?? ownExpanded;
  const toggleExpand = ({ key, record }: TableRow<T>) => {
    const isOpening = !expandedKeys.includes(key);
    setOwnExpanded(isOpening ? [...expandedKeys, key] : expandedKeys.filter((other) => other !== key));
    expandable?.onExpand?.(isOpening, record);
  };

  const leadingWidth = (expandable ? EXPAND_COLUMN_WIDTH : 0) + (rowSelection ? SELECTION_COLUMN_WIDTH : 0);
  const leadingFixed = columns[0]?.fixed === 'left' || columns[0]?.fixed === true;
  const columnCount = columns.length + (expandable ? 1 : 0) + (rowSelection ? 1 : 0);
  const titleCheckbox = rowSelection?.getTitleCheckboxProps?.();
  const fixedClass = leadingFixed ? ' ui-table-cell-fix-left' : '';
  const pagerSide = PAGER_SIDE[pager.config.position?.[0] ?? 'bottomRight'];
  const showPager = props.pagination !== false && pager.total > 0;

  return (
    <div className="ui-table-wrapper">
      <div className={`ui-table ui-table-${size}${props.bordered ? ' ui-table-bordered' : ''}`}>
        <div className="ui-table-container">
          <div
            className={`ui-table-content${scroll?.y !== undefined ? ' ui-table-scroll-y' : ''}`}
            style={{ maxHeight: scroll?.y }}
          >
            <table style={layoutStyle(props, columns)} aria-busy={loading || undefined}>
              <colgroup>
                {expandable && <col style={{ width: EXPAND_COLUMN_WIDTH }} />}
                {rowSelection && <col className="ui-table-selection-col" style={{ width: SELECTION_COLUMN_WIDTH }} />}
                {sizedColumns(columns).map((column, index) => (
                  <col key={columnId(column, index)} style={{ width: column.width }} />
                ))}
              </colgroup>
              {props.showHeader !== false && (
                <thead className="ui-table-thead">
                  <tr>
                    {expandable && (
                      <th
                        scope="col"
                        aria-label="Expand"
                        className={`ui-table-cell ui-table-row-expand-icon-cell${fixedClass}`}
                        style={leadingFixed ? { left: 0 } : undefined}
                      />
                    )}
                    {rowSelection && (
                      <th
                        scope="col"
                        className={`ui-table-cell ui-table-selection-column${fixedClass}`}
                        style={leadingFixed ? { left: expandable ? EXPAND_COLUMN_WIDTH : 0 } : undefined}
                      >
                        <CheckboxInput
                          size="sm"
                          label={titleCheckbox?.['aria-label'] ?? 'Select all rows on this page'}
                          isLabelHidden
                          isDisabled={titleCheckbox?.disabled || !selection.canSelectAll}
                          value={selection.allState}
                          onChange={() => selection.toggleAll(selection.allState !== true)}
                        />
                      </th>
                    )}
                    <TableHeaderCells
                      columns={columns}
                      leadingWidth={leadingWidth}
                      sort={sort}
                      filters={filters}
                      cell={props.components?.header?.cell}
                      onSort={changeSort}
                      onFilter={changeFilter}
                    />
                  </tr>
                </thead>
              )}
              <tbody className="ui-table-tbody">
                {pageRows.length === 0 ? (
                  <tr className="ui-table-placeholder">
                    <td className="ui-table-cell" colSpan={columnCount}>
                      {props.locale?.emptyText ?? 'Nothing to show'}
                    </td>
                  </tr>
                ) : (
                  <TableBody
                    rows={pageRows}
                    columns={columns}
                    columnCount={columnCount}
                    leadingWidth={leadingWidth}
                    leadingFixed={leadingFixed}
                    onRow={props.onRow}
                    rowClassName={props.rowClassName}
                    rowSelection={rowSelection}
                    expandable={expandable}
                    isSelected={selection.isSelected}
                    onToggleRow={selection.toggleRow}
                    isExpanded={(key) => expandedKeys.includes(key)}
                    onToggleExpand={toggleExpand}
                  />
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      {showPager && (
        <div className={`ui-table-pagination ui-table-pagination-${pagerSide}`}>
          <Pagination
            {...pager.config}
            size={pager.config.size ?? 'small'}
            current={pager.current}
            pageSize={pager.pageSize}
            total={pager.total}
            onChange={changePage}
          />
        </div>
      )}
    </div>
  );
}
