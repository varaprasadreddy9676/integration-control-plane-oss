import { useState, useCallback, useEffect } from 'react';
import type { ReactNode } from 'react';
import { Skeleton } from '@/components/common/controls';
import { Table } from './controls/Table';
import type { TableProps, ColumnType } from './controls/Table';
import { StatePanel } from './StatePanel';
import { Resizable } from 'react-resizable';
import type { ResizeCallbackData } from 'react-resizable';
import 'react-resizable/css/styles.css';
import { useIsMobile } from '../../hooks/use-mobile';
import './ModernTable.css';

interface ResizableColumnType<T> extends ColumnType<T> {
  resizable?: boolean;
  mobileLabel?: string;
}

function formatColumnLabel(value: string | number): string {
  return String(value)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\w/, (first) => first.toUpperCase());
}

export function getMobileColumnLabel<T>(column: ResizableColumnType<T>): string {
  if (column.mobileLabel?.trim()) return column.mobileLabel.trim();
  if (typeof column.title === 'string' && column.title.trim()) return column.title.trim();

  const dataIndex = Array.isArray(column.dataIndex) ? column.dataIndex[column.dataIndex.length - 1] : column.dataIndex;
  const label = dataIndex ?? column.key;
  return typeof label === 'string' || typeof label === 'number' ? formatColumnLabel(label) : '';
}

function getColumnIdentity<T>(column: ResizableColumnType<T>, index: number): string {
  if (column.key !== undefined) return `key:${typeof column.key}:${String(column.key)}`;
  if (column.dataIndex !== undefined) return `data:${JSON.stringify(column.dataIndex)}`;
  return `index:${index}`;
}

export function preserveResizedColumnWidths<T>(
  current: ResizableColumnType<T>[],
  incoming: ResizableColumnType<T>[]
): ResizableColumnType<T>[] {
  const widths = new Map<string, number>();
  current.forEach((column, index) => {
    if (typeof column.width === 'number') {
      widths.set(getColumnIdentity(column, index), column.width);
    }
  });

  return incoming.map((column, index) => {
    const width = widths.get(getColumnIdentity(column, index));
    return width === undefined ? column : { ...column, width };
  });
}

const ResizableTitle = (props: any) => {
  const { onResize, onResizeStop, width, ...restProps } = props;

  // Percent widths cannot be dragged: there is no pixel size to start from.
  if (typeof width !== 'number' || !onResize) {
    return <th {...restProps} />;
  }

  return (
    <Resizable
      width={width}
      height={0}
      handle={
        <span
          className="react-resizable-handle"
          onClick={(e) => e.stopPropagation()}
        />
      }
      onResize={onResize}
      onResizeStop={onResizeStop}
      draggableOpts={{ enableUserSelectHack: false }}
    >
      <th {...restProps} />
    </Resizable>
  );
};

interface ModernTableProps<T> extends Omit<TableProps<T>, 'loading'> {
  loading?: boolean | { spinning?: boolean };
  columns: ResizableColumnType<T>[];
  renderSummary?: (record: T) => ReactNode;
  /** Column names shown once above summary rows. */
  summaryHeader?: ReactNode;
  enableResize?: boolean;
  onColumnResize?: (columnKey: string, width: number) => void;
  stickyHeader?: boolean;
  emptyState?: {
    icon?: ReactNode;
    title: ReactNode;
    description?: ReactNode;
    action?: ReactNode;
  };
}

export function ModernTable<T extends object>({
  columns: initialColumns,
  renderSummary,
  summaryHeader,
  enableResize = true,
  onColumnResize,
  stickyHeader = true,
  emptyState,
  ...tableProps
}: ModernTableProps<T>) {
  const isMobile = useIsMobile();
  const [columns, setColumns] = useState(initialColumns);

  useEffect(() => {
    setColumns((current) =>
      current === initialColumns ? current : preserveResizedColumnWidths(current, initialColumns)
    );
  }, [initialColumns]);

  const isLoading =
    typeof tableProps.loading === 'boolean'
      ? tableProps.loading
      : Boolean(tableProps.loading?.spinning);

  const paginationConfig = typeof tableProps.pagination === 'object' ? tableProps.pagination : undefined;
  const skeletonRowCount = typeof paginationConfig?.pageSize === 'number' ? paginationConfig.pageSize : 10;
  const skeletonRows = Array.from({ length: skeletonRowCount }, (_, index) => ({
    __skeleton: true,
    __skeletonKey: `skeleton-${index}`,
  })) as any[];
  const rowKey = tableProps.rowKey;

  const handleResize = useCallback(
    (index: number) =>
      (_: any, { size }: ResizeCallbackData) => {
        setColumns((prev) => {
          const nextColumns = [...prev];
          nextColumns[index] = {
            ...nextColumns[index],
            width: size.width,
          };
          return nextColumns;
        });
      },
    []
  );

  const mergedColumns = columns.map((col, index) => {
    const originalRender = col.render;
    const skeletonWidth =
      typeof col.width === 'number' ? Math.max(80, Math.min(160, Math.round(col.width * 0.6))) : 120;

    const label = getMobileColumnLabel(col);

    return {
      ...col,
      // Card mode has no sideways scrolling, so there is nothing to pin.
      fixed: isMobile ? undefined : col.fixed,
      width: isMobile ? undefined : col.width,
      render: (value: any, record: any, renderIndex: number) => {
        if (record?.__skeleton) {
          return <Skeleton.Input active size="small" style={{ width: skeletonWidth }} />;
        }
        return originalRender ? originalRender(value, record, renderIndex) : value;
      },
      onHeaderCell: (column: ResizableColumnType<T>) => ({
        width: column.width,
        onResize: enableResize && col.resizable !== false ? handleResize(index) : undefined,
        onResizeStop:
          enableResize && col.resizable !== false && onColumnResize
            ? (_: any, { size }: ResizeCallbackData) => {
                const colKey =
                  col.key !== undefined ? String(col.key) : typeof col.dataIndex === 'string' ? col.dataIndex : '';
                if (colKey) onColumnResize(colKey, Math.round(size.width));
              }
            : undefined,
      }),
      onCell: (record: T, rowIndex?: number) => {
        const cellProps = col.onCell?.(record, rowIndex) || {};
        return isMobile ? { ...cellProps, 'data-label': label } : cellProps;
      },
    };
  });

  const effectiveRowKey = isLoading ? '__skeletonKey' : rowKey;

  const mergedLocale = (() => {
    if (isLoading) return tableProps.locale;

    // Every table gets the shared empty state, including
    // callers that have not supplied route-specific copy yet.
    const emptyText = (
      <StatePanel
        glyph="searching"
        size="compact"
        title={emptyState?.title || 'No records found'}
        description={emptyState?.description}
        actions={emptyState?.action}
      />
    );

    return {
      ...(tableProps.locale || {}),
      emptyText: tableProps.locale?.emptyText ?? emptyText,
    };
  })();

  return (
    <div className="modern-table-container">
      <div className={`modern-table-wrapper${stickyHeader ? ' modern-table-wrapper--sticky' : ''}${isMobile ? ' mobile-card-mode' : ''}`}>
        <Table<T>
          {...tableProps}
          loading={isLoading}
          columns={renderSummary && !isLoading
            ? [{ key: 'summary', title: summaryHeader ?? '', render: (_, record) => renderSummary(record) }]
            : mergedColumns as ColumnType<T>[]}
          dataSource={isLoading ? (skeletonRows as T[]) : tableProps.dataSource}
          rowKey={effectiveRowKey}
          rowSelection={
            isLoading
              ? undefined
              : tableProps.rowSelection && {
                  ...tableProps.rowSelection,
                  getCheckboxProps: (record: any) => ({
                    ...(tableProps.rowSelection?.getCheckboxProps?.(record) ?? {}),
                    'aria-label': `Select ${record?.name ?? record?.eventType ?? record?.id ?? 'row'}`,
                  }),
                }
          }
          expandable={isLoading ? undefined : tableProps.expandable}
          scroll={isMobile || renderSummary ? undefined : { x: 'max-content', ...tableProps.scroll }}
          locale={mergedLocale}
          components={{
            header: {
              cell: ResizableTitle,
            },
          }}
        />
      </div>
    </div>
  );
}
