import { isValidElement, type ReactNode } from 'react';
import { useFormItemStatus } from '../form';
import './field.css';

export type ControlSize = 'small' | 'middle' | 'large';
export type ControlStatus = 'error' | 'warning' | '';

export const cx = (...names: Array<string | false | null | undefined>) => names.filter(Boolean).join(' ');

/** The form item's error wins only when the caller gave no status of its own. */
export const useFieldStatus = (explicit?: ControlStatus) => {
  const { status } = useFormItemStatus();
  return explicit || status;
};

interface FieldClassOptions {
  size?: ControlSize;
  status?: ControlStatus;
  disabled?: boolean;
}

/** Classes for the bordered box shared by every text-like control. */
export const fieldClass = ({ size = 'middle', status, disabled }: FieldClassOptions) =>
  cx('ui-field', size !== 'middle' && `ui-field--${size}`, status && `ui-field--${status}`, disabled && 'ui-field--disabled');

export const astryxSize = (size?: ControlSize) => (size === 'small' ? 'sm' : size === 'large' ? 'lg' : 'md');

/** Plain text of a label, for filtering, titles and accessible names. */
export const nodeText = (node: ReactNode): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
  return '';
};

/** Empties a native input the way typing would, so React's own onChange runs with a real event. */
export const clearNativeInput = (input: HTMLInputElement) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
};
