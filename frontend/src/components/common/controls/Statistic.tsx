import type { CSSProperties, ReactNode } from 'react';
import './statistic.css';

export interface StatisticProps {
  title: ReactNode;
  /** Numbers are grouped by thousands; text is shown as it is. */
  value: string | number;
  prefix?: ReactNode;
  valueStyle?: CSSProperties;
  className?: string;
}

const formatValue = (value: string | number) =>
  typeof value === 'number' ? value.toLocaleString('en-US', { maximumFractionDigits: 20 }) : value;

export const Statistic = ({ title, value, prefix, valueStyle, className }: StatisticProps) => (
  <div className={['ui-statistic', className].filter(Boolean).join(' ')}>
    <div className="ui-statistic-title">{title}</div>
    <div className="ui-statistic-content" style={valueStyle}>
      {prefix && <span className="ui-statistic-content-prefix">{prefix}</span>}
      <span className="ui-statistic-content-value">{formatValue(value)}</span>
    </div>
  </div>
);
