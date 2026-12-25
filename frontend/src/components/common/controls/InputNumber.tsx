import { ChevronDown, ChevronUp } from 'lucide-react';
import { type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref, useState } from 'react';
import { type ControlSize, type ControlStatus, cx, fieldClass, useFieldStatus } from './fieldShared';
import { decimalsOf, formatNumber, parseNumber, roundTo, toNumber } from './numberText';
import './input-number.css';

type NativeProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'size' | 'min' | 'max' | 'step' | 'type'>;

export interface InputNumberProps extends NativeProps {
  value?: number | string | null;
  /** Receives a number, or null when the field is emptied. */
  onChange?: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Digits kept after the decimal point. */
  precision?: number;
  size?: ControlSize;
  status?: ControlStatus;
  addonAfter?: ReactNode;
  ref?: Ref<HTMLInputElement>;
}

/** Text being typed, and the value it stood for. It is dropped when the value changes from outside. */
interface Draft {
  text: string;
  value: number | null;
}

export const InputNumber = (props: InputNumberProps) => {
  const {
    value,
    onChange,
    min = Number.NEGATIVE_INFINITY,
    max = Number.POSITIVE_INFINITY,
    step = 1,
    precision,
    size,
    status,
    addonAfter,
    className,
    style,
    disabled,
    readOnly,
    onBlur,
    onKeyDown,
    ...rest
  } = props;
  const isControlled = 'value' in props;
  const fieldStatus = useFieldStatus(status);
  const [inner, setInner] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const current = isControlled ? toNumber(value) : inner;
  const isEditing = draft !== null && draft.value === current;
  const text = isEditing ? draft.text : formatNumber(current, precision);

  const emit = (next: number | null) => {
    if (next === current) return;
    if (!isControlled) setInner(next);
    onChange?.(next);
  };
  const settle = (next: number) => roundTo(Math.min(max, Math.max(min, roundTo(next, precision))), precision);

  const handleType = (typed: string) => {
    const parsed = parseNumber(typed);
    if (typed.trim() === '') {
      setDraft({ text: typed, value: null });
      emit(null);
      return;
    }
    const next = parsed === null ? null : roundTo(parsed, precision);
    // Unfinished ("-") or out-of-range text is not a value yet; leaving the field settles it.
    if (next === null || next < min || next > max) {
      setDraft({ text: typed, value: current });
      return;
    }
    setDraft({ text: typed, value: next });
    emit(next);
  };

  /** Clamps what was typed. A saved value nobody edited is left exactly as it is. */
  const finish = () => {
    if (!isEditing) return;
    const parsed = parseNumber(draft.text);
    setDraft(null);
    if (parsed !== null) emit(settle(parsed));
  };

  const stepBy = (amount: number) => {
    if (disabled || readOnly) return;
    const from = (isEditing ? parseNumber(draft.text) : current) ?? 0;
    const digits = Math.max(decimalsOf(from), decimalsOf(step));
    setDraft(null);
    emit(settle(roundTo(from + amount * step, digits)));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      stepBy((event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1));
    } else if (event.key === 'Enter') {
      finish();
    }
  };

  const hasAddon = addonAfter != null;
  const box = (
    <span
      className={cx(fieldClass({ size, status: fieldStatus, disabled }), 'ui-input-number', !hasAddon && className)}
      style={hasAddon ? undefined : style}
    >
      <input
        inputMode="decimal"
        autoComplete="off"
        aria-invalid={fieldStatus === 'error' || undefined}
        {...rest}
        type="text"
        role="spinbutton"
        aria-valuenow={current ?? undefined}
        aria-valuemin={Number.isFinite(min) ? min : undefined}
        aria-valuemax={Number.isFinite(max) ? max : undefined}
        disabled={disabled}
        readOnly={readOnly}
        value={text}
        onChange={(event) => handleType(event.target.value)}
        onBlur={(event) => {
          finish();
          onBlur?.(event);
        }}
        onKeyDown={handleKeyDown}
      />
      {!disabled && !readOnly && (
        // The arrow keys do the same, so these stay out of the tab order and the accessibility tree.
        <span className="ui-input-number__steps" aria-hidden="true" onMouseDown={(event) => event.preventDefault()}>
          <button type="button" tabIndex={-1} onClick={() => stepBy(1)}>
            <ChevronUp size={12} />
          </button>
          <button type="button" tabIndex={-1} onClick={() => stepBy(-1)}>
            <ChevronDown size={12} />
          </button>
        </span>
      )}
    </span>
  );
  if (!hasAddon) return box;
  return (
    <span className={cx('ui-field-group ui-input-number-group', className)} style={style}>
      {box}
      <span className="ui-field-group__addon">{addonAfter}</span>
    </span>
  );
};
