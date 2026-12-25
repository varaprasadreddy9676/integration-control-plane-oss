import { useId, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Drawer as AstryxDrawer } from '@astryxdesign/core/Drawer';
import { LegacyButton } from '../LegacyButton';
import { Icon } from '../Icon';
import { FrozenWhenClosed, useOverlayPresence } from './overlay-presence';
import './drawer.css';

export interface DrawerProps {
  open?: boolean;
  /** The close button, Escape and a press on the backdrop. */
  onClose?: () => void;
  title?: ReactNode;
  /** Actions at the end of the header. */
  extra?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
  placement?: 'left' | 'right' | 'bottom';
  /** Left and right drawers. Phones always get the full width. */
  width?: number | string;
  /** Bottom drawers. */
  height?: number | string;
  /** `false` leaves the page behind visible and usable. */
  mask?: boolean;
  closable?: boolean;
  /** Forget the content, and any state in it, once closed. */
  destroyOnClose?: boolean;
  afterOpenChange?: (open: boolean) => void;
  styles?: { wrapper?: CSSProperties; body?: CSSProperties };
  className?: string;
  /** The drawer's name when it has no title. */
  'aria-label'?: string;
}

export const Drawer = ({
  open = false,
  onClose,
  title,
  extra,
  footer,
  children,
  placement = 'right',
  width = 378,
  height = 378,
  mask = true,
  closable = true,
  destroyOnClose = false,
  afterOpenChange,
  styles,
  className,
  'aria-label': ariaLabel,
}: DrawerProps) => {
  const titleId = useId();
  const drawerRef = useRef<HTMLDialogElement>(null);
  const { hasOpened, hasContent } = useOverlayPresence({
    isOpen: open,
    destroyOnClose,
    elementRef: drawerRef,
    onSettled: afterOpenChange,
  });
  if (!hasOpened) return null;

  const isBottom = placement === 'bottom';
  const hasTitle = title !== undefined && title !== null;

  return createPortal(
    <AstryxDrawer
      ref={drawerRef}
      isOpen={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose?.();
      }}
      side={placement === 'left' ? 'start' : 'end'}
      width={isBottom ? '100%' : width}
      experimental={{ isFullWidthOnMobile: true }}
      hasScrim={mask}
      padding={0}
      label={ariaLabel ?? (typeof title === 'string' ? title : 'Details')}
      aria-labelledby={hasTitle && !ariaLabel ? titleId : undefined}
      className={['ui-drawer', `ui-drawer--${placement}`, open && 'ui-drawer--open', className].filter(Boolean).join(' ')}
      style={{ ...(isBottom ? { height } : undefined), ...styles?.wrapper }}
    >
      {(open || hasContent) && (
        <FrozenWhenClosed isOpen={open}>
          <div className="ui-drawer__panel" tabIndex={-1} data-autofocus="">
            {(hasTitle || extra || closable) && (
              <header className="ui-drawer__header">
                <div className="ui-drawer__heading">
                  {closable && (
                    <LegacyButton type="text" icon={<Icon name="CloseOutlined" />} aria-label="Close" onClick={() => onClose?.()} />
                  )}
                  {hasTitle && <div id={titleId} className="ui-drawer__title">{title}</div>}
                </div>
                {extra && <div className="ui-drawer__extra">{extra}</div>}
              </header>
            )}
            <div className="ui-drawer__body" style={styles?.body}>{hasContent && children}</div>
            {footer && <footer className="ui-drawer__footer">{footer}</footer>}
          </div>
        </FrozenWhenClosed>
      )}
    </AstryxDrawer>,
    document.body
  );
};
