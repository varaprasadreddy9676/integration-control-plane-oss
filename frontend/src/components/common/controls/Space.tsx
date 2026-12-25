import { Children, Fragment, isValidElement } from 'react';
import type { ComponentPropsWithRef, CSSProperties, Key, ReactElement, ReactNode, Ref } from 'react';
import { Stack } from '@astryxdesign/core/Stack';
import './space.css';

/** A named size, a number of pixels, or a CSS length such as `0.75rem`. */
export type SpaceSize = 'small' | 'middle' | 'large' | number | (string & {});

export interface SpaceProps extends Omit<ComponentPropsWithRef<'div'>, 'size'> {
  direction?: 'horizontal' | 'vertical';
  /** One gap for both axes, or `[column gap, row gap]`. */
  size?: SpaceSize | [SpaceSize, SpaceSize];
  align?: 'start' | 'end' | 'center' | 'baseline';
  wrap?: boolean;
  /** Rendered between items. */
  split?: ReactNode;
}

const NAMED_SIZES: Record<string, string> = { small: '8px', middle: '16px', large: '24px' };

const toLength = (size: SpaceSize): string =>
  typeof size === 'number' ? `${size}px` : NAMED_SIZES[size] ?? size;

const toGap = (size: SpaceSize | [SpaceSize, SpaceSize]): string =>
  Array.isArray(size) ? `${toLength(size[1])} ${toLength(size[0])}` : toLength(size);

/** Fragments count as their children; empty slots stay so that sibling keys do not shift. */
const flatten = (children: ReactNode): ReactNode[] => {
  const nodes: ReactNode[] = [];
  Children.forEach(children, (child) => {
    if (isValidElement(child) && child.type === Fragment) {
      nodes.push(...flatten((child as ReactElement<{ children?: ReactNode }>).props.children));
    } else {
      nodes.push(child);
    }
  });
  return nodes;
};

const itemKey = (node: ReactNode, index: number): Key =>
  (isValidElement(node) && node.key) || `item-${index}`;

/** Each child gets its own box, so a button in a vertical list keeps its natural width. */
const ItemisedSpace = ({
  direction = 'horizontal',
  size = 'small',
  align,
  wrap = false,
  split,
  className,
  style,
  children,
  ...props
}: SpaceProps) => {
  const nodes = flatten(children);
  if (nodes.length === 0) return null;

  const lastIndex = nodes.reduce<number>((last, node, index) => (node == null ? last : index), 0);
  const alignment = align ?? (direction === 'horizontal' ? 'center' : undefined);
  const classes = [
    'ui-space',
    direction === 'vertical' && 'ui-space-vertical',
    alignment && `ui-space-align-${alignment}`,
    wrap && 'ui-space-wrap',
    className,
  ];

  return (
    <div {...props} className={classes.filter(Boolean).join(' ')} style={{ gap: toGap(size), ...style }}>
      {nodes.map((node, index) =>
        node == null ? null : (
          <Fragment key={itemKey(node, index)}>
            <div className="ui-space-item">{node}</div>
            {split && index < lastIndex ? <span className="ui-space-item-split">{split}</span> : null}
          </Fragment>
        )
      )}
    </div>
  );
};

/**
 * Lays children out in a line or column with even gaps.
 *
 * With one explicit `size` the children are direct flex items of an Astryx Stack. Without a size, or with
 * `split`, a size pair or baseline alignment, every child is wrapped in `.ui-space-item`. Screens and their
 * CSS are built around both shapes, so keep the distinction.
 */
export const Space = (props: SpaceProps) => {
  const { direction = 'horizontal', size, align, wrap = false, split, className, style, children, ref, ...rest } = props;

  if (size === undefined || Array.isArray(size) || split !== undefined || align === 'baseline') {
    return <ItemisedSpace {...props} />;
  }

  const stackStyle: CSSProperties = { ...style, display: style?.display || 'inline-flex', gap: toLength(size) };
  return (
    <Stack
      {...rest}
      ref={ref as Ref<HTMLElement>}
      direction={direction}
      align={align ?? (direction === 'horizontal' ? 'center' : undefined)}
      wrap={wrap ? 'wrap' : 'nowrap'}
      gap={0}
      className={className}
      style={stackStyle}
    >
      {children}
    </Stack>
  );
};
