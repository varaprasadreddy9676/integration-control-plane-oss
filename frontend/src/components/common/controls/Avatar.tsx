import type { ComponentPropsWithRef } from 'react';
import './avatar.css';

export interface AvatarProps extends ComponentPropsWithRef<'span'> {
  /** Diameter in pixels. */
  size: number;
}

/** A round chip for one or two initials. */
export const Avatar = ({ size, className, style, ...props }: AvatarProps) => (
  <span
    {...props}
    className={['ui-avatar', className].filter(Boolean).join(' ')}
    style={{ width: size, height: size, ...style }}
  />
);
