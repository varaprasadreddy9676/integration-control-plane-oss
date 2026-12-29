import type { CSSProperties, ReactNode } from 'react';
import { AnimatedNumber } from '../motion/AnimatedNumber';
import './stat-pill-row.css';

export interface StatPillItem {
  title: string;
  value: number | null | undefined;
  /** Kept for call sites that pass a glyph; the row communicates status with a dot. */
  icon?: ReactNode;
  /** A CSS colour string for the status dot. */
  tone: string;
  /** null marks the "all"/total item — clicking it clears the filter. */
  filterValue: string | null;
  /** Optional history for the small, non-animated trend line. */
  trend?: number[];
}

interface StatPillRowProps {
  items: StatPillItem[];
  activeFilter: string | undefined;
  onFilterChange: (filterValue: string | undefined) => void;
}

/**
 * Status counts as a row of summary cards that double as filters. The dot and
 * trend line carry the status colour; the label and figure stay neutral.
 */
export const StatPillRow = ({ items, activeFilter, onFilterChange }: StatPillRowProps) => {
  const toggle = (filterValue: string | null) => {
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
    <div className="stat-filters" role="group" aria-label="Filter by status">
      {items.map((item) => {
        const isActive = item.filterValue === null ? !activeFilter : activeFilter === item.filterValue;
        return (
          <button
            key={item.title}
            type="button"
            className="stat-filters__item"
            onClick={() => toggle(item.filterValue)}
            aria-label={`${item.title} ${item.value?.toLocaleString() ?? 0}, filter`}
            aria-pressed={isActive}
            style={{ '--stat-tone': item.tone } as CSSProperties}
          >
            <span className="stat-filters__header">
              <span className="stat-filters__dot" aria-hidden="true" />
              <span className="stat-filters__label">{item.title}</span>
            </span>
            <span className="stat-filters__value">
              <AnimatedNumber value={item.value ?? 0} />
            </span>
            {sparkline(item.trend)}
          </button>
        );
      })}
    </div>
  );
};
