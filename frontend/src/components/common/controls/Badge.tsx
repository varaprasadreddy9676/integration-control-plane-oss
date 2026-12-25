import type { ReactNode } from 'react';
import './badge.css';

export interface BadgeProps {
  /** Any CSS color, for the dot. The text carries the meaning. */
  color: string;
  text: ReactNode;
}

/** A colored dot followed by its label. */
export const Badge = ({ color, text }: BadgeProps) => (
  <span className="ui-badge">
    <span className="ui-badge-status-dot" style={{ background: color }} />
    <span className="ui-badge-status-text">{text}</span>
  </span>
);
