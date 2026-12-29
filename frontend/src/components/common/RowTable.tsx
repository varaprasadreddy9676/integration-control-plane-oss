import { Text } from '@astryxdesign/core/Text';
import type { CSSProperties, ReactNode } from 'react';
import './row-table.css';

export interface RowTableColumn<T> {
  key: string;
  header: string;
  /** Shown instead of the header text, for example a select-all checkbox. */
  headerContent?: ReactNode;
  render: (row: T) => ReactNode;
  /** Grid track, for example '2fr' or '8rem'. Defaults to '1fr'. */
  width?: string;
}

interface RowTableProps<T> {
  label: string;
  columns: RowTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  rowAttributes?: (row: T) => Record<string, string | undefined>;
  emptyText?: string;
}

/** A plain, accessible table made of Astryx text. Used where a screen needs aligned columns. */
export function RowTable<T>({ label, columns, rows, rowKey, rowAttributes, emptyText = 'Nothing to show' }: RowTableProps<T>) {
  const template = columns.map((c) => c.width ?? 'minmax(0, 1fr)').join(' ');
  // Columns on a wide screen; on a phone each row stacks into labelled lines (row-table.css).
  const columnsStyle = { '--row-table-columns': template } as CSSProperties;
  return (
    <div role="table" aria-label={label} className="row-table" style={columnsStyle}>
      <div role="row" className="row-table__line row-table__head">
        {columns.map((c) => (
          <div role="columnheader" key={c.key}>
            {c.headerContent ?? (
              <Text type="supporting" color="secondary">
                {c.header}
              </Text>
            )}
          </div>
        ))}
      </div>
      {rows.length === 0 ? (
        <div role="row" className="row-table__line">
          <div role="cell" className="row-table__empty">
            <Text color="secondary">{emptyText}</Text>
          </div>
        </div>
      ) : (
        rows.map((row) => (
          <div role="row" key={rowKey(row)} className="row-table__line row-table__row" {...rowAttributes?.(row)}>
            {columns.map((c) => (
              <div role="cell" key={c.key} data-label={c.header || undefined}>
                {c.render(row)}
              </div>
            ))}
          </div>
        ))
      )}
    </div>
  );
}
