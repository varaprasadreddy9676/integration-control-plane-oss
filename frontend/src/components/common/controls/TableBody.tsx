import { Fragment, isValidElement } from 'react';
import type { CSSProperties, ChangeEvent, Key, ReactNode } from 'react';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { EXPAND_COLUMN_WIDTH, cellClassName, columnId, fixedStyles, readValue } from './table-model';
import type { TableRow } from './table-model';
import type { ColumnType, TableProps } from './table-types';

/** Plain text of a cut-off cell, so the whole value shows on hover. */
const hoverText = (content: ReactNode): string | undefined => {
  if (typeof content === 'string' || typeof content === 'number') return String(content);
  const inner = isValidElement<{ children?: ReactNode }>(content) ? content.props.children : undefined;
  return typeof inner === 'string' ? inner : undefined;
};

interface DataCellProps<T> {
  column: ColumnType<T>;
  record: T;
  index: number;
  offset?: CSSProperties;
}

function DataCell<T>({ column, record, index, offset }: DataCellProps<T>) {
  const value = readValue(record, column.dataIndex);
  const content: ReactNode = column.render ? column.render(value, record, index) : value;
  const { className, style, ...cellProps } = column.onCell?.(record, index) ?? {};
  return (
    <td
      title={column.ellipsis ? hoverText(content) : undefined}
      {...cellProps}
      className={[cellClassName(column), className].filter(Boolean).join(' ')}
      style={{ ...offset, textAlign: column.align, ...style }}
    >
      {content}
    </td>
  );
}

interface TableBodyProps<T> extends Pick<TableProps<T>, 'onRow' | 'rowClassName' | 'rowSelection' | 'expandable'> {
  rows: TableRow<T>[];
  columns: ColumnType<T>[];
  columnCount: number;
  leadingWidth: number;
  /** Set when the leading checkbox and expand columns stay in view with a fixed first column. */
  leadingFixed: boolean;
  isSelected: (key: Key) => boolean;
  onToggleRow: (index: number, isChecked: boolean, event: ChangeEvent<HTMLInputElement>) => void;
  isExpanded: (key: Key) => boolean;
  onToggleExpand: (row: TableRow<T>) => void;
}

export function TableBody<T>({
  rows,
  columns,
  columnCount,
  leadingWidth,
  leadingFixed,
  onRow,
  rowClassName,
  rowSelection,
  expandable,
  isSelected,
  onToggleRow,
  isExpanded,
  onToggleExpand,
}: TableBodyProps<T>) {
  const offsets = fixedStyles(columns, leadingWidth);
  const fixedClass = leadingFixed ? ' ui-table-cell-fix-left' : '';
  const selectionOffset = leadingFixed ? { left: expandable ? EXPAND_COLUMN_WIDTH : 0 } : undefined;

  return rows.map((row, index) => {
    const { key, record } = row;
    const { className, ...rowProps } = onRow?.(record, index) ?? {};
    const callerClass = typeof rowClassName === 'function' ? rowClassName(record, index) : rowClassName;
    const checked = Boolean(rowSelection) && isSelected(key);
    const canExpand = Boolean(expandable) && (expandable?.rowExpandable?.(record) ?? true);
    const open = canExpand && isExpanded(key);
    const checkbox = rowSelection?.getCheckboxProps?.(record);
    return (
      <Fragment key={key}>
        <tr
          {...rowProps}
          data-row-key={key}
          className={['ui-table-row', checked && 'ui-table-row-selected', callerClass, className].filter(Boolean).join(' ')}
        >
          {expandable && (
            <td className={`ui-table-cell ui-table-row-expand-icon-cell${fixedClass}`} style={leadingFixed ? { left: 0 } : undefined}>
              {canExpand && (
                <button
                  type="button"
                  className={`ui-table-row-expand-icon ui-table-row-expand-icon-${open ? 'expanded' : 'collapsed'}`}
                  aria-label={open ? 'Collapse row' : 'Expand row'}
                  aria-expanded={open}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleExpand(row);
                  }}
                />
              )}
            </td>
          )}
          {rowSelection && (
            // Ticking a row must not also trigger the row's own click.
            <td
              className={`ui-table-cell ui-table-selection-column${fixedClass}`}
              style={selectionOffset}
              onClick={(event) => event.stopPropagation()}
            >
              <CheckboxInput
                size="sm"
                label={checkbox?.['aria-label'] ?? 'Select row'}
                isLabelHidden
                isDisabled={checkbox?.disabled}
                value={checked}
                onChange={(isChecked, event) => onToggleRow(index, isChecked, event)}
              />
            </td>
          )}
          {columns.map((column, position) => (
            <DataCell
              key={columnId(column, position)}
              column={column}
              record={record}
              index={index}
              offset={offsets[position]}
            />
          ))}
        </tr>
        {open && expandable && (
          <tr className="ui-table-expanded-row">
            <td className="ui-table-cell" colSpan={columnCount}>
              {expandable.expandedRowRender(record, index)}
            </td>
          </tr>
        )}
      </Fragment>
    );
  });
}
