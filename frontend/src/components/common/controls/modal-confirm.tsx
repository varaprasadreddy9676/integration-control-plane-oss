import { useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { LegacyButtonProps } from '../LegacyButton';
import { ModalDialog } from './ModalDialog';
import { ensureOverlayHost, registerOverlayLayer } from './overlay-host';

export interface ConfirmOptions {
  title?: ReactNode;
  content?: ReactNode;
  okText?: ReactNode;
  okType?: 'primary' | 'danger';
  okButtonProps?: LegacyButtonProps;
  cancelText?: ReactNode;
  width?: number | string;
  /** Return a promise to keep the dialog open, with a busy button, until it resolves. A rejection leaves it open. */
  onOk?: () => unknown;
  onCancel?: () => unknown;
}

export interface ConfirmHandle {
  destroy: () => void;
  update: (changes: ConfirmOptions) => void;
}

interface ConfirmEntry {
  id: number;
  kind: 'confirm' | 'info';
  options: ConfirmOptions;
  isOpen: boolean;
}

let entries: readonly ConfirmEntry[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

const setEntries = (next: readonly ConfirmEntry[]) => {
  entries = next;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const change = (id: number, apply: (entry: ConfirmEntry) => ConfirmEntry) =>
  setEntries(entries.map((entry) => (entry.id === id ? apply(entry) : entry)));
const close = (id: number) => change(id, (entry) => ({ ...entry, isOpen: false }));
const remove = (id: number) => setEntries(entries.filter((entry) => entry.id !== id));

export const destroyAllConfirms = () => setEntries([]);

const show = (kind: ConfirmEntry['kind'], options: ConfirmOptions): ConfirmHandle => {
  const id = nextId;
  nextId += 1;
  setEntries([...entries, { id, kind, options, isOpen: true }]);
  ensureOverlayHost();
  return {
    destroy: () => close(id),
    update: (changes) => change(id, (entry) => ({ ...entry, options: { ...entry.options, ...changes } })),
  };
};

export const confirm = (options: ConfirmOptions) => show('confirm', options);
export const info = (options: ConfirmOptions) => show('info', options);

const isPromise = (value: unknown): value is Promise<unknown> =>
  typeof (value as Promise<unknown> | undefined)?.then === 'function';

const ConfirmDialog = ({ entry }: { entry: ConfirmEntry }) => {
  const { id, kind, options, isOpen } = entry;
  const [isWorking, setIsWorking] = useState(false);
  const isInfo = kind === 'info';

  const runOk = () => {
    if (!isOpen || isWorking) return undefined;
    const result = options.onOk?.();
    if (!isPromise(result)) {
      close(id);
      return undefined;
    }
    setIsWorking(true);
    return result.then(
      () => close(id),
      (error: unknown) => {
        setIsWorking(false);
        // The dialog stays open for another try; the app's unhandled-rejection logger still records the failure.
        throw error;
      }
    );
  };

  const cancel = () => {
    if (!isOpen) return;
    options.onCancel?.();
    close(id);
  };

  return (
    <ModalDialog
      isConfirm
      open={isOpen}
      width={options.width ?? 400}
      className="ui-modal--confirm"
      title={options.title}
      onOk={() => void runOk()}
      onCancel={cancel}
      okText={options.okText}
      // Same words and starting point as the shared ConfirmDialog: the safe choice has the focus,
      // unless a field in the content asks for it.
      cancelText={options.cancelText ?? 'Keep as is'}
      cancelButtonProps={{ type: 'text', ...({ 'data-autofocus': '' } as LegacyButtonProps) }}
      confirmLoading={isWorking}
      okButtonProps={{
        danger: options.okType === 'danger',
        ...(isInfo ? ({ 'data-autofocus': '' } as LegacyButtonProps) : {}),
        ...options.okButtonProps,
      }}
      hasCancel={!isInfo}
      afterClose={() => remove(id)}
    >
      {options.content}
    </ModalDialog>
  );
};

const ConfirmLayer = () => {
  const current = useSyncExternalStore(subscribe, () => entries, () => entries);
  return <>{current.map((entry) => <ConfirmDialog key={entry.id} entry={entry} />)}</>;
};

registerOverlayLayer('confirm', ConfirmLayer, () => {
  if (entries.length > 0) destroyAllConfirms();
});
