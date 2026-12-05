import type { ReactNode } from 'react';
import { Divider as AntdDivider } from 'antd';
import type { DividerProps as AntdDividerProps } from 'antd';
import { Divider as AstryxDivider } from '@astryxdesign/core/Divider';

export type LegacyDividerProps = AntdDividerProps;

export const LegacyDivider = ({
  type,
  orientation,
  plain,
  className,
  style,
  children,
  ...props
}: LegacyDividerProps) => {
  const needsAntd =
    plain !== undefined ||
    className !== undefined ||
    style !== undefined ||
    orientation !== undefined;

  if (needsAntd) {
    return (
      <AntdDivider type={type} orientation={orientation} plain={plain} className={className} style={style} {...props}>
        {children}
      </AntdDivider>
    );
  }

  return (
    <AstryxDivider
      orientation={type === 'vertical' ? 'vertical' : 'horizontal'}
      label={children as ReactNode}
    />
  );
};
