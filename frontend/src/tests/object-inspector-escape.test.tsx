import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import { ObjectInspector } from '../components/common/ObjectInspector';

const show = () => {
  const onClose = vi.fn();
  const view = render(
    <ThemeProvider>
      <MemoryRouter>
        <button type="button">Row</button>
        <input aria-label="Search" />
        <input aria-label="Status" readOnly />
        <ObjectInspector ariaLabel="Delivery inspector" title="Delivery" width={50} onWidthChange={vi.fn()} onClose={onClose}>
          <input aria-label="Note" />
        </ObjectInspector>
      </MemoryRouter>
    </ThemeProvider>
  );
  return { onClose, ...view };
};
const pressEscape = (target: Element) => fireEvent.keyDown(target, { key: 'Escape' });

afterEach(() => document.querySelectorAll('dialog').forEach((node) => node.remove()));

describe('ObjectInspector Escape', () => {
  it('closes once, wherever the focus is', () => {
    const { onClose } = show();
    pressEscape(document.body);
    pressEscape(screen.getByRole('button', { name: 'Row' }));
    pressEscape(screen.getByRole('textbox', { name: 'Status' }));
    pressEscape(screen.getByRole('complementary', { name: 'Delivery inspector' }));
    pressEscape(screen.getByRole('textbox', { name: 'Note' }));
    expect(onClose).toHaveBeenCalledTimes(5);
  });

  it('leaves the key to a text field outside the panel', () => {
    const { onClose } = show();
    pressEscape(screen.getByRole('textbox', { name: 'Search' }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('leaves the key to an open dialog, even one that closes on it', () => {
    const { onClose } = show();
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    dialog.addEventListener('keydown', () => dialog.removeAttribute('open'));
    document.body.append(dialog);
    pressEscape(dialog);
    expect(onClose).not.toHaveBeenCalled();
    pressEscape(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores a key something else has handled, and stops listening once closed', () => {
    const { onClose, unmount } = show();
    const row = screen.getByRole('button', { name: 'Row' });
    row.addEventListener('keydown', (event) => event.preventDefault(), { once: true });
    pressEscape(row);
    unmount();
    pressEscape(document.body);
    expect(onClose).not.toHaveBeenCalled();
  });
});
