import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LegacyButton } from '../LegacyButton';
import { Popconfirm, Popover } from './Popover';
import { Tooltip } from './Tooltip';

describe('Popover', () => {
  it('opens on click under its title and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<Popover trigger="click" title="Insert a value" content={<button type="button">event.id</button>}><LegacyButton>Pick</LegacyButton></Popover>);
    await user.click(screen.getByRole('button', { name: 'Pick' }));
    expect(screen.getByRole('dialog', { name: 'Insert a value' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'event.id' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Pick' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('follows a controlled open state', async () => {
    const onOpenChange = vi.fn();
    const popover = (open: boolean) => (
      <Popover trigger="click" title="Docs" content="Help" open={open} onOpenChange={onOpenChange}><LegacyButton>Docs</LegacyButton></Popover>
    );
    const { rerender } = render(popover(false));
    await userEvent.click(screen.getByRole('button', { name: 'Docs' }));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    rerender(popover(true));
    expect(screen.getByRole('dialog', { name: 'Docs' })).toBeInTheDocument();
  });

  it('opens a hover card from the keyboard too', async () => {
    render(<Popover trigger="hover" title="Client ID" content="Where to find it"><svg /></Popover>);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Client ID' })).toHaveFocus();
    expect(await screen.findByText('Where to find it')).toBeInTheDocument();
  });
});

describe('Popconfirm', () => {
  it('confirms once, and not when cancelled', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <Popconfirm title="Remove step?" description="Its history stays." okText="Remove" okButtonProps={{ danger: true }} onConfirm={onConfirm}>
        <LegacyButton>Bin</LegacyButton>
      </Popconfirm>
    );
    const trigger = screen.getByRole('button', { name: 'Bin' });
    await user.click(trigger);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onConfirm).not.toHaveBeenCalled();
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('Tooltip', () => {
  it('describes its child on focus, and shows nothing without a title', async () => {
    const { rerender } = render(<Tooltip title="3 errors" trigger={['hover', 'focus']}><span role="img" aria-label="errors" tabIndex={0} /></Tooltip>);
    await userEvent.tab();
    expect(await screen.findByText('3 errors')).toBeInTheDocument();
    rerender(<Tooltip title=""><button type="button">Plain</button></Tooltip>);
    expect(screen.getByRole('button', { name: 'Plain' })).not.toHaveAccessibleDescription();
  });
});
