import type { ReactNode } from 'react';
import { Select as AntdSelect } from 'antd';
import { useFormItemStatus } from '../form';
import type { SelectProps as AntdSelectProps } from 'antd';
import { Selector as AstryxSelector } from '@astryxdesign/core/Selector';
import type { SelectorOptionData, SelectorOptionType } from '@astryxdesign/core/Selector';

type LegacySelectProps = AntdSelectProps<any, any> & { 'aria-label'?: string };
type LegacyValue = string | number | boolean;

const normalizeOptions = (source: AntdSelectProps['options']) => {
  if (!Array.isArray(source)) return null;
  const values = new Map<string, LegacyValue>();
  const convert = (option: any): SelectorOptionType | null => {
    if (typeof option === 'string') {
      values.set(option, option);
      return option;
    }
    if (!option || typeof option !== 'object') return null;
    if (option.type === 'divider') return { type: 'divider' };
    if (option.type === 'section' || Array.isArray(option.options)) {
      const options = option.options?.map((item: any) => {
        const converted = convert(item);
        return converted && typeof converted === 'object' && 'value' in converted ? converted as SelectorOptionData : null;
      });
      if (!options || options.some((item: unknown) => item === null)) return null;
      return { type: 'section', title: typeof option.title === 'string' ? option.title : undefined, options: options as SelectorOptionData[] };
    }
    if (!['string', 'number', 'boolean'].includes(typeof option.value)) return null;
    if (option.label !== undefined && typeof option.label !== 'string') return null;
    if (option.disabled !== undefined && typeof option.disabled !== 'boolean') return null;
    const original = option.value as LegacyValue;
    const value = String(original);
    values.set(value, original);
    return { value, label: option.label ?? value, disabled: option.disabled };
  };
  const options = source.map(convert);
  if (options.some((option) => option === null)) return null;
  return { options: options as SelectorOptionType[], values };
};

const mapStatus = (status: string | undefined) =>
  status === 'error' || status === 'warning' || status === 'success' ? { type: status as 'error' | 'warning' | 'success' } : undefined;

const LegacySelectBase = ({
  value,
  defaultValue,
  onChange,
  onSelect,
  onOpenChange,
  open,
  defaultOpen,
  options,
  children,
  mode,
  tokenSeparators,
  maxTagCount,
  maxCount,
  filterOption,
  optionFilterProp,
  optionLabelProp,
  labelInValue,
  optionRender,
  dropdownRender,
  dropdownStyle,
  popupRender,
  popupMatchSelectWidth,
  listHeight,
  listItemHeight,
  suffixIcon,
  allowClear,
  showSearch,
  loading,
  disabled,
  notFoundContent,
  placeholder,
  size,
  variant,
  placement,
  status,
  id,
  className,
  style,
  'aria-label': ariaLabel,
  ...props
}: LegacySelectProps) => {
  const form = useFormItemStatus();
  const normalized = normalizeOptions(options);
  const unsupported =
    !normalized ||
    children !== undefined ||
    defaultValue !== undefined ||
    open !== undefined ||
    defaultOpen !== undefined ||
    onOpenChange !== undefined ||
    onSelect !== undefined ||
    mode !== undefined ||
    tokenSeparators !== undefined ||
    maxTagCount !== undefined ||
    maxCount !== undefined ||
    filterOption !== undefined ||
    optionFilterProp !== undefined ||
    optionLabelProp !== undefined ||
    labelInValue === true ||
    optionRender !== undefined ||
    dropdownRender !== undefined ||
    dropdownStyle !== undefined ||
    popupRender !== undefined ||
    popupMatchSelectWidth !== undefined ||
    listHeight !== undefined ||
    listItemHeight !== undefined ||
    suffixIcon !== undefined ||
    variant !== undefined ||
    placement !== undefined ||
    (onChange?.length ?? 0) > 1 ||
    typeof allowClear === 'object' ||
    (id !== undefined && ariaLabel === undefined) ||
    (placeholder !== undefined && typeof placeholder !== 'string') ||
    (value !== undefined && value !== null && !['string', 'number', 'boolean'].includes(typeof value));

  if (unsupported) {
    return (
      <AntdSelect
        value={value}
        defaultValue={defaultValue}
        onChange={onChange}
        onSelect={onSelect}
        onOpenChange={onOpenChange}
        open={open}
        defaultOpen={defaultOpen}
        options={options}
        mode={mode}
        tokenSeparators={tokenSeparators}
        maxTagCount={maxTagCount}
        maxCount={maxCount}
        filterOption={filterOption}
        optionFilterProp={optionFilterProp}
        optionLabelProp={optionLabelProp}
        labelInValue={labelInValue}
        optionRender={optionRender}
        dropdownRender={dropdownRender}
        dropdownStyle={dropdownStyle}
        popupRender={popupRender}
        popupMatchSelectWidth={popupMatchSelectWidth}
        listHeight={listHeight}
        listItemHeight={listItemHeight}
        suffixIcon={suffixIcon}
        allowClear={allowClear}
        showSearch={showSearch}
        loading={loading}
        disabled={disabled}
        notFoundContent={notFoundContent}
        placeholder={placeholder}
        size={size}
        variant={variant}
        placement={placement}
        status={status as 'error' | 'warning' | undefined}
        id={id}
        className={className}
        style={style}
        aria-label={ariaLabel}
        {...props}
      >
        {children}
      </AntdSelect>
    );
  }

  const asString = (selected: unknown) => selected === null || selected === undefined ? null : String(selected);
  const selectedValue = allowClear
    ? value === undefined ? null : asString(value)
    : value === undefined ? undefined : asString(value);
  const selectorValueProps = allowClear
    ? { hasClear: true as const, value: selectedValue as string | null }
    : { hasClear: false as const, value: selectedValue as string | undefined };

  return (
    <AstryxSelector
      {...props}
      {...selectorValueProps}
      id={id}
      label={ariaLabel || ''}
      aria-label={ariaLabel}
      isLabelHidden
      options={normalized.options}
      onChange={(nextValue: string | null) => onChange?.(nextValue === null ? undefined : normalized.values.get(nextValue) ?? nextValue)}
      hasSearch={Boolean(showSearch)}
      isLoading={Boolean(loading)}
      isDisabled={disabled}
      emptyText={notFoundContent}
      placeholder={placeholder}
      size={size === 'small' ? 'sm' : size === 'large' ? 'lg' : 'md'}
      status={mapStatus(status || form.status)}
      containerClassName={className}
      containerStyle={style}
    />
  );
};

export const LegacySelect = Object.assign(LegacySelectBase, { Option: AntdSelect.Option, OptGroup: AntdSelect.OptGroup });
