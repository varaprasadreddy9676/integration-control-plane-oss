import type { ReactNode } from 'react';
import { Tooltip as AstryxTooltip } from '@astryxdesign/core/Tooltip';
import { toAstryxPlacement } from './overlay-placement';
import type { Placement } from './overlay-placement';

export interface TooltipProps {
  /** Nothing shows while this is empty. */
  title?: ReactNode;
  placement?: Placement;
  /** With `focus`, keyboard focus anywhere inside the child shows the text too. */
  trigger?: Array<'hover' | 'focus'>;
  /** Seconds. */
  mouseEnterDelay?: number;
  children?: ReactNode;
}

export const Tooltip = ({ title, placement = 'top', trigger, mouseEnterDelay, children }: TooltipProps) => (
  <AstryxTooltip
    content={title}
    {...toAstryxPlacement(placement)}
    delay={mouseEnterDelay === undefined ? undefined : mouseEnterDelay * 1000}
    focusTrigger={trigger?.includes('focus') ? 'always' : 'auto'}
    isEnabled={title !== undefined && title !== null && title !== ''}
    hasHoverIndication={false}
  >
    {children}
  </AstryxTooltip>
);
