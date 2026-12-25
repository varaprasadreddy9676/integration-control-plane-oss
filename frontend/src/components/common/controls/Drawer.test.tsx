import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Drawer } from './Drawer';
import { Modal } from './Modal';

describe('Drawer', () => {
  it('is named by its title and shows extra, footer and body styles', () => {
    render(
      <Drawer open title={<span>History</span>} extra={<a href="/full">Full page</a>} footer="Footer" styles={{ body: { padding: 3 } }}>
        Rows
      </Drawer>
    );
    expect(screen.getByRole('dialog', { name: 'History' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Full page' })).toBeInTheDocument();
    expect(screen.getByText('Footer')).toBeInTheDocument();
    expect(screen.getByText('Rows')).toHaveStyle({ padding: '3px' });
  });

  it('closes from the close button and Escape, and leaves the header out when it would be empty', async () => {
    const onClose = vi.fn();
    const { rerender } = render(<Drawer open title="Step" onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
    rerender(<Drawer open title={null} closable={false} aria-label="Review changes" onClose={onClose} />);
    expect(document.querySelector('.ui-drawer__header')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Review changes' })).toBeInTheDocument();
  });

  it('reports the end of opening and closing, and forgets state with destroyOnClose', async () => {
    const afterOpenChange = vi.fn();
    const drawer = (open: boolean) => (
      <Drawer open={open} title="Step" destroyOnClose afterOpenChange={afterOpenChange}><input aria-label="Name" /></Drawer>
    );
    const { rerender } = render(drawer(false));
    expect(afterOpenChange).not.toHaveBeenCalled();
    rerender(drawer(true));
    expect(afterOpenChange).toHaveBeenLastCalledWith(true);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'typed' } });
    rerender(drawer(false));
    expect(afterOpenChange).toHaveBeenLastCalledWith(false);
    rerender(drawer(true));
    expect(screen.getByLabelText('Name')).toHaveValue('');
  });

  it('leaves the page usable without a mask', () => {
    render(<Drawer open mask={false} title="Delivery" styles={{ wrapper: { top: '64px' } }} />);
    const drawer = document.querySelector('.ui-drawer');
    expect(drawer).not.toHaveAttribute('aria-modal');
    expect(drawer).toHaveStyle({ top: '64px' });
  });

  it('keeps a dialog opened from it on top', async () => {
    const closeDrawer = vi.fn();
    const closeModal = vi.fn();
    render(<Drawer open title="Step" onClose={closeDrawer}><Modal open title="Sample" onCancel={closeModal} /></Drawer>);
    await userEvent.keyboard('{Escape}');
    expect(closeModal).toHaveBeenCalledOnce();
    expect(closeDrawer).not.toHaveBeenCalled();
  });
});
