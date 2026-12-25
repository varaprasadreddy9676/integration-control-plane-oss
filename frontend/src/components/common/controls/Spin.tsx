import { Spinner } from '@astryxdesign/core/Spinner';
import type { SpinnerSize } from '@astryxdesign/core/Spinner';

export interface SpinProps {
  size?: 'small' | 'default' | 'large';
}

const SPINNER_SIZES: Record<NonNullable<SpinProps['size']>, SpinnerSize> = {
  small: 'sm',
  default: 'md',
  large: 'xl',
};

export const Spin = ({ size = 'default' }: SpinProps) => (
  <Spinner size={SPINNER_SIZES[size]} className="ui-spin" aria-live="polite" aria-busy />
);
