import { Input, Modal } from '@/components/common/controls';
import type { ReactNode } from 'react';

export interface ConfirmActionOptions {
  title: string;
  content?: ReactNode;
  okText?: string;
  isDanger?: boolean;
  /** When set, the confirm button stays disabled until the person types this exact text. */
  requireText?: string;
}

/** The console's own confirm dialog, in place of the browser's window.confirm/prompt. Resolves true on confirm. */
export function confirmAction({ title, content, okText = 'Continue', isDanger = false, requireText }: ConfirmActionOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const okButtonProps = (enabled: boolean) => ({ danger: isDanger, disabled: !enabled });
    const dialog = Modal.confirm({
      title,
      content: requireText ? (
        <>
          {content}
          <p>Type <strong>{requireText}</strong> to continue.</p>
          <Input
            aria-label={`Type ${requireText} to continue`}
            autoFocus
            onChange={(event) => dialog.update({ okButtonProps: okButtonProps(event.target.value === requireText) })}
          />
        </>
      ) : content,
      okText,
      cancelText: 'Cancel',
      okButtonProps: okButtonProps(!requireText),
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}
