import type { ReactNode } from 'react';
import { Checkbox as AntdCheckbox } from 'antd';
import { useFormItemStatus } from '../form';
import type { CheckboxProps as AntdCheckboxProps } from 'antd';
import { CheckboxInput as AstryxCheckboxInput } from '@astryxdesign/core/CheckboxInput';

export type LegacyCheckboxProps = AntdCheckboxProps & { 'aria-label'?: string };

const getPlainLabel = (children: ReactNode) =>
  typeof children === 'string' || typeof children === 'number' ? String(children) : undefined;

const LegacyCheckboxBase = ({
  checked,
  defaultChecked,
  indeterminate,
  disabled,
  onChange,
  children,
  id,
  className,
  style,
  value,
  'aria-label': ariaLabel,
  ...props
}: LegacyCheckboxProps) => {
  const { status } = useFormItemStatus();
  const plainLabel = getPlainLabel(children);
  const label = ariaLabel || (id ? '' : plainLabel);
  const needsAntd =
    (checked === undefined && id === undefined) ||
    defaultChecked !== undefined ||
    indeterminate !== undefined ||
    value !== undefined ||
    label === undefined ||
    (children !== undefined && plainLabel === undefined) ||
    className !== undefined ||
    style !== undefined;

  if (needsAntd) {
    return (
      <AntdCheckbox
        checked={checked}
        defaultChecked={defaultChecked}
        indeterminate={indeterminate}
        disabled={disabled}
        onChange={onChange}
        id={id}
        className={className}
        style={style}
        value={value}
        aria-label={ariaLabel}
        {...props}
      >
        {children}
      </AntdCheckbox>
    );
  }

  return (
    <AstryxCheckboxInput
      {...props}
      id={id}
      label={label}
      value={Boolean(checked)}
      onChange={(_nextChecked, event) => onChange?.(event as unknown as Parameters<NonNullable<AntdCheckboxProps['onChange']>>[0])}
      isDisabled={disabled}
      status={status === 'error' ? { type: 'error' } : undefined}
      aria-label={ariaLabel || plainLabel}
    />
  );
};

export const LegacyCheckbox = Object.assign(LegacyCheckboxBase, { Group: AntdCheckbox.Group });
