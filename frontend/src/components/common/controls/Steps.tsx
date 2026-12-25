import type { ReactNode } from 'react';
import './steps.css';

export interface StepsProps {
  items: Array<{ title: ReactNode; description?: ReactNode; icon: ReactNode }>;
  /** Steps are always stacked. */
  direction: 'vertical';
  /** -1: a plain list of instructions, with no step started. */
  current: -1;
}

export const Steps = ({ items }: StepsProps) => (
  <ol className="ui-steps">
    {items.map((item, index) => (
      <li key={index} className="ui-steps-item">
        <span className="ui-steps-item-icon" aria-hidden="true">
          {item.icon}
        </span>
        <div className="ui-steps-item-content">
          <div className="ui-steps-item-title">{item.title}</div>
          {item.description && <div className="ui-steps-item-description">{item.description}</div>}
        </div>
      </li>
    ))}
  </ol>
);
