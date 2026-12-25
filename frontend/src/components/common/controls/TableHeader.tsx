import type { ElementType } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Popover } from '@astryxdesign/core/Popover';
import { Icon } from '../Icon';
import { cellClassName, columnId, columnName, fixedStyles, nextOrder } from './table-model';
import type { SortState } from './table-model';
import type { ColumnType, FilterValue, SortOrder } from './table-types';

const ARIA_SORT = { ascend: 'ascending', descend: 'descending', none: 'none' } as const;

interface FilterMenuProps {
  name: string;
  options: NonNullable<ColumnType['filters']>;
  chosen: FilterValue[];
  onChange: (values: FilterValue[]) => void;
}

function FilterMenu({ name, options, chosen, onChange }: FilterMenuProps) {
  const toggle = (value: FilterValue, isChecked: boolean) =>
    onChange(isChecked ? [...chosen, value] : chosen.filter((other) => other !== value));
  return (
    <Popover
      label={`Filter by ${name}`}
      placement="below"
      alignment="end"
      content={
        <div className="ui-table-filter-menu">
          {options.map(({ text, value }) => (
            <CheckboxInput
              key={String(value)}
              label={typeof text === 'string' ? text : String(value)}
              value={chosen.includes(value)}
              onChange={(isChecked) => toggle(value, isChecked)}
            />
          ))}
          <Button
            label="Reset"
            variant="ghost"
            size="sm"
            isDisabled={chosen.length === 0}
            onClick={() => onChange([])}
          />
        </div>
      }
    >
      <button
        type="button"
        className={`ui-table-filter-trigger${chosen.length ? ' active' : ''}`}
        aria-label={chosen.length ? `Filter by ${name}, ${chosen.length} chosen` : `Filter by ${name}`}
      >
        <Icon name="FilterOutlined" size="xsm" aria-hidden="true" />
      </button>
    </Popover>
  );
}

function SortMark({ order }: { order?: SortOrder }) {
  return (
    <span className="ui-table-column-sorter" aria-hidden="true">
      <span className={`ui-table-column-sorter-up${order === 'ascend' ? ' active' : ''}`} />
      <span className={`ui-table-column-sorter-down${order === 'descend' ? ' active' : ''}`} />
    </span>
  );
}

interface TableHeaderCellsProps<T> {
  columns: ColumnType<T>[];
  leadingWidth: number;
  sort: SortState<T> | null;
  filters: Record<string, FilterValue[]>;
  cell?: ElementType;
  onSort: (column: ColumnType<T>, id: string, order: SortOrder) => void;
  onFilter: (id: string, values: FilterValue[]) => void;
}

/** One header cell per column, with its sort button and filter menu. */
export function TableHeaderCells<T>({
  columns,
  leadingWidth,
  sort,
  filters,
  cell: Cell = 'th',
  onSort,
  onFilter,
}: TableHeaderCellsProps<T>) {
  const offsets = fixedStyles(columns, leadingWidth);
  return columns.map((column, index) => {
    const id = columnId(column, index);
    const order = sort?.id === id ? sort.order : undefined;
    const title = <span className="ui-table-column-title">{column.title}</span>;
    const isPlain = !column.sorter && !column.filters;
    return (
      <Cell
        key={id}
        scope="col"
        aria-sort={column.sorter ? ARIA_SORT[order ?? 'none'] : undefined}
        style={{ ...offsets[index], textAlign: column.align }}
        {...column.onHeaderCell?.(column)}
        className={`${cellClassName(column)}${column.sorter ? ' ui-table-column-has-sorters' : ''}`}
      >
        {isPlain ? (
          column.title
        ) : (
          <span className="ui-table-column-controls">
            {column.sorter ? (
              <button type="button" className="ui-table-sort-button" onClick={() => onSort(column, id, nextOrder(order))}>
                {title}
                <SortMark order={order} />
              </button>
            ) : (
              title
            )}
            {column.filters && (
              <FilterMenu
                name={columnName(column, index)}
                options={column.filters}
                chosen={filters[id] ?? []}
                onChange={(values) => onFilter(id, values)}
              />
            )}
          </span>
        )}
      </Cell>
    );
  });
}
