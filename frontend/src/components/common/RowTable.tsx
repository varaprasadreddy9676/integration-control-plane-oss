import { Text } from '@astryxdesign/core/Text';
import type { ReactNode } from 'react';

export interface RowTableColumn<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** Grid track, for example '2fr' or '8rem'. Defaults to '1fr'. */
  width?: string;
}

interface RowTableProps<T> {
  label: string;
  columns: RowTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  emptyText?: string;
}

/** A plain, accessible table made of Astryx text. Used where a screen needs aligned columns. */
export function RowTable<T>({ label, columns, rows, rowKey, emptyText = 'Nothing to show' }: RowTableProps<T>) {
  const template = columns.map((c) => c.width ?? 'minmax(0, 1fr)').join(' ');
  const line = {
    display: 'grid',
    gridTemplateColumns: template,
    gap: 'var(--spacing-3)',
    alignItems: 'center',
    paddingBlock: 'var(--spacing-2)',
    borderBottom: 'var(--border-subtle)',
    overflowWrap: 'anywhere' as const,
  };
  return (
    <div role="table" aria-label={label} style={{ overflowX: 'auto' }}>
      <div role="row" style={line}>
        {columns.map((c) => (
          <div role="columnheader" key={c.key}>
            <Text type="supporting" color="secondary">
              {c.header}
            </Text>
          </div>
        ))}
      </div>
      {rows.length === 0 ? (
        <div role="row" style={line}>
          <div role="cell" style={{ gridColumn: '1 / -1' }}>
            <Text color="secondary">{emptyText}</Text>
          </div>
        </div>
      ) : (
        rows.map((row) => (
          <div role="row" key={rowKey(row)} style={line}>
            {columns.map((c) => (
              <div role="cell" key={c.key}>
                {c.render(row)}
              </div>
            ))}
          </div>
        ))
      )}
    </div>
  );
}
