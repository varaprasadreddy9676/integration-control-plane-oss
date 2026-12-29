import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import type { Key } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Table } from './Table';
import type { SortOrder, TableColumnsType, TableProps } from './Table';

interface Item {
  id: string;
  name: string;
  size: number;
  meta?: { owner: string };
}

const items: Item[] = [
  { id: 'a', name: 'Beta', size: 3, meta: { owner: 'Sam' } },
  { id: 'b', name: 'Alpha', size: 1, meta: { owner: 'Kim' } },
  { id: 'c', name: 'Gamma', size: 2 },
];
const columns: TableColumnsType<Item> = [
  { title: 'Name', dataIndex: 'name', key: 'name', sorter: (a, b) => a.name.localeCompare(b.name) },
  { title: 'Size', dataIndex: 'size', key: 'size', align: 'right' },
];
const many = Array.from({ length: 23 }, (_, index) => ({ id: `r${index}`, name: `Row ${index}`, size: index }));

const show = (props: Partial<TableProps<Item>> = {}) =>
  render(<Table<Item> rowKey="id" columns={columns} dataSource={items} {...props} />);
const names = () =>
  [...document.querySelectorAll('tr.ui-table-row')].map((row) => row.querySelector('td:not(.ui-table-selection-column)')?.textContent);
const header = (name: string) => screen.getByRole('columnheader', { name: new RegExp(name) });
const sortBy = (name: string) => fireEvent.click(within(header(name)).getByRole('button', { name }));

describe('Table structure', () => {
  it('is one real table with one header row and no hidden rows', () => {
    show({ scroll: { x: 'max-content', y: 300 } });
    expect(document.querySelectorAll('table')).toHaveLength(1);
    expect(document.querySelectorAll('tr')).toHaveLength(4);
    expect(document.querySelector('[aria-hidden="true"] td, tr[aria-hidden]')).toBeNull();
    expect(document.querySelector('[class*="ant-"]')).toBeNull();
  });

  it('reads nested fields, aligns cells and titles cut-off text', () => {
    show({ columns: [{ title: 'Owner', dataIndex: ['meta', 'owner'], ellipsis: true, align: 'right' }] });
    const cell = screen.getByRole('cell', { name: 'Sam' });
    expect(cell).toHaveClass('ui-table-cell-ellipsis');
    expect(cell).toHaveAttribute('title', 'Sam');
    expect(cell).toHaveStyle({ textAlign: 'right' });
  });

  it('passes row props, class names and keys to the row', () => {
    const onClick = vi.fn();
    show({ onRow: () => ({ onClick, tabIndex: 0 }), rowClassName: (record) => `kind-${record.id}` });
    const row = screen.getByText('Beta').closest('tr')!;
    expect(row).toHaveClass('ui-table-row', 'kind-a');
    expect(row).toHaveAttribute('data-row-key', 'a');
    expect(row).toHaveAttribute('tabindex', '0');
    fireEvent.click(row);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('shows the empty text across the table and hides the pager', () => {
    show({ dataSource: [], locale: { emptyText: 'Nothing here' } });
    expect(screen.getByText('Nothing here')).toHaveAttribute('colspan', '2');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('can hide the header and mark itself busy', () => {
    show({ showHeader: false, loading: true });
    expect(screen.queryByRole('columnheader')).not.toBeInTheDocument();
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
  });

  it('keeps fixed columns in view at offsets that include the checkbox column', () => {
    show({
      rowSelection: { selectedRowKeys: [] },
      columns: [
        { title: 'Name', dataIndex: 'name', fixed: 'left', width: 120 },
        { title: 'Id', dataIndex: 'id', fixed: 'left', width: 80 },
        { title: 'Size', dataIndex: 'size', fixed: 'right', width: 90 },
      ],
    });
    expect(screen.getByRole('cell', { name: 'Beta' })).toHaveStyle({ left: '40px' });
    expect(screen.getByRole('cell', { name: 'a' })).toHaveStyle({ left: '160px' });
    expect(screen.getByRole('cell', { name: '3' })).toHaveStyle({ right: '0px' });
  });
});

describe('Table responsive columns', () => {
  const original = window.matchMedia;
  afterEach(() => {
    window.matchMedia = original;
  });

  it('adds and removes a column as its breakpoint starts and stops matching', () => {
    const listeners = new Set<() => void>();
    let isWide = false;
    window.matchMedia = ((query: string) => ({
      get matches() {
        return isWide && query.includes('992');
      },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    show({ columns: [columns[0], { title: 'Size', dataIndex: 'size', responsive: ['lg'] }] });
    expect(screen.queryByText('Size')).not.toBeInTheDocument();
    act(() => {
      isWide = true;
      listeners.forEach((listener) => listener());
    });
    expect(screen.getByText('Size')).toBeInTheDocument();
  });
});

describe('Table sorting', () => {
  it('cycles ascending, descending, unsorted and says so in aria-sort', () => {
    const onChange = vi.fn();
    show({ onChange });
    expect(header('Name')).toHaveAttribute('aria-sort', 'none');
    expect(header('Size')).not.toHaveAttribute('aria-sort');

    sortBy('Name');
    expect(header('Name')).toHaveAttribute('aria-sort', 'ascending');
    expect(names()).toEqual(['Alpha', 'Beta', 'Gamma']);
    const [pagination, filters, sorter, extra] = onChange.mock.lastCall!;
    expect(pagination).toMatchObject({ current: 1, pageSize: 10, total: 3 });
    expect(filters).toEqual({});
    expect(sorter).toMatchObject({ columnKey: 'name', field: 'name', order: 'ascend' });
    expect(extra.action).toBe('sort');
    expect(extra.currentDataSource.map((item: Item) => item.id)).toEqual(['b', 'a', 'c']);

    sortBy('Name');
    expect(header('Name')).toHaveAttribute('aria-sort', 'descending');
    expect(names()).toEqual(['Gamma', 'Beta', 'Alpha']);
    sortBy('Name');
    expect(names()).toEqual(['Beta', 'Alpha', 'Gamma']);
    expect(onChange.mock.lastCall![2]).toEqual({});
  });

  it('starts from defaultSortOrder and stays sorted while the column is hidden', () => {
    const sorted = [{ ...columns[0], defaultSortOrder: 'descend' as const }, columns[1]];
    const { rerender } = show({ columns: sorted });
    expect(names()).toEqual(['Gamma', 'Beta', 'Alpha']);
    rerender(<Table<Item> rowKey="id" columns={[columns[1]]} dataSource={items} />);
    expect(names()).toEqual(['2', '3', '1']);
  });

  it('leaves the order to the caller when sortOrder is given', () => {
    const Controlled = () => {
      const [order, setOrder] = useState<SortOrder>(null);
      return (
        <Table<Item>
          rowKey="id"
          dataSource={items}
          columns={[{ title: 'Name', dataIndex: 'name', key: 'name', sorter: true, sortOrder: order }]}
          onChange={(_pagination, _filters, sorter) => setOrder(sorter.order ?? null)}
        />
      );
    };
    render(<Controlled />);
    sortBy('Name');
    expect(header('Name')).toHaveAttribute('aria-sort', 'ascending');
    expect(names()).toEqual(['Beta', 'Alpha', 'Gamma']);
  });
});

describe('Table filters', () => {
  it('filters rows, returns to page 1 and can be reset', () => {
    const onChange = vi.fn();
    show({
      dataSource: many,
      onChange,
      columns: [
        {
          ...columns[0],
          filters: [
            { text: 'Small', value: true },
            { text: 'Big', value: false },
          ],
          onFilter: (value, record) => record.size < 2 === value,
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Filter by Name' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Small', hidden: true }));

    expect(names()).toEqual(['Row 0', 'Row 1']);
    expect(onChange.mock.lastCall![0]).toMatchObject({ current: 1, total: 2 });
    expect(onChange.mock.lastCall![1]).toEqual({ name: [true] });
    expect(screen.getByRole('button', { name: 'Filter by Name, 1 chosen', hidden: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reset', hidden: true }));
    expect(names()).toHaveLength(10);
    expect(onChange.mock.lastCall![1]).toEqual({ name: null });
  });
});

describe('Table selection', () => {
  const Selectable = ({ onPick, ...props }: Partial<TableProps<Item>> & { onPick?: (rows: Item[]) => void }) => {
    const [keys, setKeys] = useState<Key[]>([]);
    return (
      <Table<Item>
        rowKey="id"
        columns={columns}
        dataSource={many}
        rowSelection={{
          selectedRowKeys: keys,
          onChange: (next, rows) => {
            setKeys(next);
            onPick?.(rows);
          },
          getCheckboxProps: (record) => ({ 'aria-label': `Select ${record.name}`, disabled: record.id === 'r1' }),
          getTitleCheckboxProps: () => ({ 'aria-label': 'Select this page' }),
        }}
        {...props}
      />
    );
  };
  const box = (name: string) => screen.getByRole('checkbox', { name });

  it('ticks a row without triggering the row click', () => {
    const onRowClick = vi.fn();
    render(<Selectable onRow={() => ({ onClick: onRowClick })} />);
    fireEvent.click(box('Select Row 0'));
    expect(screen.getByText('Row 0').closest('tr')).toHaveClass('ui-table-row-selected');
    expect(box('Select this page')).toBePartiallyChecked();
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('selects and clears the page, skipping disabled rows', () => {
    const onPick = vi.fn();
    render(<Selectable onPick={onPick} />);
    fireEvent.click(box('Select this page'));
    expect(onPick.mock.lastCall![0]).toHaveLength(9);
    expect(box('Select this page')).toBeChecked();
    fireEvent.click(box('Select this page'));
    expect(onPick.mock.lastCall![0]).toEqual([]);
  });

  it('selects a range with shift-click', () => {
    const onPick = vi.fn();
    render(<Selectable onPick={onPick} />);
    fireEvent.click(box('Select Row 2'));
    fireEvent.click(box('Select Row 5'), { shiftKey: true });
    expect(onPick.mock.lastCall![0].map((item: Item) => item.id)).toEqual(['r2', 'r3', 'r4', 'r5']);
  });

  it('drops keys whose rows are gone unless asked to keep them', () => {
    const onChange = vi.fn();
    const { rerender } = show({ rowSelection: { selectedRowKeys: ['gone'], onChange } });
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Select row' })[0]);
    expect(onChange).toHaveBeenLastCalledWith(['a'], [items[0]]);
    rerender(
      <Table<Item>
        rowKey="id"
        columns={columns}
        dataSource={items}
        rowSelection={{ selectedRowKeys: ['gone'], onChange, preserveSelectedRowKeys: true }}
      />
    );
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Select row' })[0]);
    expect(onChange).toHaveBeenLastCalledWith(['gone', 'a'], [items[0]]);
  });
});

describe('Table expandable rows', () => {
  it('opens and closes a row under the table’s own control', () => {
    const onExpand = vi.fn();
    show({
      expandable: {
        expandedRowRender: (record) => `Details of ${record.name}`,
        rowExpandable: (record) => record.id !== 'c',
        onExpand,
      },
    });
    const [first, ...others] = screen.getAllByRole('button', { name: 'Expand row' });
    expect(others).toHaveLength(1);
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Details of Beta')).toHaveAttribute('colspan', '3');
    expect(onExpand).toHaveBeenLastCalledWith(true, items[0]);
    fireEvent.click(first);
    expect(screen.queryByText('Details of Beta')).not.toBeInTheDocument();
  });

  it('follows expandedRowKeys when the caller controls it', () => {
    show({ expandable: { expandedRowKeys: ['b'], expandedRowRender: (record) => `Details of ${record.name}` } });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse row' }));
    expect(screen.getByText('Details of Alpha')).toBeInTheDocument();
  });
});

describe('Table paging', () => {
  const pickSize = (label: string) => {
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: label, hidden: true }));
  };

  it('pages rows in the browser and honours a size picked from the menu', () => {
    show({ dataSource: many, pagination: { pageSize: 20, showSizeChanger: true, position: ['bottomCenter'] } });
    expect(names()).toHaveLength(20);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(names()).toEqual(['Row 20', 'Row 21', 'Row 22']);
    expect(document.querySelector('.ui-table-pagination-center')).toBeInTheDocument();
    pickSize('10 per page');
    expect(names()).toHaveLength(10);
  });

  it('shows a server page as sent and reports page and size changes to the caller', async () => {
    const onPage = vi.fn();
    const onChange = vi.fn();
    show({ onChange, pagination: { current: 4, pageSize: 25, total: 200, showSizeChanger: true, onChange: onPage } });
    expect(names()).toEqual(['Beta', 'Alpha', 'Gamma']);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(onPage).toHaveBeenLastCalledWith(5, 25);
    expect(onChange.mock.lastCall![3].action).toBe('paginate');
    // Page and size belong to the caller, so nothing moves until the props change.
    await waitFor(() =>
      expect(screen.getByText('Page 4 of 8')).toBeInTheDocument()
    );
    pickSize('50 per page');
    expect(onPage).toHaveBeenLastCalledWith(4, 50);
  });

  it('falls back to the last page when the list shrinks', () => {
    const { rerender } = show({ dataSource: many });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    rerender(<Table<Item> rowKey="id" columns={columns} dataSource={many.slice(0, 12)} />);
    expect(names()).toEqual(['Row 10', 'Row 11']);
  });
});
