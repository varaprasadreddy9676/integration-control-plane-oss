import { type ReactNode } from 'react';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { useDesignTokens, withAlpha } from '../../../design-system/utils';
import { StatePanel } from '../../../components/common/StatePanel';

/**
 * Standard "nothing to show" panel state — icon + message, matching the treatment
 * "Top Errors" already used while other dashboard panels (Failure Categories, Needs
 * Attention, Recent Failures) fell back to bare text, an inconsistency confirmed
 * live on the same screen.
 */
export const DashboardEmptyState = ({ message }: { message: string }) => (
  <StatePanel glyph="searching" title={message} size="compact" />
);

export const DashboardLoadingState = ({ title = 'Loading dashboard data' }: { title?: string }) => (
  <StatePanel glyph="connecting" tone="busy" title={title} size="compact" />
);

export const DASHBOARD_PANEL_CLASS = 'console-dashboard-panel';

export const useDashboardTagTone = () => {
  const { spacing, token, borderRadius } = useDesignTokens();

  return (base: string) => ({
    borderRadius: borderRadius.full,
    borderColor: withAlpha(base, 0.25),
    background: withAlpha(base, 0.12),
    color: base,
    fontWeight: 700,
    paddingInline: spacing[2],
    paddingBlock: spacing['0.5'],
    fontSize: 'var(--console-type-caption)',
  });
};

export const getDashboardRateTone = (rate: number) => (rate >= 95 ? 'success' : rate >= 85 ? 'warning' : 'error');

export const getDashboardIntegrationRowKey = (record: Record<string, unknown>): string => {
  const key = [
    record.integrationConfigId,
    record.id,
    record.integrationName,
    record.integrationName,
  ].find((value) => (typeof value === 'string' && value.trim() !== '') || typeof value === 'number');

  return key === undefined ? JSON.stringify(record) || 'unknown-integration' : String(key);
};

export const DashboardSectionTitle = ({ title, subtitle }: { title: string; subtitle?: string }) => {
  return (
    <div className="dashboard-section-title dashboard-section-title-stack">
      <Heading level={4} className="console-margin-none">
        {title}
      </Heading>
      {subtitle && (
        <Text type="supporting" color="secondary">
          {subtitle}
        </Text>
      )}
    </div>
  );
};
