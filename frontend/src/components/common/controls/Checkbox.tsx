import { CheckboxInput, type CheckboxInputProps } from '@astryxdesign/core/CheckboxInput';
import type { ReactNode } from 'react';
import { nodeText, useFieldStatus } from './fieldShared';

type AstryxProps = Omit<CheckboxInputProps, 'label' | 'value' | 'onChange' | 'size' | 'isDisabled' | 'isLabelHidden' | 'status' | 'children'>;

export interface CheckboxProps extends AstryxProps {
  checked?: boolean;
  onChange?: (event: Parameters<NonNullable<CheckboxInputProps['onChange']>>[1]) => void;
  disabled?: boolean;
  /** The label. Its text is what shows; styling inside it is not kept. */
  children?: ReactNode;
  'aria-label'?: string;
}

export const Checkbox = ({ checked, onChange, disabled, children, 'aria-label': ariaLabel, ...rest }: CheckboxProps) => {
  const status = useFieldStatus();
  const text = nodeText(children);
  return (
    <CheckboxInput
      {...rest}
      label={text || ariaLabel || ''}
      isLabelHidden={!text}
      aria-label={ariaLabel}
      value={Boolean(checked)}
      onChange={(_next, event) => onChange?.(event)}
      isDisabled={disabled}
      status={status === 'error' ? { type: 'error' } : undefined}
    />
  );
};
