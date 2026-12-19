import { AlertDialog } from '@astryxdesign/core/AlertDialog';

interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  /** Say what will happen, and what will not be undone. */
  description: string;
  actionLabel: string;
  onConfirm: () => void | Promise<void>;
  isBusy?: boolean;
  destructive?: boolean;
}

/** Ask before something that is hard to undo. Replaces Popconfirm and Modal.confirm on migrated screens. */
export function ConfirmDialog({ isOpen, onClose, title, description, actionLabel, onConfirm, isBusy, destructive }: ConfirmDialogProps) {
  return (
    <AlertDialog
      isOpen={isOpen}
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={title}
      description={description}
      cancelLabel="Keep as is"
      actionLabel={actionLabel}
      actionVariant={destructive ? 'destructive' : 'primary'}
      isActionLoading={isBusy}
      onAction={onConfirm}
    />
  );
}
