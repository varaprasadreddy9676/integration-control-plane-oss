import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { Modal } from './Modal';
import type { ModalProps } from './Modal';

const Opener = (props: Partial<ModalProps>) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open</button>
      <Modal title="Send test email" open={open} onCancel={() => setOpen(false)} {...props} />
    </>
  );
};

const openWith = async (props: Partial<ModalProps> = {}) => {
  const user = userEvent.setup();
  render(<Opener {...props} />);
  await user.click(screen.getByRole('button', { name: 'Open' }));
  return user;
};

afterEach(() => act(() => Modal.destroyAll()));

describe('Modal', () => {
  it('names the dialog, and closes from Escape, Cancel and the close button with focus returned', async () => {
    const user = await openWith();
    const opener = screen.getByText('Open');
    expect(screen.getByRole('dialog', { name: 'Send test email' })).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(opener).toHaveFocus();

    await user.click(opener);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(opener);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('gives focus to an autoFocus field in the content', async () => {
    await openWith({ children: <input aria-label="Address" autoFocus /> });
    expect(screen.getByLabelText('Address')).toHaveFocus();
  });

  it('applies button props, loading and a custom or missing footer', async () => {
    const onOk = vi.fn();
    const { rerender } = render(<Modal open title="Replay" okText="Replay live" okButtonProps={{ disabled: true }} onOk={onOk} />);
    fireEvent.click(screen.getByRole('button', { name: 'Replay live' }));
    expect(onOk).not.toHaveBeenCalled();
    rerender(<Modal open title="Replay" okText="Replay live" onOk={onOk} />);
    fireEvent.click(screen.getByRole('button', { name: 'Replay live' }));
    expect(onOk).toHaveBeenCalledOnce();
    rerender(<Modal open title="Replay" footer={[false, <button key="done">Done</button>]} />);
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    rerender(<Modal open title="Replay" footer={null} />);
    expect(document.querySelector('.ui-modal__footer')).toBeNull();
  });

  it('renders nothing before it opens, keeps state across closing, and forgets it with destroyOnClose', async () => {
    const field = <input aria-label="Reason" />;
    const { rerender } = render(<Modal open={false} title="Rollback">{field}</Modal>);
    expect(document.querySelector('.ui-modal')).toBeNull();
    const reopen = (props: Partial<ModalProps>) => {
      rerender(<Modal open title="Rollback" {...props}>{field}</Modal>);
      fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'typed' } });
      rerender(<Modal open={false} title="Rollback" {...props}>{field}</Modal>);
      rerender(<Modal open title="Rollback" {...props}>{field}</Modal>);
      return screen.getByLabelText('Reason');
    };
    expect(reopen({})).toHaveValue('typed');
    expect(reopen({ destroyOnClose: true })).toHaveValue('');
  });

  it('does not blank its content while closing', () => {
    const { rerender } = render(<Modal open title="Edit version 3">Version 3</Modal>);
    rerender(<Modal open={false} title="Edit version undefined">Version undefined</Modal>);
    expect(screen.getByText('Version 3')).toBeInTheDocument();
    expect(screen.queryByText('Version undefined')).not.toBeInTheDocument();
  });

  it('closes only the top dialog when two are stacked', async () => {
    const closeOuter = vi.fn();
    const closeInner = vi.fn();
    render(
      <Modal open title="Outer" onCancel={closeOuter}>
        <Modal open title="Inner" onCancel={closeInner} />
      </Modal>
    );
    await userEvent.keyboard('{Escape}');
    expect(closeInner).toHaveBeenCalledOnce();
    expect(closeOuter).not.toHaveBeenCalled();
  });
});

describe('Modal.confirm', () => {
  const ask = (options: Parameters<typeof Modal.confirm>[0]) => {
    render(<App />);
    let handle!: ReturnType<typeof Modal.confirm>;
    act(() => {
      handle = Modal.confirm(options);
    });
    return handle;
  };

  it('stays open and busy until the promise from onOk resolves', async () => {
    let finish!: () => void;
    const onOk = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    ask({ title: 'Delete this entry?', okText: 'Delete', onOk });
    const dialog = screen.getByRole('alertdialog', { name: 'Delete this entry?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Delete/ }));
    expect(onOk).toHaveBeenCalledOnce();
    expect(dialog).toBeVisible();
    expect(within(dialog).getByRole('button', { name: /Delete/ })).toHaveAttribute('aria-busy', 'true');
    await act(async () => finish());
    expect(screen.queryByText('Delete this entry?')).not.toBeInTheDocument();
  });

  it('stays open for another try when onOk rejects, and leaves the rejection to the app logger', async () => {
    const onUnhandled = vi.fn();
    const previous = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', onUnhandled);
    try {
      ask({ title: 'Run now?', onOk: () => Promise.reject(new Error('offline')) });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'OK' }));
      });
      await waitFor(() => expect(onUnhandled).toHaveBeenCalled());
      expect(screen.getByRole('alertdialog', { name: 'Run now?' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'OK' })).not.toHaveAttribute('aria-busy', 'true');
    } finally {
      process.removeAllListeners('unhandledRejection');
      previous.forEach((listener) => process.on('unhandledRejection', listener));
    }
  });

  it('focuses the safe choice, cancels on Escape once, and never runs onOk', async () => {
    const onOk = vi.fn();
    const onCancel = vi.fn();
    ask({ title: 'Leave without saving?', onOk, onCancel });
    expect(screen.getByRole('button', { name: 'Keep as is' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onOk).not.toHaveBeenCalled();
    expect(screen.queryByText('Leave without saving?')).not.toBeInTheDocument();
  });

  it('updates while open', () => {
    const handle = ask({ title: 'Delete org', okButtonProps: { disabled: true } });
    expect(screen.getByRole('button', { name: 'OK' })).toBeDisabled();
    act(() => handle.update({ okButtonProps: { disabled: false } }));
    expect(screen.getByRole('button', { name: 'OK' })).toBeEnabled();
  });

  it('works with no App on the page, and info has only OK', async () => {
    act(() => {
      Modal.info({ title: 'Payload', content: 'body', okText: 'Close' });
    });
    expect(await screen.findByRole('dialog', { name: 'Payload' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Keep as is' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByText('Payload')).not.toBeInTheDocument());
  });
});
