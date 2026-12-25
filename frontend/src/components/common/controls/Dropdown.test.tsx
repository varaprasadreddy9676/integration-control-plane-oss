import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LegacyButton } from '../LegacyButton';
import { Dropdown } from './Dropdown';
import type { MenuProps } from './Dropdown';

const setup = (menu: MenuProps, props: { disabled?: boolean } = {}) => {
  const onRow = vi.fn();
  render(
    <div onClick={onRow}>
      <Dropdown menu={menu} placement="bottomRight" {...props}>
        <LegacyButton onClick={(event) => event.stopPropagation()}>Actions</LegacyButton>
      </Dropdown>
    </div>
  );
  return { user: userEvent.setup(), onRow, trigger: screen.getByRole('button', { name: 'Actions' }) };
};

describe('Dropdown', () => {
  it('runs the item handler, then the menu handler, with the key, and closes', async () => {
    const calls: string[] = [];
    const { user, trigger, onRow } = setup({
      items: [{ key: 'edit', label: 'Edit', onClick: ({ key }) => calls.push(`item ${key}`) }],
      onClick: ({ key, domEvent }) => calls.push(`menu ${key} ${domEvent.type}`),
    });
    await user.click(trigger);
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    expect(calls).toEqual(['item edit', 'menu edit click']);
    expect(onRow).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('draws groups, dividers, danger and disabled items, and skips empty entries', async () => {
    const onClick = vi.fn();
    const { user, trigger } = setup({
      items: [
        { type: 'group', label: 'Theme', children: [{ key: 'dark', label: 'Dark' }] },
        { type: 'divider' },
        null,
        { key: 'off', label: 'Off', disabled: true, onClick },
        { key: 'remove', label: 'Remove', danger: true },
      ],
    });
    await user.click(trigger);
    expect(within(await screen.findByRole('group', { name: 'Theme' })).getByRole('menuitem', { name: 'Dark' })).toBeInTheDocument();
    expect(screen.getByRole('separator')).toBeInTheDocument();
    const off = screen.getByRole('menuitem', { name: 'Off' });
    expect(off).toHaveAttribute('aria-disabled', 'true');
    await user.click(off);
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole('menuitem', { name: 'Remove' })).toHaveAttribute('data-variant', 'destructive');
  });

  it('opens from the keyboard, moves with the arrows and returns focus on Escape', async () => {
    const { user, trigger } = setup({ items: [{ key: 'a', label: 'First' }, { key: 'b', label: 'Second' }] });
    trigger.focus();
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'First' })).toHaveFocus());
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Second' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
  });

  it('disables its button', async () => {
    const { user, trigger } = setup({ items: [{ key: 'a', label: 'First' }] }, { disabled: true });
    expect(trigger).toBeDisabled();
    await user.click(trigger);
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
  });
});
