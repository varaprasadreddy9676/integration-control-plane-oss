import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { HoverCard } from '@astryxdesign/core/HoverCard';
import { Popover as AstryxPopover } from '@astryxdesign/core/Popover';
import { LegacyButton } from '../LegacyButton';
import type { LegacyButtonProps } from '../LegacyButton';
import { toAstryxPlacement } from './overlay-placement';
import type { Placement } from './overlay-placement';
import './popover.css';

export interface PopoverProps {
  /** Shown as the heading, and names the panel. */
  title: string;
  content: ReactNode;
  /** `click` needs a button as the child; `hover` makes any child a keyboard stop. */
  trigger: 'click' | 'hover';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  placement?: Placement;
  overlayStyle?: CSSProperties;
  children: ReactNode;
}

export const Popover = ({ title, content, trigger, open, onOpenChange, placement = 'top', overlayStyle, children }: PopoverProps) => {
  const [isOpenHere, setIsOpenHere] = useState(false);
  const isOpen = open ?? isOpenHere;
  const [hasOpened, setHasOpened] = useState(isOpen);
  if (isOpen && !hasOpened) setHasOpened(true);
  const handleOpenChange = (next: boolean) => {
    setIsOpenHere(next);
    if (next !== isOpen) onOpenChange?.(next);
  };
  const shared = {
    ...toAstryxPlacement(placement),
    label: title,
    className: 'ui-popover',
    style: overlayStyle,
    content: (
      <>
        <div className="ui-popover__title">{title}</div>
        <div className="ui-popover__content">{content}</div>
      </>
    ),
  };

  if (trigger === 'hover') {
    return (
      <HoverCard {...shared} touchTrigger="tap" isOpen={open} onOpenChange={onOpenChange}>
        <span className="ui-popover__hover-trigger" role="button" tabIndex={0} aria-label={title}>{children}</span>
      </HoverCard>
    );
  }
  return (
    <AstryxPopover {...shared} content={hasOpened && shared.content} isOpen={isOpen} onOpenChange={handleOpenChange}>
      {children}
    </AstryxPopover>
  );
};

export interface PopconfirmProps {
  title: string;
  description?: ReactNode;
  okText?: ReactNode;
  okButtonProps?: LegacyButtonProps;
  onConfirm?: () => void;
  /** The button that asks. */
  children: ReactNode;
}

export const Popconfirm = ({ title, description, okText = 'OK', okButtonProps, onConfirm, children }: PopconfirmProps) => {
  const [isOpen, setIsOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const change = (next: boolean) => {
    setIsOpen(next);
    if (next) setHasOpened(true);
  };
  return (
    <AstryxPopover
      {...toAstryxPlacement('top')}
      label={title}
      className="ui-popover ui-popconfirm"
      isOpen={isOpen}
      onOpenChange={change}
      content={hasOpened && (
        <>
          <div className="ui-popover__title">{title}</div>
          {description && <div className="ui-popover__content">{description}</div>}
          <div className="ui-popconfirm__actions">
            <LegacyButton size="small" onClick={() => setIsOpen(false)}>Cancel</LegacyButton>
            <LegacyButton
              size="small"
              type="primary"
              onClick={() => {
                setIsOpen(false);
                onConfirm?.();
              }}
              {...okButtonProps}
            >
              {okText}
            </LegacyButton>
          </div>
        </>
      )}
    >
      {children}
    </AstryxPopover>
  );
};
