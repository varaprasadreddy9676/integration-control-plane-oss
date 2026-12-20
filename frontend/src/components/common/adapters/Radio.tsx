import type { ReactElement, ReactNode } from 'react';
import { isValidElement } from 'react';
import { Radio as AntdRadio } from 'antd';
import { useFormItemStatus } from '../form';
import type { RadioGroupProps as AntdRadioGroupProps, RadioProps as AntdRadioProps } from 'antd';
import { RadioList as AstryxRadioList, RadioListItem } from '@astryxdesign/core/RadioList';

type RadioValue = string | number | boolean;
type LegacyGroupProps = AntdRadioGroupProps & { 'aria-label'?: string };
type RadioChild = ReactElement<{ value?: RadioValue; disabled?: boolean; children?: ReactNode }>;

const LegacyRadioGroup = ({
  value,
  defaultValue,
  onChange,
  buttonStyle,
  optionType,
  disabled,
  size,
  name,
  id,
  className,
  style,
  children,
  'aria-label': ariaLabel,
  ...props
}: LegacyGroupProps) => {
  const { status } = useFormItemStatus();
  const childrenArray = Array.isArray(children) ? children : [children];
  const radioChildren = childrenArray.filter((child): child is RadioChild =>
    isValidElement(child) && child.type === LegacyRadio
  );
  const canAdapt =
    (value !== undefined || id !== undefined) &&
    onChange !== undefined &&
    childrenArray.length > 0 &&
    radioChildren.length === childrenArray.length &&
    radioChildren.every((child) => child.props.value !== undefined) &&
    buttonStyle === undefined &&
    optionType === undefined &&
    defaultValue === undefined &&
    className === undefined &&
    style === undefined &&
    (id === undefined || ariaLabel !== undefined);

  if (!canAdapt) {
    return (
      <AntdRadio.Group
        value={value}
        defaultValue={defaultValue}
        onChange={onChange}
        buttonStyle={buttonStyle}
        optionType={optionType}
        disabled={disabled}
        size={size}
        name={name}
        id={id}
        className={className}
        style={style}
        aria-label={ariaLabel}
        {...props}
      >
        {children}
      </AntdRadio.Group>
    );
  }

  const values = new Map<string, RadioValue>();
  radioChildren.forEach((child) => values.set(String(child.props.value), child.props.value!));

  return (
    <AstryxRadioList
      {...props}
      id={id}
      aria-label={ariaLabel}
      label={ariaLabel || 'Choose an option'}
      isLabelHidden
      value={String(value ?? '')}
      onChange={(nextValue) => onChange({ target: { value: values.get(nextValue) } } as unknown as Parameters<NonNullable<AntdRadioGroupProps['onChange']>>[0])}
      isDisabled={disabled}
      size={size === 'small' ? 'sm' : 'md'}
      htmlName={name}
      status={status === 'error' ? { type: 'error' } : undefined}
    >
      {radioChildren.map((child) => (
        <RadioListItem
          key={String(child.props.value)}
          value={String(child.props.value)}
          label={child.props.children}
          isDisabled={Boolean(disabled || child.props.disabled)}
        />
      ))}
    </AstryxRadioList>
  );
};

const LegacyRadioBase = (props: AntdRadioProps) => <AntdRadio {...props} />;

export const LegacyRadio = Object.assign(LegacyRadioBase, {
  Group: LegacyRadioGroup,
  Button: AntdRadio.Button,
});
