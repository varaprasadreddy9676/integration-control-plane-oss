import { type ChangeEvent, createContext, type CSSProperties, type HTMLAttributes, type ReactNode, useContext, useId } from 'react';
import { type ControlSize, cx, useFieldStatus } from './fieldShared';
import './choice.css';

export interface RadioChangeEvent {
  target: { value: any; checked: boolean };
  nativeEvent: Event;
}

interface GroupState {
  name: string;
  value: unknown;
  disabled?: boolean;
  size?: ControlSize;
  isSolid: boolean;
  choose: (value: unknown, event: ChangeEvent<HTMLInputElement>) => void;
}

const GroupContext = createContext<GroupState | null>(null);

export interface RadioProps {
  value: string | number | boolean;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

const RadioInput = ({ value, disabled }: Pick<RadioProps, 'value' | 'disabled'>) => {
  const group = useContext(GroupContext);
  return (
    <input
      type="radio"
      name={group?.name}
      value={String(value)}
      checked={group?.value === value}
      disabled={disabled || group?.disabled}
      // The group hands back the value as given, not the text the browser keeps.
      onChange={(event) => group?.choose(value, event)}
    />
  );
};

const RadioBase = ({ value, disabled, className, style, children }: RadioProps) => (
  <label className={cx('ui-radio', className)} style={style}>
    <RadioInput value={value} disabled={disabled} />
    <span className="ui-radio__label">{children}</span>
  </label>
);

const RadioButton = ({ value, disabled, className, style, children }: RadioProps) => {
  const group = useContext(GroupContext);
  const size = group?.size ?? 'middle';
  return (
    <label className={cx('ui-radio-button', size !== 'middle' && `ui-radio-button--${size}`, group?.isSolid && 'ui-radio-button--solid', className)} style={style}>
      <RadioInput value={value} disabled={disabled} />
      {children}
    </label>
  );
};

export interface RadioGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'defaultValue'> {
  value?: string | number | boolean | null;
  onChange?: (event: RadioChangeEvent) => void;
  buttonStyle?: 'outline' | 'solid';
  /** Kept for callers; Radio.Button children already draw as buttons. */
  optionType?: 'default' | 'button';
  disabled?: boolean;
  size?: ControlSize;
}

const RadioGroup = ({ value, onChange, buttonStyle, optionType: _optionType, disabled, size, className, children, ...rest }: RadioGroupProps) => {
  const name = useId();
  const status = useFieldStatus();
  const state: GroupState = {
    name,
    value,
    disabled,
    size,
    isSolid: buttonStyle === 'solid',
    choose: (next, event) => onChange?.({ target: { value: next, checked: true }, nativeEvent: event.nativeEvent }),
  };
  return (
    <GroupContext.Provider value={state}>
      <div aria-invalid={status === 'error' || undefined} {...rest} role="radiogroup" className={cx('ui-radio-group', className)}>
        {children}
      </div>
    </GroupContext.Provider>
  );
};

export const Radio = Object.assign(RadioBase, { Group: RadioGroup, Button: RadioButton });
