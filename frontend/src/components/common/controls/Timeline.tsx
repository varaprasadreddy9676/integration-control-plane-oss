import type { CSSProperties, Key, ReactNode } from 'react';
import './timeline.css';

const TONES = ['blue', 'green', 'red', 'gray', 'orange'];

export interface TimelineItemProps {
  /** Replaces the default ring, usually with an icon. */
  dot?: ReactNode;
  /** blue, green, red, gray or orange follow the theme; anything else is used as a CSS colour. */
  color?: string;
  children?: ReactNode;
}

export interface TimelineProps {
  items?: Array<TimelineItemProps & { key?: Key }>;
  /** `Timeline.Item` elements, used when `items` is not given. */
  children?: ReactNode;
  /** The line is always on the left. */
  mode?: 'left';
  className?: string;
}

const TimelineItem = ({ dot, color = 'blue', children }: TimelineItemProps) => {
  const isTone = TONES.includes(color);
  const customColor: CSSProperties | undefined = isTone ? undefined : { color };
  return (
    <li className="ui-timeline-item">
      <span className="ui-timeline-item-tail" aria-hidden="true" />
      <span
        className={`ui-timeline-item-head${dot ? ' ui-timeline-item-head--custom' : ''}`}
        data-tone={isTone ? color : undefined}
        style={customColor}
        aria-hidden="true"
      >
        {dot}
      </span>
      <div className="ui-timeline-item-content">{children}</div>
    </li>
  );
};

const TimelineBase = ({ items, children, className }: TimelineProps) => (
  <ol className={['ui-timeline', className].filter(Boolean).join(' ')}>
    {items
      ? items.map(({ key, ...item }, index) => <TimelineItem key={key ?? index} {...item} />)
      : children}
  </ol>
);

export const Timeline = Object.assign(TimelineBase, { Item: TimelineItem });
