import type { ElementType, HTMLAttributes, Key, ReactNode, TdHTMLAttributes } from 'react';
import type { PaginationProps } from './Pagination';

export type SortOrder = 'ascend' | 'descend' | null;
export type FilterValue = Key | boolean;
export type ColumnFilters = Record<string, FilterValue[] | null>;
export type TableBreakpoint = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'xxl';
export type TableSize = 'small' | 'middle';

export interface ColumnType<T = any> {
  title?: ReactNode;
  key?: Key;
  /** Field to show; an array walks into nested objects. */
  dataIndex?: Key | readonly Key[];
  render?(value: any, record: T, index: number): ReactNode;
  width?: number | string;
  align?: 'left' | 'center' | 'right';
  /** One line per cell, cut with "…"; the full text is the cell's title. */
  ellipsis?: boolean;
  /** Keeps the column in view while scrolling sideways. Needs numeric widths on the fixed columns. */
  fixed?: 'left' | 'right' | boolean;
  className?: string;
  /** Shows the column only while one of these breakpoints matches. */
  responsive?: TableBreakpoint[];
  /** A compare function sorts in the browser; `true` only reports the choice through the table's onChange. */
  sorter?: boolean | ((a: T, b: T) => number);
  /** Present (null included) = the caller controls sorting. */
  sortOrder?: SortOrder;
  defaultSortOrder?: SortOrder;
  filters?: { text: ReactNode; value: FilterValue }[];
  onFilter?(value: FilterValue, record: T): boolean;
  onCell?(record: T, index?: number): HTMLAttributes<HTMLElement> & TdHTMLAttributes<HTMLElement>;
  /** Extra props for the header cell component. */
  onHeaderCell?(column: any): Record<string, any>;
}

export type TableColumnsType<T = any> = ColumnType<T>[];

export interface TablePaginationConfig extends PaginationProps {
  /** Where the pager sits under the table. Defaults to bottomRight. */
  position?: ('bottomLeft' | 'bottomCenter' | 'bottomRight')[];
}

export interface RowCheckboxProps {
  disabled?: boolean;
  'aria-label'?: string;
}

export interface TableRowSelection<T = any> {
  selectedRowKeys: Key[];
  onChange?(selectedRowKeys: Key[], selectedRows: T[]): void;
  /** Keep selected keys whose rows are no longer in dataSource. */
  preserveSelectedRowKeys?: boolean;
  getCheckboxProps?(record: T): RowCheckboxProps;
  getTitleCheckboxProps?(): RowCheckboxProps;
}

export interface TableExpandable<T = any> {
  expandedRowRender(record: T, index: number): ReactNode;
  rowExpandable?(record: T): boolean;
  /** Present = the caller controls which rows are open. */
  expandedRowKeys?: readonly Key[];
  onExpand?(expanded: boolean, record: T): void;
}

export interface SorterResult<T = any> {
  column?: ColumnType<T>;
  columnKey?: Key;
  field?: ColumnType<T>['dataIndex'];
  order?: SortOrder;
}

export interface TableChangeExtra<T = any> {
  action: 'paginate' | 'sort' | 'filter';
  /** All rows after filtering and sorting, before paging. */
  currentDataSource: T[];
}

export interface TableProps<T = any> {
  columns?: ColumnType<T>[];
  dataSource?: readonly T[];
  /** Field name or function giving each row's key. Defaults to `key`. */
  rowKey?: string | ((record: T, index?: number) => Key);
  size?: TableSize;
  bordered?: boolean;
  showHeader?: boolean;
  tableLayout?: 'auto' | 'fixed';
  scroll?: { x?: number | string | true; y?: number | string };
  /** Marks the table busy and shows dataSource as given (no sorting or filtering of placeholder rows). */
  loading?: boolean;
  pagination?: false | TablePaginationConfig;
  rowSelection?: TableRowSelection<T>;
  expandable?: TableExpandable<T>;
  rowClassName?: string | ((record: T, index: number) => string);
  onRow?(record: T, index?: number): HTMLAttributes<HTMLElement>;
  locale?: { emptyText?: ReactNode };
  components?: { header?: { cell?: ElementType } };
  onChange?(
    pagination: TablePaginationConfig,
    filters: ColumnFilters,
    sorter: SorterResult<T>,
    extra: TableChangeExtra<T>
  ): void;
}
