import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { List } from './List';

const numbers = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `n${index + 1}` }));
const rows = () => screen.getAllByText(/^n\d+$/).map((row) => row.textContent);

const PagedList = ({ count }: { count: number }) => (
  <List
    dataSource={numbers(count)}
    rowKey="id"
    pagination={{
      pageSize: 10,
      showSizeChanger: true,
      pageSizeOptions: ['10', '25'],
      showTotal: (total, range) => `${range[0]}-${range[1]} of ${total} logs`,
      size: 'small',
    }}
    renderItem={(item) => <List.Item>{item.id}</List.Item>}
  />
);

describe('List', () => {
  it('renders every item as a list row with its actions and click handler', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <List
        dataSource={numbers(2)}
        rowKey={(item) => item.id}
        renderItem={(item) => (
          <List.Item onClick={onClick} actions={[<button key="open" type="button">Open {item.id}</button>]}>
            <span>{item.id}</span>
          </List.Item>
        )}
      />
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Open n2' })).toBeInTheDocument();
    await user.click(screen.getByText('n1'));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('pages through the data and shows the range', async () => {
    const user = userEvent.setup();
    render(<PagedList count={12} />);
    expect(rows()).toHaveLength(10);
    expect(screen.getByText('1-10 of 12 logs')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /next/i }));
    expect(rows()).toEqual(['n11', 'n12']);
    expect(screen.getByText('11-12 of 12 logs')).toBeInTheDocument();
  });

  it('falls back to the last page that exists when the data shrinks', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PagedList count={12} />);
    await user.click(screen.getByRole('button', { name: /next/i }));
    rerender(<PagedList count={3} />);
    expect(rows()).toEqual(['n1', 'n2', 'n3']);
  });
});
