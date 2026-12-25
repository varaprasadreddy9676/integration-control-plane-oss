import type { ComponentPropsWithRef, CSSProperties } from 'react';

export interface FlexProps extends ComponentPropsWithRef<'div'> {
  justify?: CSSProperties['justifyContent'];
  align?: CSSProperties['alignItems'];
  /** Pixels, or any CSS length. */
  gap?: CSSProperties['gap'];
  wrap?: boolean;
}

export const Flex = ({ justify, align, gap, wrap = false, className, style, ...props }: FlexProps) => (
  <div
    {...props}
    className={['ui-flex', className].filter(Boolean).join(' ')}
    style={{
      display: 'flex',
      justifyContent: justify,
      alignItems: align,
      gap,
      flexWrap: wrap ? 'wrap' : undefined,
      ...style,
    }}
  />
);
