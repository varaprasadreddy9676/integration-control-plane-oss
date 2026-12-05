import type { MouseEventHandler, ReactNode } from 'react';
import { Tooltip as AntdTooltip } from 'antd';
import type { TooltipProps as AntdTooltipProps } from 'antd';
import { Tooltip as AstryxTooltip } from '@astryxdesign/core/Tooltip';

export type LegacyTooltipProps = AntdTooltipProps & { onClick?: MouseEventHandler<HTMLElement> };

const placementMap: Record<string, 'above' | 'below' | 'start' | 'end'> = {
  top: 'above',
  topLeft: 'above',
  topRight: 'above',
  bottom: 'below',
  bottomLeft: 'below',
  bottomRight: 'below',
  left: 'start',
  leftTop: 'start',
  leftBottom: 'start',
  right: 'end',
  rightTop: 'end',
  rightBottom: 'end',
};

export const LegacyTooltip = ({
  title,
  placement = 'top',
  trigger,
  mouseEnterDelay,
  onClick,
  children,
  ...props
}: LegacyTooltipProps) => {
  if (trigger !== undefined || onClick !== undefined) {
    return <AntdTooltip title={title} placement={placement} trigger={trigger} mouseEnterDelay={mouseEnterDelay} {...props} {...({ onClick } as Record<string, unknown>)}>{children}</AntdTooltip>;
  }

  return (
    <AstryxTooltip
      content={title as ReactNode}
      placement={placementMap[placement] ?? 'above'}
      delay={mouseEnterDelay === undefined ? undefined : mouseEnterDelay * 1000}
      isEnabled={title !== undefined && title !== null && title !== ''}
      hasHoverIndication={false}
    >
      {children}
    </AstryxTooltip>
  );
};
