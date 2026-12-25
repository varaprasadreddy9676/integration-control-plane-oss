import type { CSSProperties, Key, MouseEventHandler, ReactNode } from 'react';
import { useState } from 'react';
import { Pagination } from '@astryxdesign/core/Pagination';
import './list.css';

export interface ListItemProps {
  children?: ReactNode;
  /** Buttons at the end of the row. */
  actions?: ReactNode[];
  style?: CSSProperties;
  onClick?: MouseEventHandler<HTMLLIElement>;
}

export interface ListPagination {
  pageSize: number;
  showSizeChanger?: boolean;
  pageSizeOptions?: string[];
  showTotal?: (total: number, range: [number, number]) => ReactNode;
  size?: 'small';
}

export interface ListProps<T> {
  dataSource: T[];
  renderItem: (item: T, index: number) => ReactNode;
  rowKey?: keyof T | ((item: T) => Key);
  size?: 'small';
  pagination?: ListPagination;
}

const ListItem = ({ children, actions, style, onClick }: ListItemProps) => (
  <li className="ui-list-item" style={style} onClick={onClick}>
    {children}
    {actions && actions.length > 0 && <div className="ui-list-item-actions">{actions}</div>}
  </li>
);

const keyOf = <T,>(item: T, index: number, rowKey: ListProps<T>['rowKey']): Key => {
  if (typeof rowKey === 'function') return rowKey(item);
  return rowKey === undefined ? index : String(item[rowKey]);
};

/** Gives each row its key without adding an element between the list and its items. */
const Row = ({ children }: { children: ReactNode }) => <>{children}</>;

const ListBase = <T,>({ dataSource, renderItem, rowKey, size, pagination }: ListProps<T>) => {
  const [requestedPage, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pagination?.pageSize ?? 0);
  const total = dataSource.length;

  // A refetch or a larger page size can leave fewer pages than the one being shown.
  const page = pagination ? Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize))) : 1;
  const start = pagination ? (page - 1) * pageSize : 0;
  const rows = pagination ? dataSource.slice(start, start + pageSize) : dataSource;

  return (
    <div className={`ui-list${size === 'small' ? ' ui-list--small' : ''}`}>
      <ul className="ui-list-items">
        {rows.map((item, index) => (
          <Row key={keyOf(item, start + index, rowKey)}>{renderItem(item, start + index)}</Row>
        ))}
      </ul>
      {pagination && (
        <div className="ui-list-pagination">
          {pagination.showTotal && (
            <span className="ui-list-total">
              {pagination.showTotal(total, [total === 0 ? 0 : start + 1, start + rows.length])}
            </span>
          )}
          <Pagination
            page={page}
            onChange={setPage}
            totalItems={total}
            pageSize={pageSize}
            pageSizeOptions={pagination.showSizeChanger ? pagination.pageSizeOptions?.map(Number) : undefined}
            onPageSizeChange={setPageSize}
            size={pagination.size === 'small' ? 'sm' : 'md'}
          />
        </div>
      )}
    </div>
  );
};

export const List = Object.assign(ListBase, { Item: ListItem });
