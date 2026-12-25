import type { ComponentPropsWithRef } from 'react';
import { Divider as AstryxDivider } from '@astryxdesign/core/Divider';
import './divider.css';

export interface DividerProps extends ComponentPropsWithRef<'div'> {
  type?: 'horizontal' | 'vertical';
}

export const Divider = ({ type = 'horizontal', className, children, ...props }: DividerProps) => (
  <AstryxDivider
    {...props}
    orientation={type}
    label={children}
    className={['ui-divider', type === 'vertical' && 'ui-divider-vertical', className].filter(Boolean).join(' ')}
  />
);
