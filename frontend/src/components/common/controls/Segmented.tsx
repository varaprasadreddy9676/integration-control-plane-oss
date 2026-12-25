import type { ReactNode } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import './segmented.css';

export type SegmentedValue = string | number;

export interface SegmentedOption {
  value: SegmentedValue;
  /** The visible text, or the accessible name when `icon` is shown in its place. */
  label: string;
  /** Shown instead of the label. */
  icon?: ReactNode;
}

export interface SegmentedProps {
  options: SegmentedOption[];
  value?: SegmentedValue;
  onChange: (value: SegmentedValue) => void;
  size?: 'small';
  /** Names the group for screen readers. */
  'aria-label': string;
}

/** Astryx compares string values; callers may use numbers, so each value is mapped back on change. */
export const Segmented = ({ options, value, onChange, size, 'aria-label': ariaLabel }: SegmentedProps) => (
  <SegmentedControl
    className="ui-segmented"
    label={ariaLabel}
    size={size === 'small' ? 'sm' : 'md'}
    value={String(value ?? '')}
    onChange={(next) => {
      const picked = options.find((option) => String(option.value) === next);
      if (picked) onChange(picked.value);
    }}
  >
    {options.map((option) => (
      <SegmentedControlItem
        key={option.value}
        value={String(option.value)}
        label={option.label}
        icon={option.icon}
        isLabelHidden={option.icon !== undefined}
      />
    ))}
  </SegmentedControl>
);
