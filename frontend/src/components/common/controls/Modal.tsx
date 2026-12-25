import { ModalDialog } from './ModalDialog';
import type { ModalProps } from './ModalDialog';
import { confirm, destroyAllConfirms, info } from './modal-confirm';

export type { ModalProps } from './ModalDialog';
export type { ConfirmHandle, ConfirmOptions } from './modal-confirm';

const ModalComponent = (props: ModalProps) => <ModalDialog {...props} />;

export const Modal = Object.assign(ModalComponent, { confirm, info, destroyAll: destroyAllConfirms });
