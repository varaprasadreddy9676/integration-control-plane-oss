import { TimeInput } from '@astryxdesign/core/TimeInput';
import dayjs, { type Dayjs } from 'dayjs';
import type { CSSProperties } from 'react';
import { astryxSize, type ControlSize, cx, useFieldStatus } from './fieldShared';
import { Select } from './Select';

type IsoTime = NonNullable<Parameters<NonNullable<Parameters<typeof TimeInput>[0]['onChange']>>[0]>;

export interface TimePickerProps {
  value?: Dayjs | null;
  /** The previous value's day (or today) at the chosen time, with zero seconds; null when cleared. */
  onChange?: (value: Dayjs | null) => void;
  /** `mm` asks only for the minute of an hour. */
  format?: 'HH:mm' | 'mm';
  id?: string;
  'aria-label'?: string;
  placeholder?: string;
  size?: ControlSize;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
}

const MINUTES = Array.from({ length: 60 }, (_, minute) => ({ value: minute, label: String(minute).padStart(2, '0') }));

export const TimePicker = ({ value, onChange, format = 'HH:mm', placeholder = 'Select time', size, disabled, className, style, ...rest }: TimePickerProps) => {
  const status = useFieldStatus();
  const base = (value ?? dayjs()).second(0).millisecond(0);
  if (format === 'mm') {
    return (
      <Select
        {...rest}
        showSearch
        options={MINUTES}
        value={value ? value.minute() : undefined}
        onChange={(minute: number) => onChange?.(base.minute(minute))}
        placeholder={placeholder}
        size={size}
        disabled={disabled}
        className={className}
        style={style}
      />
    );
  }
  const handleChange = (time: IsoTime | undefined) => {
    if (!time) {
      onChange?.(null);
      return;
    }
    const [hour, minute] = time.split(':').map(Number);
    onChange?.(base.hour(hour).minute(minute));
  };
  return (
    <TimeInput
      {...rest}
      label={rest['aria-label'] ?? placeholder}
      isLabelHidden
      value={value ? (value.format('HH:mm') as IsoTime) : undefined}
      onChange={handleChange}
      hourFormat="24h"
      hasClear
      placeholder={placeholder}
      size={astryxSize(size)}
      isDisabled={disabled}
      status={status === 'error' ? { type: 'error' } : undefined}
      containerClassName={cx('ui-date-field', className)}
      containerStyle={style}
    />
  );
};
