import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Pagination } from './Pagination';

describe('Pagination', () => {
  it('reports the chosen page with the page size and marks the current one', () => {
    const onChange = vi.fn();
    render(<Pagination current={2} pageSize={25} total={80} onChange={onChange} />);

    expect(screen.getByRole('button', { name: 'Go to page 2' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('button', { name: 'Go to previous page' }));
    expect(onChange).toHaveBeenLastCalledWith(1, 25);
  });

  it('goes to a numbered page', () => {
    const onChange = vi.fn();
    render(<Pagination current={2} pageSize={25} total={80} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Go to page 3' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(3, 25);
  });

  it('shows the total with the range of the last, partly filled page', () => {
    render(
      <Pagination current={4} pageSize={25} total={80} showTotal={(total, [from, to]) => `${from}-${to} of ${total}`} />
    );
    expect(screen.getByText('76-80 of 80')).toBeInTheDocument();
  });

  it('changes the page size and keeps the page inside the new range', () => {
    const onChange = vi.fn();
    const onShowSizeChange = vi.fn();
    render(
      <Pagination
        current={4}
        pageSize={25}
        total={80}
        showSizeChanger
        pageSizeOptions={['10', '25', '50']}
        onChange={onChange}
        onShowSizeChange={onShowSizeChange}
      />
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Items per page' }));
    fireEvent.click(screen.getByRole('option', { name: '50 / page', hidden: true }));

    expect(onShowSizeChange).toHaveBeenCalledExactlyOnceWith(4, 50);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(2, 50);
  });

  it('offers the page-size menu by default only for long lists', () => {
    const { rerender } = render(<Pagination total={40} />);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    rerender(<Pagination total={60} />);
    expect(screen.getByRole('combobox', { name: 'Items per page' })).toBeInTheDocument();
  });

  it('jumps to a typed page on Enter, without submitting a surrounding form', () => {
    const onChange = vi.fn();
    render(<Pagination total={200} showQuickJumper onChange={onChange} />);
    const box = screen.getByRole('textbox', { name: 'Go to page' });
    fireEvent.change(box, { target: { value: '99' } });
    expect(fireEvent.keyDown(box, { key: 'Enter' })).toBe(false);
    fireEvent.blur(box);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(20, 10);
  });

  it('shows the page as text on a phone', () => {
    const width = window.innerWidth;
    window.innerWidth = 375;
    render(<Pagination current={2} total={80} />);
    window.innerWidth = width;
    expect(screen.getByText('Page 2 of 8')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to next page' })).toBeEnabled();
  });
});
