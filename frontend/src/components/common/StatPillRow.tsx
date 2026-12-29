import type { CSSProperties, ReactNode } from 'react';
import { AnimatedNumber } from '../motion/AnimatedNumber';
import './stat-pill-row.css';

export interface StatPillItem {
  title: string;
  value: ReactNode;
  /** Kept for call sites that pass a glyph; the row communicates status with a dot. */
  icon?: ReactNode;
  /** A CSS colour string for the status dot. */
  tone: string;
  /** null marks the "all"/total item — clicking it clears the filter. */
  /** Omit when the item is a plain, non-filtering summary. */
  filterValue?: string | null;
  /** Optional action for a summary that navigates to a real filtered view. */
  onClick?: () => void;
  /** Supporting text retained for summaries that explain the number. */
  detail?: ReactNode;
  /** Optional history for the small, non-animated trend line. */
  trend?: number[];
  /** Replaces the default "<title> <n>, filter" name, for cards that open another page. */
  ariaLabel?: string;
}

interface StatPillRowProps {
  items: StatPillItem[];
  activeFilter?: string;
  onFilterChange?: (filterValue: string | undefined) => void;
}

/**
 * Status counts as a row of summary cards that double as filters. The dot and
 * trend line carry the status colour; the label and figure stay neutral.
 */
export const StatPillRow = ({ items, activeFilter, onFilterChange }: StatPillRowProps) => {
  const toggle = (filterValue: string | null) => {
    if (!onFilterChange) return;
    if (filterValue === null) {
      onFilterChange(undefined);
    } else {
      onFilterChange(activeFilter === filterValue ? undefined : filterValue);
    }
  };

  const sparkline = (trend: number[] | undefined) => {
    if (!trend?.length) return null;

    const values = trend.map((value) => (Number.isFinite(value) ? Math.max(0, value) : 0));
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;
    const points = values.map((value, index) => {
      const x = values.length === 1 ? 32 : 2 + (index / (values.length - 1)) * 60;
      const y = 21 - ((value - min) / range) * 18;
      return `${x.toFixed(2)} ${y.toFixed(2)}`;
    });
    const line = `M ${points.join(' L ')}`;
    const fill = `M 2 22 L ${points.join(' L ')} L 62 22 Z`;

    return (
      <svg className="stat-filters__sparkline" viewBox="0 0 64 24" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <path className="stat-filters__sparkline-fill" d={fill} />
        <path className="stat-filters__sparkline-line" d={line} />
      </svg>
    );
  };

  return (
    <div className="stat-filters" role="group" aria-label={onFilterChange ? 'Filter by status' : 'Summary'}>
      {items.map((item) => {
        const canFilter = Boolean(onFilterChange && item.filterValue !== undefined);
        const isActive = canFilter && (item.filterValue === null ? !activeFilter : activeFilter === item.filterValue);
        const isInteractive = canFilter || Boolean(item.onClick);
        const content = (
          <>
            <span className="stat-filters__header">
              <span className="stat-filters__dot" aria-hidden="true" />
              <span className="stat-filters__label">{item.title}</span>
            </span>
            <span className="stat-filters__value">
              <AnimatedNumber value={item.value ?? 0} />
            </span>
            {item.detail && <span className="stat-filters__detail">{item.detail}</span>}
            {sparkline(item.trend)}
          </>
        );

        if (!isInteractive) {
          return (
            <div key={item.title} className="stat-filters__item stat-filters__item--static" style={{ '--stat-tone': item.tone } as CSSProperties}>
              {content}
            </div>
          );
        }

        return (
          <button
            key={item.title}
            type="button"
            className="stat-filters__item"
            onClick={() => {
              if (item.onClick) item.onClick();
              else if (canFilter) toggle(item.filterValue as string | null);
            }}
            aria-label={item.ariaLabel ?? `${item.title} ${item.value?.toLocaleString() ?? 0}${canFilter ? ', filter' : ''}`}
            aria-pressed={canFilter ? isActive : undefined}
            style={{ '--stat-tone': item.tone } as CSSProperties}
          >
            {content}
          </button>
        );
      })}
    </div>
  );
};
