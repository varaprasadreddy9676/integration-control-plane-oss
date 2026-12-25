import { useCallback, useSyncExternalStore } from 'react';
import type { ColumnType, TableBreakpoint } from './table-types';

const QUERIES: Record<TableBreakpoint, string> = {
  xs: '(max-width: 575px)',
  sm: '(min-width: 576px)',
  md: '(min-width: 768px)',
  lg: '(min-width: 992px)',
  xl: '(min-width: 1200px)',
  xxl: '(min-width: 1600px)',
};
const NAMES = Object.keys(QUERIES) as TableBreakpoint[];

/** Drops the columns whose `responsive` breakpoints do not match the window. */
export function useResponsiveColumns<T>(columns: ColumnType<T>[]): ColumnType<T>[] {
  const isNeeded = columns.some((column) => column.responsive);
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!isNeeded) return () => undefined;
      const queries = NAMES.map((name) => window.matchMedia(QUERIES[name]));
      queries.forEach((query) => query.addEventListener('change', notify));
      return () => queries.forEach((query) => query.removeEventListener('change', notify));
    },
    [isNeeded]
  );
  const matching = useSyncExternalStore(
    subscribe,
    () => (isNeeded ? NAMES.filter((name) => window.matchMedia(QUERIES[name]).matches).join(' ') : ''),
    () => ''
  ).split(' ');
  return isNeeded
    ? columns.filter((column) => !column.responsive || column.responsive.some((name) => matching.includes(name)))
    : columns;
}
