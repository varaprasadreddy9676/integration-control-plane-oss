import type { CSSProperties, FC, ReactElement, ReactNode } from 'react';
import { Children, isValidElement, useCallback, useSyncExternalStore } from 'react';
import './descriptions.css';

/** Largest first: the widest matching screen decides the number of columns. */
const SCREENS = [
  ['xxl', '(min-width: 1600px)'],
  ['xl', '(min-width: 1200px)'],
  ['lg', '(min-width: 992px)'],
  ['md', '(min-width: 768px)'],
  ['sm', '(min-width: 576px)'],
] as const;

type ScreenColumns = Record<(typeof SCREENS)[number][0] | 'xs', number>;

export interface DescriptionsItemProps {
  label: ReactNode;
  /** Columns the item covers. The last item of a row always fills what is left. */
  span?: number;
  children?: ReactNode;
}

export interface DescriptionsProps {
  /** A fixed number of columns, or one per screen width. */
  column: number | ScreenColumns;
  size?: 'small';
  /** Adds ":" after each label. */
  colon?: boolean;
  styles?: { label?: CSSProperties };
  style?: CSSProperties;
  children?: ReactNode;
}

interface Cell {
  item: ReactElement<DescriptionsItemProps>;
  span: number;
}

const subscribeToScreens = (onChange: () => void) => {
  const queries = SCREENS.map(([, query]) => window.matchMedia(query));
  queries.forEach((query) => query.addEventListener('change', onChange));
  return () => queries.forEach((query) => query.removeEventListener('change', onChange));
};

const useColumnCount = (column: DescriptionsProps['column']): number => {
  const read = useCallback(() => {
    if (typeof column === 'number') return column;
    const screen = SCREENS.find(([, query]) => window.matchMedia(query).matches);
    return column[screen ? screen[0] : 'xs'];
  }, [column]);
  return useSyncExternalStore(subscribeToScreens, read, () => (typeof column === 'number' ? column : column.xs));
};

const isItem = (child: ReactNode): child is ReactElement<DescriptionsItemProps> => isValidElement(child);

const toRows = (items: Cell['item'][], columns: number): Cell[][] => {
  const rows = items.reduce<Cell[][]>((done, item) => {
    const current = done[done.length - 1] ?? [];
    const free = columns - current.reduce((used, cell) => used + cell.span, 0);
    const wanted = Math.min(item.props.span ?? 1, columns);
    // A row that is already full, or that has not started, gives way to a new one.
    if (done.length === 0 || free <= 0) return [...done, [{ item, span: wanted }]];
    return [...done.slice(0, -1), [...current, { item, span: Math.min(wanted, free) }]];
  }, []);

  return rows.map((row) => {
    const used = row.slice(0, -1).reduce((sum, cell) => sum + cell.span, 0);
    return row.map((cell, index) => (index === row.length - 1 ? { ...cell, span: columns - used } : cell));
  });
};

/** Describes one label and value to its parent `Descriptions`, which draws it. */
const DescriptionsItem: FC<DescriptionsItemProps> = () => null;

const DescriptionsBase = ({ column, colon = true, styles, style, children }: DescriptionsProps) => {
  const columns = useColumnCount(column);
  const rows = toRows(Children.toArray(children).filter(isItem), columns);

  return (
    <div className="ui-descriptions" style={style}>
      <table role="presentation">
        <tbody>
          {rows.map((row) => (
            <tr key={row[0].item.key}>
              {row.map(({ item, span }) => (
                <td key={item.key} colSpan={span}>
                  <div className="ui-descriptions-item">
                    <span
                      className={`ui-descriptions-item-label${colon ? ' ui-descriptions-item-label--colon' : ''}`}
                      style={styles?.label}
                    >
                      {item.props.label}
                    </span>
                    <span className="ui-descriptions-item-content">{item.props.children}</span>
                  </div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export const Descriptions = Object.assign(DescriptionsBase, { Item: DescriptionsItem });
