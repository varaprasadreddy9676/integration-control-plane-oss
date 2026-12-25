import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Card } from './Card';

describe('Card', () => {
  it('has no header without a title or extra', () => {
    const { container } = render(<Card>Body</Card>);
    expect(container.querySelector('.ui-card-head')).toBeNull();
    expect(container.firstElementChild).toHaveClass('ui-card-bordered');
  });

  it('shows title and extra, without a native title tooltip', () => {
    const { container } = render(<Card title="Errors" extra={<button>View all</button>}>Body</Card>);
    expect(container.querySelector('.ui-card-head-title')).toHaveTextContent('Errors');
    expect(screen.getByRole('button', { name: 'View all' }).parentElement).toHaveClass('ui-card-extra');
    expect(container.firstElementChild).not.toHaveAttribute('title');
  });

  it('shows a header for extra alone', () => {
    const { container } = render(<Card extra="More" />);
    expect(container.querySelector('.ui-card-head')).toHaveTextContent('More');
  });

  it('maps size, variant and hover to classes', () => {
    const { container } = render(<Card size="small" variant="borderless" hoverable className="mine" />);
    expect(container.firstElementChild).toHaveClass('ui-card', 'ui-card-small', 'ui-card-hoverable', 'mine');
    expect(container.firstElementChild).not.toHaveClass('ui-card-bordered');
  });

  it('styles the body through styles.body and bodyStyle', () => {
    render(<Card bodyStyle={{ padding: 4, maxHeight: 9 }} styles={{ body: { padding: 0 } }}>Body</Card>);
    expect(screen.getByText('Body')).toHaveStyle({ padding: '0px', maxHeight: '9px' });
  });

  it('passes drag, click and data attributes to the root', () => {
    const onClick = vi.fn();
    const onDragStart = vi.fn();
    render(<Card data-testid="card" draggable onClick={onClick} onDragStart={onDragStart} />);
    fireEvent.click(screen.getByTestId('card'));
    fireEvent.dragStart(screen.getByTestId('card'));
    expect(onClick).toHaveBeenCalledOnce();
    expect(onDragStart).toHaveBeenCalledOnce();
    expect(screen.getByTestId('card')).toHaveAttribute('draggable', 'true');
  });
});
