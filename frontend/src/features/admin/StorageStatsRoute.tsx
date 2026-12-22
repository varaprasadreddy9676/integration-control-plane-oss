import { useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Grid } from '@astryxdesign/core/Grid';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { RowTable } from '../../components/common/RowTable';
import { TitledCard } from '../../components/common/TitledCard';
import { Text } from '@astryxdesign/core/Text';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../../app/auth-context';
import { PageTemplate } from '../../components/common/PageTemplate';
import { SecondsAgo } from '../../components/common/RefreshCountdown';
import { BarChart } from '../../components/charts/BarChart';
import { PieChart } from '../../components/charts/PieChart';
import { getAdminStorageStats, type CollectionStat } from '../../services/api';
import { StatePanel } from '../../components/common/StatePanel';
import { InlineHint } from '../../components/common/InlineHint';
import { Button as AstryxButton } from '@astryxdesign/core/Button';

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

const SORTS: { value: string; label: string; by: (row: CollectionStat) => number }[] = [
  { value: 'storageSize', label: 'Stored on disk', by: (r) => r.storageSize },
  { value: 'count', label: 'Documents', by: (r) => r.count },
  { value: 'dataSize', label: 'Data size', by: (r) => r.dataSize },
  { value: 'indexSize', label: 'Index size', by: (r) => r.indexSize },
  { value: 'percentOfTotal', label: '% of total', by: (r) => r.percentOfTotal },
  { value: 'avgObjSize', label: 'Average document', by: (r) => r.avgObjSize },
];

/** Collections, largest first for the chosen measure. */
export function sortCollections(rows: CollectionStat[], key: string): CollectionStat[] {
  const by = (SORTS.find((s) => s.value === key) ?? SORTS[0]).by;
  return [...rows].sort((a, b) => by(b) - by(a));
}

function Metric({ title, value, hint, loading }: { title: string; value: string; hint: string; loading: boolean }) {
  return (
    <Card padding={3}>
      <Stack gap={1}>
        <Text type="supporting" color="secondary">{title}</Text>
        <Text type="large" weight="semibold">{loading ? 'Loading' : value}</Text>
        <Text type="supporting" color="secondary">{hint}</Text>
      </Stack>
    </Card>
  );
}

export const StorageStatsRoute = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN' || user?.role === 'ORG_ADMIN';
  const [manualRefreshPending, setManualRefreshPending] = useState(false);
  const [sortKey, setSortKey] = useState('storageSize');

  const { data, isLoading, error, dataUpdatedAt, refetch } = useQuery({
    queryKey: ['adminStorageStats'],
    queryFn: getAdminStorageStats,
    staleTime: 20_000,
    enabled: isAdmin,
  });

  const handleManualRefresh = async () => {
    setManualRefreshPending(true);
    try {
      await refetch();
    } finally {
      setManualRefreshPending(false);
    }
  };

  if (!isAdmin) {
    return (
      <PageTemplate
        breadcrumb={[{ label: 'Administration' }]} title="Storage and usage">
        <StatePanel
          title="Admin access required"
          description="Your account does not have access to storage and usage."
          size="compact"
        />
      </PageTemplate>
    );
  }

  const db = data?.db;
  const collections = data?.collections ?? [];
  const isOrgView = data?.isOrgView ?? false;

  if (error && !data) {
    return (
      <PageTemplate
        breadcrumb={[{ label: 'Administration' }]} title="Storage and usage">
        <StatePanel
          title="Unable to load storage statistics"
          description="Check your connection and try again."
          footnote={(error as Error).message}
          tone="critical"
          size="compact"
          actions={
            <AstryxButton
              label="Retry"
              variant="secondary"
              onClick={handleManualRefresh}
              isLoading={manualRefreshPending}
            />
          }
        />
      </PageTemplate>
    );
  }

  const compressionRatio = db && db.storageSize > 0 ? (db.dataSize / db.storageSize).toFixed(1) : '—';

  // Bar chart: top 10 by storageSize (converted to MB)
  const barData = collections.slice(0, 10).map((c) => ({
    label: c.label,
    storageMB: +(c.storageSize / 1024 ** 2).toFixed(2),
  }));

  // Pie chart: top 7 + Other
  const pieTop7 = collections.slice(0, 7);
  const otherSum = collections.slice(7).reduce((s, c) => s + c.storageSize, 0);
  const pieData = [
    ...pieTop7.map((c) => ({ name: c.label, value: c.storageSize })),
    ...(otherSum > 0 ? [{ name: 'Other', value: otherSum }] : []),
  ];

  return (
    <PageTemplate
      breadcrumb={[{ label: 'Administration' }]}
      title="Storage and usage"
      description={dataUpdatedAt ? <SecondsAgo since={dataUpdatedAt} /> : undefined}
      actions={
        <AstryxButton
          label={manualRefreshPending ? 'Refreshing…' : 'Refresh'}
          variant="secondary"
          onClick={handleManualRefresh}
          isLoading={manualRefreshPending}
        />
      }
    >
      <Stack gap={4}>
        {isOrgView && (
          <Text type="supporting" color="secondary">
            Organization scope: document counts are specific to your organization; disk and index sizes are
            platform-wide.
          </Text>
        )}

        {error && data && <InlineHint tone="warning">The latest refresh failed. Showing the most recently loaded values.</InlineHint>}

        <Grid columns={{ minWidth: 200, max: 4 }} gap={3} width="100%">
          <Metric title="Total storage" value={db ? formatBytes(db.storageSize) : '—'} hint="Disk space used, after compression" loading={isLoading} />
          <Metric
            title={isOrgView ? 'Your documents' : 'Documents stored'}
            value={db ? db.objects.toLocaleString() : '—'}
            hint={isOrgView ? 'Records belonging to your organization' : 'Records across all collections'}
            loading={isLoading}
          />
          <Metric title="Index size" value={db ? formatBytes(db.indexSize) : '—'} hint="Space used by query indexes" loading={isLoading} />
          <Metric title="Compression ratio" value={db && db.storageSize > 0 ? `${compressionRatio}×` : '—'} hint="Logical data size to on-disk size" loading={isLoading} />
        </Grid>

        <Grid columns={{ minWidth: 320, max: 2 }} gap={3} width="100%">
          <TitledCard title="Top collections by disk usage">
            {isLoading ? (
              <Text color="secondary">Loading</Text>
            ) : barData.length > 0 ? (
              <BarChart
                data={barData}
                bars={[{ dataKey: 'storageMB', name: 'Storage (MB)' }]}
                xAxisKey="label"
                layout="vertical"
                height={320}
                showLegend={false}
                yAxisWidth={130}
                tooltipFormatter={(value: number) => [`${value} MB`, 'Storage']}
              />
            ) : (
              <StatePanel size="compact" glyph="searching" title="No collection data" />
            )}
          </TitledCard>
          <TitledCard title="Storage distribution">
            {isLoading ? (
              <Text color="secondary">Loading</Text>
            ) : pieData.length > 0 ? (
              <PieChart data={pieData} innerRadius={60} height={320} />
            ) : (
              <StatePanel size="compact" glyph="searching" title="No storage data" />
            )}
          </TitledCard>
        </Grid>

        <TitledCard
          title="Collections"
          actions={<Selector label="Sort by" value={sortKey} options={SORTS.map(({ value, label }) => ({ value, label }))} onChange={(value) => setSortKey(value)} />}
        >
          {isLoading ? (
            <Text color="secondary">Loading</Text>
          ) : (
            <RowTable<CollectionStat>
              label="Collections"
              rows={sortCollections(collections, sortKey)}
              rowKey={(row) => row.name}
              emptyText="No collections"
              columns={[
                {
                  key: 'collection',
                  header: 'Collection',
                  width: 'minmax(0, 2fr)',
                  render: (row) => (
                    <Stack gap={0}>
                      <Stack direction="horizontal" gap={1}>
                        <Text weight="semibold">{row.label}</Text>
                        {row.percentOfTotal > 50 && <Text color="secondary">Dominant</Text>}
                      </Stack>
                      <Text color="secondary" className="console-type-caption">{row.name}</Text>
                    </Stack>
                  ),
                },
                { key: 'count', header: 'Documents', render: (row) => <Text hasTabularNumbers>{row.count.toLocaleString()}</Text> },
                { key: 'dataSize', header: 'Data size (raw)', render: (row) => (row.count === 0 && row.storageSize === 0 ? <Text color="secondary">—</Text> : <Text hasTabularNumbers>{formatBytes(row.dataSize)}</Text>) },
                { key: 'storageSize', header: 'Stored on disk', render: (row) => (row.count === 0 && row.storageSize === 0 ? <Text color="secondary">empty</Text> : <Text hasTabularNumbers>{formatBytes(row.storageSize)}</Text>) },
                { key: 'indexSize', header: 'Index size', render: (row) => (row.indexSize === 0 ? <Text color="secondary">—</Text> : <Text hasTabularNumbers>{formatBytes(row.indexSize)}</Text>) },
                {
                  key: 'percent',
                  header: '% of total',
                  render: (row) => (row.percentOfTotal === 0 ? <Text color="secondary">—</Text> : <ProgressBar label={`${row.name} storage used`} isLabelHidden value={row.percentOfTotal} max={100} />),
                },
                { key: 'avg', header: 'Avg doc', render: (row) => (row.avgObjSize === 0 ? <Text color="secondary">—</Text> : <Text hasTabularNumbers>{formatBytes(row.avgObjSize)}</Text>) },
              ]}
            />
          )}
        </TitledCard>
      </Stack>
    </PageTemplate>
  );
};
