import { Fragment } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Space } from './Space';

const itemTexts = (root: Element) => [...root.querySelectorAll('.ui-space-item')].map((item) => item.textContent);

describe('Space', () => {
  it('wraps each child when no size is given, skipping empty ones and opening fragments', () => {
    const { container } = render(
      <Space>
        <b>one</b>
        {null}
        {false}
        <Fragment key="pair">
          <b>two</b>
          <b>three</b>
        </Fragment>
      </Space>
    );
    const root = container.firstElementChild!;
    expect(root).toHaveClass('ui-space', 'ui-space-align-center');
    expect(root).toHaveStyle({ gap: '8px' });
    expect(itemTexts(root)).toEqual(['one', 'two', 'three']);
  });

  it('renders nothing without children', () => {
    const { container } = render(<Space />);
    expect(container).toBeEmptyDOMElement();
  });

  it('puts the split between items only', () => {
    const { container } = render(
      <Space split={<i>|</i>}>
        <b>one</b>
        <b>two</b>
        {null}
      </Space>
    );
    expect(container.textContent).toBe('one|two');
    expect(container.querySelectorAll('.ui-space-item-split')).toHaveLength(1);
  });

  it('reads a size pair as column gap, then row gap', () => {
    const { container } = render(<Space wrap size={[8, 4]}>x</Space>);
    expect(container.firstElementChild).toHaveStyle({ gap: '4px 8px' });
    expect(container.firstElementChild).toHaveClass('ui-space-wrap');
  });

  it.each([
    ['large', '24px'],
    ['middle', '16px'],
    [6, '6px'],
    ['0.75rem', '0.75rem'],
  ])('uses size %s as a %s gap around direct children', (size, gap) => {
    const { container } = render(<Space size={size}><b>one</b></Space>);
    expect((container.firstElementChild as HTMLElement).style.gap).toBe(gap);
    expect(container.firstElementChild!.firstElementChild!.tagName).toBe('B');
  });

  it('lets the caller style win over the default gap', () => {
    const { container } = render(<Space style={{ gap: '1rem' }}>x</Space>);
    expect((container.firstElementChild as HTMLElement).style.gap).toBe('1rem');
  });

  it.each([undefined, 'small'])('passes role, name, ref and handlers through (size %s)', (size) => {
    const ref = vi.fn();
    render(<Space ref={ref} size={size} direction="vertical" role="radiogroup" aria-label="Choice">x</Space>);
    expect(ref).toHaveBeenCalledWith(screen.getByRole('radiogroup', { name: 'Choice' }));
  });
});
