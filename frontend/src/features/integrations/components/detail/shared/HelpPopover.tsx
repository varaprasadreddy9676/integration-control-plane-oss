import { ReactNode } from 'react';
import { Popover } from '@astryxdesign/core/Popover';
import { Icon as GatewayIcon } from '../../../../../components/common/Icon';

interface HelpPopoverProps {
  content: ReactNode;
  title?: string;
  placement?:
    | 'top'
    | 'right'
    | 'bottom'
    | 'left'
    | 'topLeft'
    | 'topRight'
    | 'bottomLeft'
    | 'bottomRight'
    | 'leftTop'
    | 'leftBottom'
    | 'rightTop'
    | 'rightBottom';
  trigger?: 'hover' | 'click' | 'focus';
  maxWidth?: number;
}

/**
 * HelpPopover - Reusable help icon with popover for progressive disclosure
 *
 * Usage:
 * <Form.Item
 *   label={
 *     <Space size={4}>
 *       Target URL
 *       <HelpPopover
 *         title="URL Requirements"
 *         content={<UrlRequirementsHelp />}
 *       />
 *     </Space>
 *   }
 * >
 *   <Input />
 * </Form.Item>
 */
// The old popover took 12 placements; Astryx takes the four sides.
const toPlacement = (placement: NonNullable<HelpPopoverProps['placement']>) =>
  placement.startsWith('top') ? 'above' : placement.startsWith('bottom') ? 'below' : placement.startsWith('left') ? 'start' : 'end';

export const HelpPopover = ({
  content,
  title,
  placement = 'right',
  maxWidth = 360,
}: HelpPopoverProps) => {
  return (
    <Popover content={content} label={title ?? 'Help'} width={maxWidth + 48} placement={toPlacement(placement)}>
      <button type="button" className="console-text-info console-cursor-help" aria-label={title ?? 'Help'} style={{ background: 'none', border: 0, padding: 0, cursor: 'help' }}>
        <GatewayIcon size="xsm" name="InfoCircleOutlined" aria-hidden="true" />
      </button>
    </Popover>
  );
};
