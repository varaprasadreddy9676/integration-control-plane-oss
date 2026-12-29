import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { Modal } from './Modal';
import { message } from './message';

/** jsdom runs no transitions, and Astryx takes a toast off the page when its exit transition ends. */
const finishExits = () =>
  document.querySelectorAll('[data-toast-id]').forEach((row) =>
    fireEvent(row, Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'grid-template-rows' }))
  );

const shown = () => [...document.querySelectorAll('[data-toast-id]')].map((node) => node.textContent);

afterEach(() => {
  act(() => message.destroy());
  finishExits();
  message.config({ duration: 3, maxCount: 3 });
});

describe('message', () => {
  it('shows a message sent before any host is on the page', async () => {
    act(() => {
      message.success('Saved');
    });
    await waitFor(() => expect(shown()).toContain('Saved'));
  });

  it('updates a keyed message in place', async () => {
    render(<App />);
    act(() => {
      message.open({ key: 'export', type: 'loading', content: 'Export: 10/40', duration: 0 });
    });
    await waitFor(() => expect(shown()).toEqual(['Export: 10/40']));
    act(() => {
      message.open({ key: 'export', type: 'success', content: 'Exported 40', duration: 2 });
    });
    await waitFor(() => expect(shown()).toEqual(['Exported 40']));
  });

  it('keeps a loading message until it is hidden', async () => {
    render(<App />);
    let hide!: () => void;
    act(() => {
      hide = message.loading('Testing...', 0);
    });
    await waitFor(() => expect(shown()).toEqual(['Testing...']));
    act(() => hide());
    finishExits();
    await waitFor(() => expect(shown()).toEqual([]));
  });

  it('drops the oldest past the limit, and clears all with destroy', async () => {
    render(<App />);
    act(() => {
      ['one', 'two', 'three', 'four'].forEach((text) => message.info(text, 0));
    });
    finishExits();
    await waitFor(() => expect(shown().sort()).toEqual(['four', 'three', 'two']));
    act(() => message.destroy());
    finishExits();
    await waitFor(() => expect(shown()).toEqual([]));
  });

  it('keeps errors until they are dismissed, once each, and never drops them for newer messages', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<App />);
      act(() => {
        message.error('Not saved', 1);
        message.error('Not saved');
        message.open({ key: 'export', type: 'error', content: 'Export failed', duration: 2 });
        ['one', 'two', 'three', 'four'].forEach((text) => message.info(text, 0));
      });
      act(() => vi.advanceTimersByTime(60_000));
      finishExits();
      await waitFor(() => expect(shown().sort()).toEqual(['Export failed', 'Not saved', 'four', 'three', 'two']));
      const row = [...document.querySelectorAll('[data-toast-id]')].find((node) => node.textContent === 'Not saved')!;
      fireEvent.click(row.querySelector('button')!);
      finishExits();
      await waitFor(() => expect(shown()).not.toContain('Not saved'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes content with a working button through useMessage', async () => {
    const undo = vi.fn();
    const Canvas = () => {
      const [toast, holder] = message.useMessage();
      return <>{holder}<button type="button" onClick={() => toast.info({ content: <button type="button" onClick={undo}>Undo</button>, duration: 6 })}>Remove</button></>;
    };
    render(<App><Canvas /></App>);
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(undo).toHaveBeenCalledOnce();
  });

  it('moves into an open dialog, where the rest of the page is inert', async () => {
    render(<App><Modal open title="Email" /></App>);
    act(() => {
      message.error('Failed to send');
    });
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Email' }).querySelector('[data-toast-id]')).toHaveTextContent('Failed to send'));
  });

  it('is the same object from useApp', () => {
    expect(App.useApp().message).toBe(message);
    expect(App.useApp()).toBe(App.useApp());
  });
});
