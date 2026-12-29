import type { ReactElement } from 'react';
import { Text } from '@astryxdesign/core/Text';
import { StatePanel } from '../../../components/common/StatePanel';
import { StatPillRow } from '../../../components/common/StatPillRow';

interface DashboardKpiSectionProps {
  /** Spoken form of the selected window, e.g. "today" or "the last 7 days". */
  rangePhrase?: string;
  /** "vs previous period", only when the server has a real previous window. */
  comparisonLabel?: string;
  /** Why there is no trend, when there is none. */
  comparisonNote?: string;
  metrics: Array<{
    label: string;
    value: string;
    delta?: string;
    icon: ReactElement;
    tone: string;
    /** Metric is genuinely in a bad state (e.g. failures > 0), not just a red-themed category. */
    critical?: boolean;
    trend?: number;
    /** The change as worded: "+12.5%" for a volume, "+1.2 pts" for a rate. */
    trendText?: string;
    trendKind?: 'percent' | 'points';
    trendLabel?: string;
    onClick?: () => void;
  }>;
  loading: boolean;
}

/**
 * The first viewport of the dashboard uses the same summary row as the other
 * console screens. Only metrics with a real drill-down remain interactive.
 */
export const DashboardKpiSection = ({ metrics, loading, comparisonLabel, comparisonNote }: DashboardKpiSectionProps) => {
  if (loading) {
    return (
      <section className="dashboard-overview" aria-label="Key performance indicators">
        <StatePanel glyph="connecting" tone="busy" title="Loading delivery metrics" size="compact" />
      </section>
    );
  }

  return (
    <section className="dashboard-overview" aria-label="Key performance indicators">
      <StatPillRow
        items={metrics.map((metric) => ({
          title: metric.label,
          value: metric.value,
          tone: metric.critical ? 'var(--color-error-text)' : metric.tone,
          detail: metric.trendText
            ? <><span>{metric.trendText.replace(/^[+−]/, '')}</span>{metric.delta ? <span> · {metric.delta}</span> : null}</>
            : metric.delta || metric.trendLabel,
          onClick: metric.onClick,
        }))}
      />
      {(comparisonLabel || comparisonNote) && (
        <Text as="p" type="supporting" className="dashboard-comparison-note">
          {comparisonLabel ? `Changes are ${comparisonLabel}` : comparisonNote}
        </Text>
      )}
    </section>
  );
};
