import { useId, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Dialog } from '@astryxdesign/core/Dialog';
import { LegacyButton } from '../LegacyButton';
import type { LegacyButtonProps } from '../LegacyButton';
import { Icon } from '../Icon';
import { FrozenWhenClosed, useOverlayPresence } from './overlay-presence';
import './modal.css';

export interface ModalProps {
  open?: boolean;
  title?: ReactNode;
  children?: ReactNode;
  onOk?: () => void;
  /** Cancel, the close button, Escape and a press on the backdrop. */
  onCancel?: () => void;
  okText?: ReactNode;
  cancelText?: ReactNode;
  okButtonProps?: LegacyButtonProps;
  cancelButtonProps?: LegacyButtonProps;
  confirmLoading?: boolean;
  width?: number | string;
  /** Replaces Cancel and OK; `null` leaves the footer out. */
  footer?: ReactNode;
  className?: string;
  /** Forget the content, and any state in it, once closed. */
  destroyOnClose?: boolean;
  destroyOnHidden?: boolean;
}

interface ModalDialogProps extends ModalProps {
  /** A confirm dialog has no close button and ignores presses on the backdrop. */
  isConfirm?: boolean;
  hasCancel?: boolean;
  afterClose?: () => void;
}

const PHONE_SAFE_HEIGHT = 'calc(100dvh - 2 * var(--spacing-4))';

export const ModalDialog = ({
  open = false,
  title,
  children,
  onOk,
  onCancel,
  okText = 'OK',
  cancelText = 'Cancel',
  okButtonProps,
  cancelButtonProps,
  confirmLoading = false,
  width = 520,
  footer,
  className,
  destroyOnClose = false,
  destroyOnHidden = false,
  isConfirm = false,
  hasCancel = true,
  afterClose,
}: ModalDialogProps) => {
  const titleId = useId();
  const bodyId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const { hasOpened, hasContent } = useOverlayPresence({
    isOpen: open,
    destroyOnClose: destroyOnClose || destroyOnHidden,
    elementRef: dialogRef,
    onSettled: (isOpen) => {
      if (!isOpen) afterClose?.();
    },
  });
  if (!hasOpened) return null;

  const defaultFooter = (
    <>
      {hasCancel && <LegacyButton onClick={() => onCancel?.()} {...cancelButtonProps}>{cancelText}</LegacyButton>}
      <LegacyButton type="primary" loading={confirmLoading} onClick={() => onOk?.()} {...okButtonProps}>{okText}</LegacyButton>
    </>
  );

  return createPortal(
    <Dialog
      ref={dialogRef}
      isOpen={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onCancel?.();
      }}
      purpose={isConfirm ? 'form' : 'info'}
      role={isConfirm && hasCancel ? 'alertdialog' : undefined}
      aria-describedby={isConfirm ? bodyId : undefined}
      width={width}
      maxHeight={PHONE_SAFE_HEIGHT}
      padding={0}
      aria-labelledby={title ? titleId : undefined}
      aria-label={title ? undefined : 'Dialog'}
      className={['ui-modal', className].filter(Boolean).join(' ')}
    >
      {(open || hasContent) && (
        <FrozenWhenClosed isOpen={open}>
          {(title || !isConfirm) && (
            <header className="ui-modal__header">
              <h2 id={titleId} className="ui-modal__title" tabIndex={-1} data-autofocus="dialog-title">{title}</h2>
              {!isConfirm && (
                <LegacyButton
                  type="text"
                  className="ui-modal__close"
                  icon={<Icon name="CloseOutlined" />}
                  aria-label="Close"
                  onClick={() => onCancel?.()}
                />
              )}
            </header>
          )}
          <div id={bodyId} className="ui-modal__body">{hasContent && children}</div>
          {footer !== null && <footer className="ui-modal__footer">{footer === undefined ? defaultFooter : footer}</footer>}
        </FrozenWhenClosed>
      )}
    </Dialog>,
    document.body
  );
};
