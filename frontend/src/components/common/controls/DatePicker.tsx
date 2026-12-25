import { DateInput } from '@astryxdesign/core/DateInput';
import { DateRangeInput } from '@astryxdesign/core/DateRangeInput';
import dayjs, { type Dayjs } from 'dayjs';
import { type CSSProperties, useEffect, useRef } from 'react';
import { astryxSize, type ControlSize, cx, useFieldStatus } from './fieldShared';

const ISO_DATE = 'YYYY-MM-DD';
type IsoDate = NonNullable<Parameters<NonNullable<Parameters<typeof DateInput>[0]['onChange']>>[0]>;

const toIso = (date: Dayjs) => date.format(ISO_DATE) as IsoDate;

interface CommonProps {
  id?: string;
  'aria-label'?: string;
  placeholder?: string;
  size?: ControlSize;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
}

export interface DatePickerProps extends CommonProps {
  value?: Dayjs | null;
  /** The chosen day, keeping the time of the previous value (or of now); null when cleared. */
  onChange?: (value: Dayjs | null) => void;
}

const DatePickerBase = ({ value, onChange, placeholder = 'Select date', size, disabled, className, style, ...rest }: DatePickerProps) => {
  const status = useFieldStatus();
  const handleChange = (iso: IsoDate | undefined) => {
    if (!iso) {
      onChange?.(null);
      return;
    }
    const day = dayjs(iso);
    const time = value ?? dayjs();
    onChange?.(day.hour(time.hour()).minute(time.minute()).second(time.second()).millisecond(time.millisecond()));
  };
  return (
    <DateInput
      {...rest}
      label={rest['aria-label'] ?? placeholder}
      isLabelHidden
      value={value?.isValid() ? toIso(value) : undefined}
      onChange={handleChange}
      placeholder={placeholder}
      format={(iso) => iso}
      hasClear
      size={astryxSize(size)}
      isDisabled={disabled}
      status={status === 'error' ? { type: 'error' } : undefined}
      containerClassName={cx('ui-date-field', className)}
      containerStyle={style}
    />
  );
};

type DayRange = [Dayjs, Dayjs];

export interface RangePickerProps extends CommonProps {
  value?: DayRange | null;
  /** Both days at midnight, or null when cleared. */
  onChange?: (value: DayRange | null) => void;
  presets?: ReadonlyArray<{ label: string; value: DayRange | (() => DayRange) }>;
  allowClear?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const RangePicker = (props: RangePickerProps) => {
  const { value, onChange, presets, allowClear = true, onOpenChange, placeholder = 'Select date range', size, disabled, className, style, ...rest } = props;
  const status = useFieldStatus();
  const trigger = useRef<HTMLButtonElement>(null);
  const report = useRef(onOpenChange);
  report.current = onOpenChange;

  // Astryx has no open callback here, but its trigger always states whether the calendar is open.
  useEffect(() => {
    const button = trigger.current;
    if (!button) return;
    let wasOpen = button.getAttribute('aria-expanded') === 'true';
    const observer = new MutationObserver(() => {
      const isOpen = button.getAttribute('aria-expanded') === 'true';
      if (isOpen === wasOpen) return;
      wasOpen = isOpen;
      report.current?.(isOpen);
    });
    observer.observe(button, { attributes: true, attributeFilter: ['aria-expanded'] });
    return () => observer.disconnect();
  }, []);

  return (
    <DateRangeInput
      {...rest}
      ref={trigger}
      label={rest['aria-label'] ?? placeholder}
      isLabelHidden
      value={value ? { start: toIso(value[0]), end: toIso(value[1]) } : null}
      onChange={(range) => onChange?.(range ? [dayjs(range.start), dayjs(range.end)] : null)}
      presets={presets?.map((preset) => ({
        label: preset.label,
        getRange: () => {
          const [start, end] = typeof preset.value === 'function' ? preset.value() : preset.value;
          return { start: toIso(start), end: toIso(end) };
        },
      }))}
      // Two months are taller than a phone screen.
      numberOfMonths={window.matchMedia('(max-width: 767px)').matches ? 1 : 2}
      hasClear={allowClear}
      placeholder={placeholder}
      size={astryxSize(size)}
      isDisabled={disabled}
      status={status === 'error' ? { type: 'error' } : undefined}
      containerClassName={className}
      containerStyle={style}
    />
  );
};

export const DatePicker = Object.assign(DatePickerBase, { RangePicker });
