import type { CSSProperties, Key } from 'react';
import type { ColumnFilters, ColumnType, FilterValue, SortOrder, SorterResult, TableProps } from './table-types';

export const SELECTION_COLUMN_WIDTH = 40;
export const EXPAND_COLUMN_WIDTH = 48;

export interface TableRow<T> {
  key: Key;
  record: T;
}

export interface SortState<T> {
  id: string;
  order: 'ascend' | 'descend';
  /** Kept with the state so rows stay sorted while the column is hidden. */
  column: ColumnType<T>;
}

export const columnId = <T,>(column: ColumnType<T>, index: number): string =>
  String(column.key ?? (Array.isArray(column.dataIndex) ? column.dataIndex.join('.') : column.dataIndex) ?? index);

export const columnName = <T,>(column: ColumnType<T>, index: number): string =>
  typeof column.title === 'string' && column.title ? column.title : columnId(column, index);

export const readValue = <T,>(record: T, dataIndex: ColumnType<T>['dataIndex']): any => {
  if (dataIndex === undefined) return undefined;
  const path = (Array.isArray(dataIndex) ? dataIndex : [dataIndex]) as Key[];
  return path.reduce<any>((value, step) => value?.[step as string], record);
};

export const toRows = <T,>(data: readonly T[], rowKey: TableProps<T>['rowKey'] = 'key'): TableRow<T>[] =>
  data.map((record, index) => ({
    record,
    key: (typeof rowKey === 'function' ? rowKey(record, index) : (record as any)?.[rowKey]) ?? index,
  }));

export const initialSort = <T,>(columns: ColumnType<T>[]): SortState<T> | null => {
  const index = columns.findIndex((column) => column.sorter && column.defaultSortOrder);
  if (index < 0) return null;
  return { id: columnId(columns[index], index), order: columns[index].defaultSortOrder!, column: columns[index] };
};

/** The caller's sort when any column carries `sortOrder`, otherwise the table's own. */
export const activeSort = <T,>(columns: ColumnType<T>[], own: SortState<T> | null): SortState<T> | null => {
  if (columns.some((column) => 'sortOrder' in column && column.sortOrder !== undefined)) {
    const index = columns.findIndex((column) => column.sortOrder);
    if (index < 0) return null;
    return { id: columnId(columns[index], index), order: columns[index].sortOrder!, column: columns[index] };
  }
  if (!own) return null;
  const current = columns.find((column, index) => columnId(column, index) === own.id);
  return current ? { ...own, column: current } : own;
};

const NEXT_ORDER: Record<string, SortOrder> = { none: 'ascend', ascend: 'descend', descend: null };
export const nextOrder = (order: SortOrder | undefined): SortOrder => NEXT_ORDER[order ?? 'none'];

export const arrangeRows = <T,>(
  rows: TableRow<T>[],
  columns: ColumnType<T>[],
  filters: Record<string, FilterValue[]>,
  sort: SortState<T> | null
): TableRow<T>[] => {
  const filtered = columns.reduce((kept, column, index) => {
    const chosen = filters[columnId(column, index)];
    if (!chosen?.length || !column.onFilter) return kept;
    return kept.filter(({ record }) => chosen.some((value) => column.onFilter!(value, record)));
  }, rows);
  const compare = sort?.column.sorter;
  if (!sort || typeof compare !== 'function') return filtered;
  const direction = sort.order === 'ascend' ? 1 : -1;
  return [...filtered].sort((a, b) => direction * compare(a.record, b.record));
};

export const describeSort = <T,>(sort: SortState<T> | null): SorterResult<T> =>
  sort
    ? { column: sort.column, columnKey: sort.column.key, field: sort.column.dataIndex, order: sort.order }
    : {};

export const describeFilters = <T,>(
  columns: ColumnType<T>[],
  filters: Record<string, FilterValue[]>
): ColumnFilters =>
  Object.fromEntries(
    columns.flatMap((column, index) => {
      const id = columnId(column, index);
      return column.filters ? [[id, filters[id]?.length ? filters[id] : null]] : [];
    })
  );

const widthOf = (width: ColumnType['width']) => (typeof width === 'number' ? width : 0);
const isFixedLeft = (column: ColumnType) => column.fixed === 'left' || column.fixed === true;

/** Sticky offsets for fixed columns, added up from their declared widths. */
export const fixedStyles = <T,>(columns: ColumnType<T>[], leadingWidth: number): (CSSProperties | undefined)[] =>
  columns.map((column, index) => {
    const sum = (others: ColumnType<T>[]) => others.reduce((total, other) => total + widthOf(other.width), 0);
    if (isFixedLeft(column)) return { left: leadingWidth + sum(columns.slice(0, index).filter(isFixedLeft)) };
    if (column.fixed === 'right') {
      return { right: sum(columns.slice(index + 1).filter((other) => other.fixed === 'right')) };
    }
    return undefined;
  });

export const cellClassName = <T,>(column: ColumnType<T>): string =>
  [
    'ui-table-cell',
    column.ellipsis && 'ui-table-cell-ellipsis',
    isFixedLeft(column) && 'ui-table-cell-fix-left',
    column.fixed === 'right' && 'ui-table-cell-fix-right',
    column.className,
  ]
    .filter(Boolean)
    .join(' ');
