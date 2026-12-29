import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../../../app/theme-provider';
import { ModernTable } from '../ModernTable';

type Props = Parameters<typeof ModernTable<{ id: string; name: string }>>[0];
const base: Props = {
  rowKey: 'id',
  dataSource: [{ id: 'a', name: 'Beta' }, { id: 'b', name: 'Alpha' }],
  columns: [
    { title: 'Name', dataIndex: 'name', key: 'name', width: 200, sorter: (a, b) => a.name.localeCompare(b.name) },
    { title: 'Id', dataIndex: 'id', key: 'id', width: '25%' },
  ],
};
const show = (props: Partial<Props> = {}) =>
  render(
    <ThemeProvider>
      <ModernTable {...base} {...props} />
    </ThemeProvider>
  );

describe('ModernTable on the in-house table', () => {
  const width = window.innerWidth;
  afterEach(() => {
    window.innerWidth = width;
  });

  it('resizes a pixel-width column and reports the saved width once', () => {
    const onColumnResize = vi.fn();
    show({ onColumnResize });
    const handles = document.querySelectorAll('.react-resizable-handle');
    expect(handles).toHaveLength(1);
    fireEvent.mouseDown(handles[0], { clientX: 200, clientY: 5 });
    fireEvent.mouseMove(document, { clientX: 260, clientY: 5 });
    fireEvent.mouseUp(document, { clientX: 260, clientY: 5 });
    expect(onColumnResize).toHaveBeenCalledExactlyOnceWith('name', 260);
    expect(document.querySelector('col')).toHaveStyle({ width: '260px' });
    expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveAttribute('aria-sort', 'none');
  });

  it('lets a column heading be clicked while the table is still loading', () => {
    const onChange = vi.fn();
    show({ loading: true, pagination: { pageSize: 3 }, onChange });
    fireEvent.click(screen.getByText('Name'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveAttribute('aria-sort', 'ascending');
  });

  it('shows placeholder rows while loading without sorting or selecting them', () => {
    show({
      loading: true,
      pagination: { pageSize: 4 },
      rowSelection: { selectedRowKeys: [] },
      columns: [{ ...base.columns[0], defaultSortOrder: 'ascend' }],
    });
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
    expect(document.querySelectorAll('tr.ui-table-row')).toHaveLength(4);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('replaces the columns with one summary column and header', () => {
    show({ renderSummary: (record) => <article>{record.name} summary</article>, summaryHeader: 'Deliveries' });
    expect(screen.getAllByRole('columnheader')).toHaveLength(1);
    expect(screen.getByText('Deliveries')).toBeInTheDocument();
    expect(screen.getByText('Beta summary')).toBeInTheDocument();
  });

  it('names each row checkbox after its record and gives rowKey functions the index', () => {
    const rowKey = vi.fn((_record: unknown, index?: number) => `row-${index}`);
    show({ rowKey, rowSelection: { selectedRowKeys: ['row-1'] } });
    expect(screen.getByRole('checkbox', { name: 'Select Beta' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Alpha' })).toBeChecked();
  });

  it('labels cells for phone cards and leaves out column widths', () => {
    window.innerWidth = 375;
    show();
    act(() => undefined);
    expect(document.querySelector('.mobile-card-mode')).toBeInTheDocument();
    expect(screen.getByText('Beta').closest('td')).toHaveAttribute('data-label', 'Name');
    expect(document.querySelectorAll('col')).toHaveLength(0);
  });
});
