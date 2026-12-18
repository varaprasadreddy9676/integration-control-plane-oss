import { Tab, TabList } from '@astryxdesign/core/TabList';
import { cssVar } from '../../../design-system/utils';

interface DashboardDetailsTabsProps {
  /** Series currently switched off by the page legend. */
  hideLegend?: boolean;
  hiddenLegends?: Set<string>;
  onLegendClick?: (key: string) => void;
  activeKey: string;
  onChange: (key: string) => void;
  items: { key: string; label: string }[];
}

export const DashboardDetailsTabs = ({
  activeKey,
  onChange,
  items,
  hideLegend,
  hiddenLegends = new Set<string>(),
  onLegendClick,
}: DashboardDetailsTabsProps) => {
  // One legend for the page, and it is the interactive one: the charts below no
  // longer repeat it at their feet.
  const series = [
    { name: 'Successful', color: cssVar.success.text },
    { name: 'Failed', color: cssVar.error.text },
    { name: 'Skipped', color: cssVar.warning.text },
  ];
  return (
    <div className="dashboard-details-tabs">
      <div
        className="dashboard-details-tabs-main ui-extracted-c5d0a8e036"

      >
        <span className="dashboard-section-title">Details</span>
        <TabList
          aria-label="Dashboard details"
          className="dashboard-details-tab-list"
          hasDivider={false}
          onChange={onChange}
          role="tablist"
          size="sm"
          value={activeKey}
        >
          {items.map(({ key, label }) => (
            <Tab id={`dashboard-tab-${key}`} key={key} label={label} panelId={`dashboard-panel-${key}`} value={key} />
          ))}
        </TabList>
      </div>
      {!hideLegend && <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 'var(--spacing-4)',
          fontSize: 'var(--console-type-caption)',
          color: cssVar.text.secondary,
        }}
      >
        {series.map(({ name, color }) => {
          const off = hiddenLegends.has(name);
          return (
            <button
              key={name}
              type="button"
              className="dashboard-legend-item"
              data-off={off || undefined}
              aria-pressed={!off}
              onClick={() => onLegendClick?.(name)}
              disabled={!onLegendClick}
            >
              <span className="dashboard-legend-dot" style={{ background: color }} />
              {name}
            </button>
          );
        })}
      </div>}
    </div>
  );
};
