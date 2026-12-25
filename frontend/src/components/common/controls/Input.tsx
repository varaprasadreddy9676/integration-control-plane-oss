import { Eye, EyeOff, X } from 'lucide-react';
import { type CSSProperties, type InputHTMLAttributes, type ReactNode, type Ref, useCallback, useRef, useState } from 'react';
import { type ControlSize, type ControlStatus, clearNativeInput, cx, fieldClass, useFieldStatus } from './fieldShared';
import { TextArea } from './TextArea';
import './input.css';

type NativeInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'prefix' | 'value'>;

export interface InputProps extends NativeInputProps {
  value?: string | number | readonly string[] | null;
  size?: ControlSize;
  status?: ControlStatus;
  prefix?: ReactNode;
  suffix?: ReactNode;
  addonBefore?: ReactNode;
  addonAfter?: ReactNode;
  allowClear?: boolean;
  className?: string;
  style?: CSSProperties;
  ref?: Ref<HTMLInputElement>;
}

const assignRef = (ref: Ref<HTMLInputElement> | undefined, node: HTMLInputElement | null) => {
  if (typeof ref === 'function') ref(node);
  else if (ref) ref.current = node;
};

const InputBase = (props: InputProps) => {
  const { value, size, status, prefix, suffix, addonBefore, addonAfter, allowClear, className, style, ref, onChange, ...rest } = props;
  const isControlled = 'value' in props;
  const fieldStatus = useFieldStatus(status);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const setRef = useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node;
      assignRef(ref, node);
    },
    [ref]
  );
  // Only an uncontrolled input needs this, to know when there is something to clear.
  const [typed, setTyped] = useState(String(rest.defaultValue ?? ''));
  const text = isControlled ? String(value ?? '') : typed;
  const canClear = allowClear && text !== '' && !rest.disabled && !rest.readOnly;
  const hasAddon = addonBefore != null || addonAfter != null;

  const box = (
    <span
      className={cx(fieldClass({ size, status: fieldStatus, disabled: rest.disabled }), 'ui-input', !hasAddon && className)}
      style={hasAddon ? undefined : style}
    >
      {prefix != null && <span className="ui-field__affix">{prefix}</span>}
      <input
        aria-invalid={fieldStatus === 'error' || undefined}
        {...rest}
        ref={setRef}
        {...(isControlled ? { value: text } : {})}
        onChange={(event) => {
          if (!isControlled) setTyped(event.target.value);
          onChange?.(event);
        }}
      />
      {canClear && (
        <button
          type="button"
          className="ui-field__button"
          aria-label={`Clear ${rest['aria-label'] ?? rest.placeholder ?? 'text'}`}
          onClick={() => inputRef.current && clearNativeInput(inputRef.current)}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
      {suffix != null && <span className="ui-field__affix">{suffix}</span>}
    </span>
  );
  if (!hasAddon) return box;
  return (
    <span className={cx('ui-field-group ui-input-group', className)} style={style}>
      {addonBefore != null && <span className="ui-field-group__addon">{addonBefore}</span>}
      {box}
      {addonAfter != null && <span className="ui-field-group__addon">{addonAfter}</span>}
    </span>
  );
};

export interface PasswordProps extends Omit<InputProps, 'type' | 'suffix'> {
  iconRender?: (visible: boolean) => ReactNode;
  visibilityToggle?: { visible: boolean; onVisibleChange: (visible: boolean) => void };
}

const defaultIcon = (visible: boolean) => (visible ? <Eye size={16} aria-hidden="true" /> : <EyeOff size={16} aria-hidden="true" />);

const Password = ({ iconRender = defaultIcon, visibilityToggle, ...props }: PasswordProps) => {
  const [shown, setShown] = useState(false);
  const visible = visibilityToggle ? visibilityToggle.visible : shown;
  const toggle = () => (visibilityToggle ? visibilityToggle.onVisibleChange(!visible) : setShown(!visible));
  return (
    <InputBase
      {...props}
      type={visible ? 'text' : 'password'}
      suffix={
        <button
          type="button"
          className="ui-field__button ui-input-password__toggle"
          aria-label={visible ? 'Hide characters' : 'Show characters'}
          disabled={props.disabled}
          onClick={toggle}
        >
          {iconRender(visible)}
        </button>
      }
    />
  );
};

export const Input = Object.assign(InputBase, { TextArea, Password });
