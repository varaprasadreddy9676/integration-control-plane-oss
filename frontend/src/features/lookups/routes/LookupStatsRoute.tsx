import { LoadingState } from '../../../components/common/ConsoleStates';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigateWithParams } from '../../../utils/navigation';
import { getLookupStats } from '../../../services/api';
import { RelativeTime } from '../../../components/common/RelativeTime';
import { useTenant } from '../../../app/tenant-context';
import { BarChart } from '../../../components/charts/BarChart';
import { RowTable } from '../../../components/common/RowTable';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { MetaTag } from '../../../components/common/MetaTag';
import { StatePanel } from '../../../components/common/StatePanel';
import { Metric, MetricStrip } from '../../../design-system/primitives';

export const LookupStatsRoute = () => {
  const [recentLimit, setRecentLimit] = useState(10);
  const { orgId } = useTenant();
  const navigate = useNavigateWithParams();
  const {
    data: stats,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['lookup-stats', orgId],
    queryFn: getLookupStats,
    enabled: orgId > 0,
    staleTime: 60_000,
  });

  const mostUsedTypesData = (stats?.mostUsedTypes || []).map((item) => ({
    name: item.type,
    value: item.count,
  }));
  const hasRecords = (stats?.totalMappings || 0) > 0;

  return (
    <PageTemplate
        className="lookup-stats-workspace"
        contentClassName="lookup-stats-template-content"
        title="Lookup statistics"
        description="Usage and recent activity for this organization’s mapping tables."
        breadcrumb={[{ label: 'Lookups', path: '/lookups' }, { label: 'Statistics' }]}
        compact
    >

      {isError ? (
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Lookup statistics could not be loaded"
          description={error instanceof Error ? error.message : 'The request failed. Try again.'}
          actions={<Button label="Retry" variant="secondary" onClick={() => refetch()} />}
        />
      ) : (
        <>
          <section aria-label="Lookup summary">
            <MetricStrip className="ds-metrics--four">
              {[
                { label: 'Total mappings', value: stats?.totalMappings ?? 0 },
                { label: 'Active at parent', value: stats?.activeParent ?? 0 },
                { label: 'Active at entity', value: stats?.activeEntity ?? 0 },
                { label: 'Mapping types', value: stats?.typesCount ?? 0 },
              ].map((item) => (
                <Metric key={item.label} label={item.label} value={isLoading ? '—' : item.value.toLocaleString()} />
              ))}
            </MetricStrip>
          </section>

          {!isLoading && !hasRecords ? (
            <StatePanel
              glyph="searching"
              title="No lookup activity yet"
              description="Statistics will appear after mappings are created and used."
              actions={<Button label="View lookup tables" variant="secondary" onClick={() => navigate('/lookups')} />}
            />
          ) : (
            <>
              <div className="lookup-stats-overview">
                <section className="lookup-stats-section">
                  <div className="lookup-stats-section-heading">
                    <div>
                      <Text weight="semibold">Largest mapping types</Text>
                      <Text type="supporting" color="secondary">Mappings in each type</Text>
                    </div>
                  </div>
                  {isLoading ? (
                    <LoadingState />
                  ) : mostUsedTypesData.length ? (
                    <BarChart
                      data={mostUsedTypesData}
                      xAxisKey="name"
                      bars={[{ dataKey: 'value', name: 'Mappings', color: 'var(--color-sidebar-accent)' }]}
                      height={240}
                      showLegend={false}
                    />
                  ) : (
                    <StatePanel size="compact" title="No type usage to chart" />
                  )}
                </section>

                <section className="lookup-stats-section">
                  <div className="lookup-stats-section-heading">
                    <div>
                      <Text weight="semibold">Type breakdown</Text>
                      <Text type="supporting" color="secondary">Mappings by category</Text>
                    </div>
                    <Text type="supporting" color="secondary">{mostUsedTypesData.length} types</Text>
                  </div>
                  {isLoading ? (
                    <LoadingState />
                  ) : (
                    <RowTable<{ type: string; count: number; lastUsedAt: string | null }>
                      label="Type breakdown"
                      rows={stats?.mostUsedTypes || []}
                      rowKey={(row) => row.type}
                      columns={[
                        { key: 'type', header: 'Type', render: (row) => <MetaTag variant="event" size="small">{row.type}</MetaTag> },
                        { key: 'count', header: 'Mappings', render: (row) => <Text>{row.count.toLocaleString()}</Text> },
                        { key: 'last', header: 'Last used', render: (row) => <Text>{row.lastUsedAt ? <RelativeTime value={row.lastUsedAt} /> : 'Never'}</Text> },
                      ]}
                    />
                  )}
                </section>
              </div>

              <section className="lookup-stats-section lookup-stats-recent">
                <div className="lookup-stats-section-heading">
                  <div>
                    <Text weight="semibold">Recently used mappings</Text>
                    <Text type="supporting" color="secondary">Most recent lookup activity</Text>
                  </div>
                </div>
                {isLoading ? (
                  <LoadingState />
                ) : (
                  <>
                    <RowTable<any>
                      label="Recently used mappings"
                      rows={(stats?.recentlyUsed || []).slice(0, recentLimit)}
                      rowKey={(row) => `${row.type}:${row.sourceId}:${row.targetId}`}
                      columns={[
                        { key: 'type', header: 'Type', render: (row) => <MetaTag variant="event" size="small">{row.type}</MetaTag> },
                        { key: 'source', header: 'Source code', render: (row) => <Text type="code" maxLines={1} hasTruncateTooltip>{row.sourceId}</Text> },
                        { key: 'target', header: 'Target code', render: (row) => <Text type="code" maxLines={1} hasTruncateTooltip>{row.targetId}</Text> },
                        { key: 'usage', header: 'Usage count', render: (row) => <Text>{row.usageCount.toLocaleString()}</Text> },
                        { key: 'last', header: 'Last used', render: (row) => <Text><RelativeTime value={row.lastUsedAt} /></Text> },
                      ]}
                    />
                    <Text type="supporting" color="secondary">{(stats?.recentlyUsed || []).length} mappings</Text>
                    {(stats?.recentlyUsed || []).length > recentLimit && (
                      <Button label="Show more" variant="ghost" size="sm" onClick={() => setRecentLimit(recentLimit + 10)} />
                    )}
                  </>
                )}
              </section>
            </>
          )}
        </>
      )}
    </PageTemplate>
  );
};
