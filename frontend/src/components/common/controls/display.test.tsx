import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Avatar } from './Avatar';
import { Badge } from './Badge';
import { Divider } from './Divider';
import { Flex } from './Flex';
import { Skeleton } from './Skeleton';
import { Spin } from './Spin';

describe('Divider', () => {
  it('is a separator that keeps class names and styles', () => {
    render(<Divider className="console-margin-none" style={{ margin: '12px 0' }} />);
    const line = screen.getByRole('separator');
    expect(line).toHaveAttribute('aria-orientation', 'horizontal');
    expect(line).toHaveClass('ui-divider', 'console-margin-none');
    expect(line).toHaveStyle({ margin: '12px 0px' });
  });

  it('is named by the text inside it', () => {
    render(<Divider className="console-margin-y-2">Or</Divider>);
    expect(screen.getByRole('separator', { name: 'Or' })).toBeInTheDocument();
  });

  it('can be vertical', () => {
    render(<Divider type="vertical" />);
    expect(screen.getByRole('separator')).toHaveAttribute('aria-orientation', 'vertical');
    expect(screen.getByRole('separator')).toHaveClass('ui-divider-vertical');
  });
});

describe('Flex', () => {
  it('sets the flex properties it is given', () => {
    render(<Flex justify="space-between" align="center" gap={8} wrap className="mine">x</Flex>);
    expect(screen.getByText('x')).toHaveClass('ui-flex', 'mine');
    expect(screen.getByText('x')).toHaveStyle({
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: '8px',
      flexWrap: 'wrap',
    });
  });
});

describe('Skeleton', () => {
  const lines = (root: Element) => root.querySelectorAll('.ui-skeleton-line');

  it('draws a title and the requested rows', () => {
    const { container } = render(<Skeleton active title={{ width: '60%' }} paragraph={{ rows: 4 }} />);
    expect(container.firstElementChild).toHaveClass('ui-skeleton-active');
    expect(container.querySelector('.ui-skeleton-title')).toHaveStyle({ width: '60%' });
    expect(lines(container)).toHaveLength(4);
    expect(container.querySelector('.ui-skeleton-avatar')).toBeNull();
  });

  it('adds an avatar and stays still when not active', () => {
    const { container } = render(<Skeleton active={false} avatar paragraph={{ rows: 2 }} />);
    expect(container.querySelector('.ui-skeleton-avatar')).toBeInTheDocument();
    expect(container.querySelector('.ui-skeleton-active')).toBeNull();
  });

  it('offers input, button and image shapes hidden from screen readers', () => {
    const { container } = render(
      <>
        <Skeleton.Input active size="large" block className="mine" />
        <Skeleton.Button size="large" />
        <Skeleton.Image active className="chart" />
        <Skeleton.Input size="small" style={{ width: 90 }} />
      </>
    );
    const [input, button, image, sized] = [...container.children];
    expect(input).toHaveClass('ui-skeleton-input', 'ui-skeleton-large', 'ui-skeleton-full', 'ui-skeleton-active', 'mine');
    expect(button).toHaveClass('ui-skeleton-button', 'ui-skeleton-large');
    expect(image).toHaveClass('ui-skeleton-image', 'chart');
    expect(sized).toHaveStyle({ width: '90px' });
    [...container.children].forEach((shape) => expect(shape).toHaveAttribute('aria-hidden', 'true'));
  });
});

describe('Spin', () => {
  it.each([undefined, 'small', 'large'] as const)('is a named progress indicator at size %s', (size) => {
    render(<Spin size={size} />);
    const spinner = screen.getByRole('progressbar');
    expect(spinner).toHaveAccessibleName();
    expect(spinner.closest('.ui-spin')).toBeInTheDocument();
  });
});

describe('Badge', () => {
  it('shows a colored dot and its text', () => {
    const { container } = render(<Badge color="rgb(1, 2, 3)" text="Compatible" />);
    expect(screen.getByText('Compatible')).toBeInTheDocument();
    expect(container.querySelector('.ui-badge-status-dot')).toHaveStyle({ background: 'rgb(1, 2, 3)' });
  });
});

describe('Avatar', () => {
  it('sizes itself and passes attributes and styles through', () => {
    render(<Avatar size={28} aria-hidden="true" style={{ fontWeight: 600 }}>S</Avatar>);
    expect(screen.getByText('S')).toHaveStyle({ width: '28px', height: '28px', fontWeight: '600' });
    expect(screen.getByText('S')).toHaveAttribute('aria-hidden', 'true');
  });
});
