import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Collapse } from './Collapse';

const header = (name: string) => screen.getByRole('button', { name });

describe('Collapse', () => {
  it('mounts content on first open and keeps what was typed after closing', async () => {
    const user = userEvent.setup();
    render(<Collapse items={[{ key: 'a', label: 'Advanced', children: <input aria-label="Path" /> }]} />);
    expect(screen.queryByLabelText('Path')).toBeNull();
    expect(header('Advanced')).toHaveAttribute('aria-expanded', 'false');

    await user.click(header('Advanced'));
    await user.type(screen.getByLabelText('Path'), 'abc');
    expect(header('Advanced')).toHaveAttribute('aria-expanded', 'true');

    await user.click(header('Advanced'));
    expect(screen.getByLabelText('Path')).not.toBeVisible();
    await user.click(header('Advanced'));
    expect(screen.getByLabelText('Path')).toBeVisible();
    expect(screen.getByLabelText('Path')).toHaveValue('abc');
  });

  it('opens from the keyboard and links the header to its content', async () => {
    const user = userEvent.setup();
    render(<Collapse items={[{ key: 'a', label: 'Advanced', children: 'Details' }]} />);
    await user.tab();
    expect(header('Advanced')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(document.getElementById(header('Advanced').getAttribute('aria-controls')!)).toHaveTextContent('Details');
    await user.keyboard(' ');
    expect(screen.getByText('Details')).not.toBeVisible();
  });

  it('keeps the extra slot outside the header button, and it does not toggle the panel', async () => {
    const user = userEvent.setup();
    const onCopy = vi.fn();
    const onChange = vi.fn();
    render(
      <Collapse onChange={onChange}>
        <Collapse.Panel
          key="request"
          collapsible="header"
          header="Request"
          extra={<button type="button" onClick={onCopy}>Copy</button>}
        >
          Body
        </Collapse.Panel>
      </Collapse>
    );
    expect(header('Request')).not.toContainElement(header('Copy'));
    await user.click(header('Copy'));
    expect(onCopy).toHaveBeenCalledOnce();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('follows a controlled activeKey and reports every open key', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const Controlled = () => {
      const [keys, setKeys] = useState<string[]>(['a']);
      return (
        <Collapse
          activeKey={keys}
          onChange={(next) => {
            onChange(next);
            setKeys(next);
          }}
        >
          {false}
          <Collapse.Panel key="a" header="First">One</Collapse.Panel>
          <Collapse.Panel key="b" header="Second">Two</Collapse.Panel>
        </Collapse>
      );
    };
    render(<Controlled />);
    await user.click(header('Second'));
    expect(onChange).toHaveBeenLastCalledWith(['a', 'b']);
    await user.click(header('First'));
    expect(onChange).toHaveBeenLastCalledWith(['b']);
    expect(screen.getByText('One')).not.toBeVisible();
    expect(screen.getByText('Two')).toBeVisible();
  });

  it('does not open by itself when the controlled activeKey stays the same', async () => {
    const user = userEvent.setup();
    render(<Collapse activeKey={[]} items={[{ key: 'a', label: 'Advanced', children: 'Details' }]} />);
    await user.click(header('Advanced'));
    expect(screen.queryByText('Details')).toBeNull();
  });

  it('opens defaultActiveKey and tells a custom icon whether the panel is open', async () => {
    const user = userEvent.setup();
    render(
      <Collapse
        defaultActiveKey="a"
        expandIcon={({ isActive }) => <i data-testid="icon">{isActive ? 'open' : 'closed'}</i>}
        items={[{ key: 'a', label: 'Advanced', children: 'Details' }]}
      />
    );
    expect(screen.getByText('Details')).toBeVisible();
    expect(screen.getByTestId('icon')).toHaveTextContent('open');
    await user.click(header('Advanced'));
    expect(screen.getByTestId('icon')).toHaveTextContent('closed');
  });
});
