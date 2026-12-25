import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import { NodePalette } from '../features/flowBuilder/components/NodePalette';

describe('Flow Builder node palette', () => {
  it('renders the available nodes and adds a selected node', async () => {
    const user = userEvent.setup();
    const onAddNode = vi.fn();

    render(
      <ThemeProvider>
        <NodePalette mode="INBOUND" onAddNode={onAddNode} />
      </ThemeProvider>
    );

    expect(screen.getByRole('heading', { name: 'Steps' })).toBeInTheDocument();
    expect(screen.getByText('Inbound Auth')).toBeInTheDocument();
    expect(screen.getByText('Transform')).toBeInTheDocument();

    await user.click(screen.getByText('Transform'));

    expect(onAddNode).toHaveBeenCalledWith('transform');
  });

  it('adds a node from the keyboard, but not one that is already used up', async () => {
    const user = userEvent.setup();
    const onAddNode = vi.fn();
    render(
      <ThemeProvider>
        <NodePalette mode="INBOUND" onAddNode={onAddNode} existingNodeTypes={['trigger']} />
      </ThemeProvider>
    );
    screen.getByRole('button', { name: /^Transform/ }).focus();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onAddNode.mock.calls).toEqual([['transform'], ['transform']]);

    const used = screen.getAllByRole('button').find((node) => node.getAttribute('aria-disabled') === 'true');
    used?.focus();
    await user.keyboard('{Enter}');
    expect(onAddNode).toHaveBeenCalledTimes(2);
  });
});
