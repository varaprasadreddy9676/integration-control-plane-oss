import type { SwitchProps as AntdSwitchProps } from 'antd';
import { Switch as AntdSwitch } from 'antd';
import { useFormItemStatus } from '../form';
import { Switch as AstryxSwitch } from '@astryxdesign/core/Switch';

export type LegacySwitchProps = AntdSwitchProps & { 'aria-label'?: string };

export const LegacySwitch = ({
  checked,
  defaultChecked,
  onChange,
  checkedChildren,
  unCheckedChildren,
  disabled,
  loading,
  size,
  id,
  className,
  style,
  title,
  'aria-label': ariaLabel,
  onClick,
  ...props
}: LegacySwitchProps) => {
  const { status } = useFormItemStatus();
  const needsAntd =
    defaultChecked !== undefined ||
    checkedChildren !== undefined ||
    unCheckedChildren !== undefined ||
    onClick !== undefined ||
    (onChange?.length ?? 0) > 1 ||
    className !== undefined ||
    style !== undefined;

  if (needsAntd) {
    return (
      <AntdSwitch
        checked={checked}
        defaultChecked={defaultChecked}
        onChange={onChange}
        checkedChildren={checkedChildren}
        unCheckedChildren={unCheckedChildren}
        disabled={disabled}
        loading={loading}
        size={size}
        id={id}
        className={className}
        style={style}
        title={title}
        aria-label={ariaLabel}
        onClick={onClick}
        {...props}
      />
    );
  }

  return (
    <AstryxSwitch
      {...props}
      id={id}
      label={ariaLabel || (id ? '' : title || 'Toggle')}
      isLabelHidden
      value={Boolean(checked)}
      onChange={(value, event) => onChange?.(value, event as unknown as Parameters<NonNullable<AntdSwitchProps['onChange']>>[1])}
      isDisabled={disabled}
      isLoading={Boolean(loading)}
      size={size === 'small' ? 'sm' : 'md'}
      status={status === 'error' ? { type: 'error' } : undefined}
      aria-label={ariaLabel}
    />
  );
};
