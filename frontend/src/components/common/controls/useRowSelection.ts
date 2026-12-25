import { useRef } from 'react';
import type { ChangeEvent, Key } from 'react';
import type { TableRow } from './table-model';
import type { TableRowSelection } from './table-types';

/** Checkbox selection for one page of rows, with shift-click to select a range. */
export function useRowSelection<T>(
  selection: TableRowSelection<T> | undefined,
  pageRows: TableRow<T>[],
  allRows: TableRow<T>[]
) {
  const lastIndex = useRef<number | null>(null);
  const selected = new Set<Key>(selection?.selectedRowKeys);
  const selectable = pageRows.filter(({ record }) => !selection?.getCheckboxProps?.(record)?.disabled);
  const selectedOnPage = selectable.filter(({ key }) => selected.has(key)).length;

  const report = (keys: Key[]) => {
    const recordOf = new Map(allRows.map(({ key, record }) => [key, record]));
    const kept = selection?.preserveSelectedRowKeys ? keys : keys.filter((key) => recordOf.has(key));
    selection?.onChange?.(kept, kept.flatMap((key) => (recordOf.has(key) ? [recordOf.get(key) as T] : [])));
  };

  const apply = (rows: TableRow<T>[], isChecked: boolean) => {
    const changed = rows.map(({ key }) => key);
    const others = (selection?.selectedRowKeys ?? []).filter((key) => !changed.includes(key));
    report(
      isChecked
        ? [...(selection?.selectedRowKeys ?? []), ...changed.filter((key) => !selected.has(key))]
        : others
    );
  };

  const toggleRow = (index: number, isChecked: boolean, event: ChangeEvent<HTMLInputElement>) => {
    const from = lastIndex.current;
    const isRange = (event.nativeEvent as MouseEvent).shiftKey && from !== null;
    const range = isRange ? pageRows.slice(Math.min(from, index), Math.max(from, index) + 1) : [pageRows[index]];
    lastIndex.current = index;
    apply(range.filter((row) => selectable.includes(row)), isChecked);
  };

  return {
    isSelected: (key: Key) => selected.has(key),
    toggleRow,
    toggleAll: (isChecked: boolean) => apply(selectable, isChecked),
    canSelectAll: selectable.length > 0,
    allState: (selectedOnPage === 0
      ? false
      : selectedOnPage === selectable.length || 'indeterminate') as boolean | 'indeterminate',
  };
}
