import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Col, Grid, Row } from './Grid';

/** A window whose width can change, answering the min/max-width queries the hook asks. */
const stubWidth = (initial: number) => {
  let width = initial;
  const listeners = new Set<() => void>();
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
    const [, bound, value] = /\((min|max)-width: (\d+)px\)/.exec(query)!;
    return {
      matches: bound === 'min' ? width >= Number(value) : width <= Number(value),
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    } as unknown as MediaQueryList;
  });
  return {
    listeners,
    resize: (next: number) => {
      width = next;
      listeners.forEach((listener) => listener());
    },
  };
};

const Probe = () => {
  const screens = Grid.useBreakpoint();
  return <output>{Object.entries(screens).filter(([, on]) => on).map(([name]) => name).join(' ')}</output>;
};

afterEach(() => vi.restoreAllMocks());

describe('Grid.useBreakpoint', () => {
  it.each([
    [375, 'xs'],
    [576, 'sm'],
    [767, 'sm'],
    [768, 'sm md'],
    [992, 'sm md lg'],
    [1200, 'sm md lg xl'],
    [1600, 'sm md lg xl xxl'],
  ])('at %ipx reports %s', (width, expected) => {
    stubWidth(width);
    render(<Probe />);
    expect(screen.getByRole('status')).toHaveTextContent(new RegExp(`^${expected}$`));
  });

  it('follows a resize and stops listening on unmount', () => {
    const viewport = stubWidth(1300);
    const { unmount } = render(<Probe />);
    act(() => viewport.resize(500));
    expect(screen.getByRole('status')).toHaveTextContent(/^xs$/);
    unmount();
    expect(viewport.listeners.size).toBe(0);
  });
});

describe('Row and Col', () => {
  const spans = (element: HTMLElement) =>
    ['xs', 'sm', 'md', 'lg', 'xl', 'xxl'].map((name) => element.style.getPropertyValue(`--ui-col-${name}`));

  it('carries each span up to the next breakpoint that sets one', () => {
    render(<Col xs={24} md={12} lg={6}>x</Col>);
    expect(spans(screen.getByText('x'))).toEqual(['100%', '100%', '50%', '25%', '25%', '25%']);
  });

  it('uses span at every width', () => {
    render(<Col span={18}>x</Col>);
    expect(new Set(spans(screen.getByText('x')))).toEqual(new Set(['75%']));
  });

  it('applies gutters, alignment and class names', () => {
    const { container } = render(<Row gutter={[16, 12]} align="middle" className="extra" />);
    const row = container.firstElementChild as HTMLElement;
    expect(row).toHaveClass('ui-row', 'ui-row-middle', 'extra');
    expect(row.style.getPropertyValue('--ui-row-gutter')).toBe('16px');
    expect(row).toHaveStyle({ rowGap: '12px' });
  });

  it('resets the gutter in a nested row that has none', () => {
    const { container } = render(<Row />);
    expect((container.firstElementChild as HTMLElement).style.getPropertyValue('--ui-row-gutter')).toBe('0px');
  });
});
