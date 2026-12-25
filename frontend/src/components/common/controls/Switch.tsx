import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { type ControlSize, cx, useFieldStatus } from './fieldShared';
import './choice.css';

export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'type' | 'value'> {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  /** Words shown on the track while it is on, and while it is off. */
  checkedChildren?: ReactNode;
  unCheckedChildren?: ReactNode;
  size?: ControlSize;
}

/**
 * Not the Astryx Switch: that one puts `id` on a wrapper, so a form item's <label> named nothing,
 * and it has no words on the track.
 */
export const Switch = ({ checked, onChange, checkedChildren, unCheckedChildren, size, className, ...rest }: SwitchProps) => {
  const status = useFieldStatus();
  const isOn = Boolean(checked);
  const text = isOn ? checkedChildren : unCheckedChildren;
  return (
    <button
      {...rest}
      type="button"
      role="switch"
      aria-checked={isOn}
      className={cx('ui-switch', size === 'small' && 'ui-switch--small', isOn && 'ui-switch--on', status === 'error' && 'ui-switch--error', className)}
      onClick={(event) => {
        rest.onClick?.(event);
        onChange?.(!isOn);
      }}
    >
      <span className="ui-switch__thumb" aria-hidden="true" />
      {text != null && <span className="ui-switch__text">{text}</span>}
    </button>
  );
};
