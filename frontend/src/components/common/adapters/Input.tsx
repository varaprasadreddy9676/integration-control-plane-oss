import type { ComponentProps } from 'react';
import { Input as AntdInput } from 'antd';
import { useFormItemStatus } from '../form';
import type { InputProps as AntdInputProps } from 'antd';
import type { TextAreaProps as AntdTextAreaProps } from 'antd/es/input';
import { TextInput as AstryxTextInput } from '@astryxdesign/core/TextInput';
import { TextArea as AstryxTextArea } from '@astryxdesign/core/TextArea';

type TextInputType = ComponentProps<typeof AstryxTextInput>['type'];
type LegacyInputProps = AntdInputProps & { 'aria-label'?: string };
type LegacyTextAreaProps = AntdTextAreaProps & { 'aria-label'?: string };

const formStatus = (status: ReturnType<typeof useFormItemStatus>['status'], explicit?: string) => {
  const type = explicit || status;
  return type === 'error' || type === 'warning' || type === 'success' ? { type: type as 'error' | 'warning' | 'success' } : undefined;
};

const LegacyInputBase = ({
  type = 'text',
  value,
  defaultValue,
  onChange,
  allowClear,
  autoFocus,
  autoComplete,
  disabled,
  readOnly,
  maxLength,
  size,
  status,
  id,
  className,
  style,
  prefix,
  suffix,
  addonBefore,
  addonAfter,
  min,
  max,
  autoCapitalize,
  'aria-label': ariaLabel,
  ...props
}: LegacyInputProps) => {
  const form = useFormItemStatus();
  const supportedType = ['text', 'password', 'email', 'search', 'tel', 'url'].includes(type || 'text');
  const needsAntd =
    !supportedType ||
    type === 'password' ||
    value === undefined && defaultValue !== undefined ||
    (onChange === undefined && value === undefined) ||
    maxLength !== undefined ||
    className !== undefined ||
    style !== undefined ||
    prefix !== undefined ||
    suffix !== undefined ||
    addonBefore !== undefined ||
    addonAfter !== undefined ||
    min !== undefined ||
    max !== undefined ||
    typeof allowClear === 'object';
  const validAutoCapitalize = ['off', 'none', 'on', 'sentences', 'words', 'characters'].includes(autoCapitalize || '');

  if (needsAntd || (autoCapitalize !== undefined && !validAutoCapitalize)) {
    return (
      <AntdInput
        type={type}
        value={value}
        defaultValue={defaultValue}
        onChange={onChange}
        allowClear={allowClear}
        autoFocus={autoFocus}
        autoComplete={autoComplete}
        disabled={disabled}
        readOnly={readOnly}
        maxLength={maxLength}
        size={size}
        status={status as 'error' | 'warning' | undefined}
        id={id}
        className={className}
        style={style}
        prefix={prefix}
        suffix={suffix}
        addonBefore={addonBefore}
        addonAfter={addonAfter}
        min={min}
        max={max}
        aria-label={ariaLabel}
        {...props}
      />
    );
  }

  return (
    <AstryxTextInput
      {...props}
      id={id}
      label={id ? '' : ariaLabel || 'Input'}
      isLabelHidden
      type={type as TextInputType}
      value={String(value ?? '')}
      onChange={(_value, event) => onChange?.(event)}
      hasClear={Boolean(allowClear)}
      hasAutoFocus={autoFocus}
      autoComplete={autoComplete}
      isDisabled={disabled}
      isReadOnly={readOnly}
      size={size === 'small' ? 'sm' : size === 'large' ? 'lg' : 'md'}
      status={formStatus(form.status, status)}
      autoCapitalize={autoCapitalize as ComponentProps<typeof AstryxTextInput>['autoCapitalize']}
      controlClassName={className}
      controlStyle={style}
      aria-label={ariaLabel}
    />
  );
};

const LegacyTextArea = ({
  value,
  defaultValue,
  onChange,
  autoSize,
  allowClear,
  maxLength,
  showCount,
  autoFocus,
  disabled,
  readOnly,
  rows,
  size,
  status,
  id,
  className,
  style,
  autoCapitalize,
  'aria-label': ariaLabel,
  ...props
}: LegacyTextAreaProps) => {
  const form = useFormItemStatus();
  const validAutoCapitalize = ['off', 'none', 'on', 'sentences', 'words', 'characters'].includes(autoCapitalize || '');
  const needsAntd =
    autoSize !== undefined ||
    defaultValue !== undefined ||
    className !== undefined ||
    style !== undefined ||
    Boolean(allowClear) ||
    (onChange === undefined && value === undefined) ||
    (showCount === true && maxLength === undefined) ||
    typeof showCount === 'object' ||
    (autoCapitalize !== undefined && !validAutoCapitalize);

  if (needsAntd) {
    return (
      <AntdInput.TextArea
        value={value}
        defaultValue={defaultValue}
        onChange={onChange}
        autoSize={autoSize}
        allowClear={allowClear}
        maxLength={maxLength}
        showCount={showCount}
        autoFocus={autoFocus}
        disabled={disabled}
        readOnly={readOnly}
        rows={rows}
        size={size}
        status={status as 'error' | 'warning' | undefined}
        id={id}
        className={className}
        style={style}
        aria-label={ariaLabel}
        {...props}
      />
    );
  }

  return (
    <AstryxTextArea
      {...props}
      id={id}
      label={id ? '' : ariaLabel || 'Input'}
      isLabelHidden
      value={String(value ?? '')}
      onChange={(_value, event) => onChange?.(event)}
      htmlMaxLength={maxLength}
      maxLength={showCount ? maxLength : undefined}
      hasAutoFocus={autoFocus}
      isDisabled={disabled}
      isReadOnly={readOnly}
      rows={rows}
      size={size === 'small' ? 'sm' : size === 'large' ? 'lg' : 'md'}
      status={formStatus(form.status, status)}
      autoCapitalize={autoCapitalize as ComponentProps<typeof AstryxTextArea>['autoCapitalize']}
      controlClassName={className}
      controlStyle={style}
      aria-label={ariaLabel}
    />
  );
};

const LegacySearch = (props: ComponentProps<typeof AntdInput.Search>) => {
  if (props.onSearch || props.enterButton || props.loading) return <AntdInput.Search {...props} />;
  return <LegacyInputBase {...props} type="search" />;
};

const LegacyPassword = (props: ComponentProps<typeof AntdInput.Password>) => <AntdInput.Password {...props} />;

export const LegacyInput = Object.assign(LegacyInputBase, {
  TextArea: LegacyTextArea,
  Password: LegacyPassword,
  Search: LegacySearch,
});

export type { LegacyInputProps, LegacyTextAreaProps };
