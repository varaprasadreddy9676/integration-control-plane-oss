import { useMemo, useSyncExternalStore } from 'react';
import type { ComponentPropsWithRef, CSSProperties } from 'react';
import './grid.css';

export type Breakpoint = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'xxl';
export type ResponsiveBreakpoint = Breakpoint;
export type Screens = Partial<Record<Breakpoint, boolean>>;

const BREAKPOINTS: readonly Breakpoint[] = ['xs', 'sm', 'md', 'lg', 'xl', 'xxl'];

/** `xs` is only true on phones; the others stay true at every wider size. grid.css repeats these widths. */
const QUERIES: Record<Breakpoint, string> = {
  xs: '(max-width: 575px)',
  sm: '(min-width: 576px)',
  md: '(min-width: 768px)',
  lg: '(min-width: 992px)',
  xl: '(min-width: 1200px)',
  xxl: '(min-width: 1600px)',
};

const subscribe = (onChange: () => void) => {
  const lists = BREAKPOINTS.map((name) => window.matchMedia(QUERIES[name]));
  lists.forEach((list) => list.addEventListener('change', onChange));
  return () => lists.forEach((list) => list.removeEventListener('change', onChange));
};

/** A string, because the store compares snapshots by identity. */
const readMatches = () =>
  BREAKPOINTS.filter((name) => window.matchMedia(QUERIES[name]).matches).join(' ');

const useBreakpoint = (): Screens => {
  const matches = useSyncExternalStore(subscribe, readMatches, () => '');
  return useMemo(() => {
    const active = matches.split(' ');
    return Object.fromEntries(BREAKPOINTS.map((name) => [name, active.includes(name)]));
  }, [matches]);
};

export const Grid = { useBreakpoint };

const classNames = (...names: (string | undefined | false)[]) => names.filter(Boolean).join(' ');

export interface RowProps extends ComponentPropsWithRef<'div'> {
  /** Pixels between columns, or `[between columns, between wrapped lines]`. */
  gutter?: number | [number, number];
  align?: 'top' | 'middle' | 'bottom' | 'stretch';
}

export const Row = ({ gutter = 0, align, className, style, ...props }: RowProps) => {
  const [columnGutter, rowGutter] = Array.isArray(gutter) ? gutter : [gutter, 0];
  const rowStyle = { '--ui-row-gutter': `${columnGutter}px`, rowGap: rowGutter, ...style } as CSSProperties;
  return (
    <div {...props} className={classNames('ui-row', align && `ui-row-${align}`, className)} style={rowStyle} />
  );
};

export interface ColProps extends ComponentPropsWithRef<'div'>, Partial<Record<Breakpoint, number>> {
  /** Columns out of 24 at every width; a breakpoint prop replaces it from that width up. */
  span?: number;
}

export const Col = ({ span, xs, sm, md, lg, xl, xxl, className, style, ...props }: ColProps) => {
  const own: Partial<Record<Breakpoint, number>> = { xs: xs ?? span, sm, md, lg, xl, xxl };
  // Every width is set on every column. Otherwise a column nested in another would inherit its parent's spans.
  const { widths } = BREAKPOINTS.reduce<{ widths: Record<string, string>; current: string }>(
    ({ widths: done, current }, name) => {
      const value = own[name];
      const width = value === undefined ? current : `${(value / 24) * 100}%`;
      return { widths: { ...done, [`--ui-col-${name}`]: width }, current: width };
    },
    { widths: {}, current: 'auto' }
  );
  return <div {...props} className={classNames('ui-col', className)} style={{ ...widths, ...style } as CSSProperties} />;
};
