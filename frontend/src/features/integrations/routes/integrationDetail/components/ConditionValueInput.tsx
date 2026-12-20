import { DateInput } from '@astryxdesign/core/DateInput';
import { DateTimeInput } from '@astryxdesign/core/DateTimeInput';
import { Selector } from '@astryxdesign/core/Selector';
import { TextInput } from '@astryxdesign/core/TextInput';
import dayjs from 'dayjs';
import type { ConditionPredicateValueType } from '../../../../../mocks/types';

interface ConditionValueInputProps {
  value?: string | number | boolean | null;
  onChange?: (value: string | number | boolean | null) => void;
  valueType: ConditionPredicateValueType;
  fieldType?: string;
}

const usesDateTime = (fieldType?: string) => {
  const normalized = String(fieldType || '').toLowerCase();
  return normalized === 'datetime' || normalized === 'timestamp';
};

/**
 * The value side of a condition. It is a controlled field that a form passes
 * `value` and `onChange` to, so it keeps the stored shapes: a number, a boolean,
 * a YYYY-MM-DD date, or an ISO timestamp for date-time fields.
 */
export const ConditionValueInput = ({ value, onChange, valueType, fieldType }: ConditionValueInputProps) => {
  if (valueType === 'NUMBER') {
    // A text field so any decimal can be typed; it parses to a number on each
    // change, and to null when the field is empty or not a number.
    return (
      <TextInput
        label="Value"
        isLabelHidden
        placeholder="Value"
        value={value == null ? '' : String(value)}
        onChange={(raw) => {
          if (raw === '') {
            onChange?.(null);
            return;
          }
          const parsed = parseFloat(raw);
          onChange?.(Number.isNaN(parsed) ? null : parsed);
        }}
      />
    );
  }

  if (valueType === 'BOOLEAN') {
    return (
      <Selector
        label="Value"
        isLabelHidden
        placeholder="Value"
        hasClear
        options={[
          { label: 'true', value: 'true' },
          { label: 'false', value: 'false' },
        ]}
        value={typeof value === 'boolean' ? String(value) : null}
        onChange={(next) => onChange?.(next === 'true' ? true : next === 'false' ? false : null)}
      />
    );
  }

  if (valueType === 'DATE') {
    const parsedValue = typeof value === 'string' && value ? dayjs(value) : null;
    const isValid = Boolean(parsedValue?.isValid());

    if (usesDateTime(fieldType)) {
      return (
        <DateTimeInput
          label="Value"
          isLabelHidden
          hasClear
          value={isValid ? (parsedValue?.format('YYYY-MM-DDTHH:mm:ss') as never) : undefined}
          onChange={(next) => onChange?.(next ? new Date(next).toISOString() : null)}
        />
      );
    }

    return (
      <DateInput
        label="Value"
        isLabelHidden
        hasClear
        value={isValid ? (parsedValue?.format('YYYY-MM-DD') as never) : undefined}
        onChange={(next) => onChange?.(next ?? null)}
      />
    );
  }

  return (
    <TextInput
      label="Value"
      isLabelHidden
      placeholder="Value"
      value={value == null ? '' : String(value)}
      onChange={(next) => onChange?.(next)}
    />
  );
};
