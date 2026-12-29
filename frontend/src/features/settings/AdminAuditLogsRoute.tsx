import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Grid } from '@astryxdesign/core/Grid';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Metric, MetricStrip } from '../../design-system/primitives';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useAuth } from '../../app/auth-context';
import { LoadingState } from '../../components/common/ConsoleStates';
import { PageTemplate } from '../../components/common/PageTemplate';
import { RowTable } from '../../components/common/RowTable';
import { StatePanel } from '../../components/common/StatePanel';
import { useNotify } from '../../hooks/useNotify';
import { type AdminAuditLog, exportAdminAuditLogs, exportAdminAuditTrend, listAdminAuditLogs } from '../../services/api';
import { createExportProgress } from '../../utils/export-progress';
import { formatDateTime } from '../../utils/format';
import { codeLabel, roleLabel } from '../../utils/labels';

const buildSummary = (record: AdminAuditLog) => {
  if (record.matched !== null || record.modified !== null) return `Matched ${record.matched ?? 0}, Updated ${record.modified ?? 0}`;
  if (record.integrations !== null || record.deleted !== null) return `Integrations ${record.integrations ?? 0}, Deleted ${record.deleted ?? 0}`;
  if (record.count !== null) return `Count ${record.count}`;
  return '—';
};

const ACTIONS = ['RATE_LIMITS_BULK_APPLY', 'RATE_LIMITS_BULK_RESET', 'RATE_LIMITS_EXPORT'].map((value) => ({ label: codeLabel(value), value }));
const ROLES = ['ADMIN', 'ORG_ADMIN'].map((value) => ({ label: roleLabel(value), value }));
const RANGES = [
  { label: 'Last 7 days', value: '7' },
  { label: 'Last 30 days', value: '30' },
  { label: 'Last 90 days', value: '90' },
];
const PAGE_SIZES = ['10', '25', '50'].map((value) => ({ label: `${value} per page`, value }));
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A typed day (YYYY-MM-DD) as the start or end of that day, or undefined when blank or invalid. */
export function dayBoundary(value: string, edge: 'start' | 'end'): string | undefined {
  if (!DATE.test(value)) return undefined;
  const date = new Date(`${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export const AdminAuditLogsRoute = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';
  const notify = useNotify();
  const [actionFilter, setActionFilter] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState<string | null>(null);
  const [adminIdFilter, setAdminIdFilter] = useState('');
  const [search, setSearch] = useState('');
  const [fromDay, setFromDay] = useState('');
  const [toDay, setToDay] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [bucketDays, setBucketDays] = useState(7);

  const baseFilters = useMemo(
    () => ({
      action: actionFilter ?? undefined,
      role: roleFilter ?? undefined,
      adminId: adminIdFilter || undefined,
      search: search || undefined,
      startDate: dayBoundary(fromDay, 'start'),
      endDate: dayBoundary(toDay, 'end'),
    }),
    [actionFilter, roleFilter, adminIdFilter, search, fromDay, toDay]
  );
  const filterPayload = useMemo(() => ({ ...baseFilters, days: bucketDays, page, limit: pageSize }), [baseFilters, bucketDays, page, pageSize]);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['adminAuditLogs', filterPayload],
    queryFn: () => listAdminAuditLogs(filterPayload),
    enabled: isAdmin,
    staleTime: 5 * 1000,
  });

  const items = data?.items || [];
  const total = data?.total || 0;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const summary = data?.summary;
  const trendData = summary?.dailyCounts || [];
  const trendMax = Math.max(1, ...trendData.map((item) => item.count || 0));
  const actionBreakdown = summary?.actionBreakdown || [];
  const actionMax = Math.max(1, ...actionBreakdown.map((item) => item.count || 0));

  const placeholder = (message: string) =>
    isLoading ? <LoadingState /> : <Text type="supporting" color="secondary">{isError || !summary ? 'Audit summary unavailable' : message}</Text>;

  const runExport = async (label: string, work: (onProgress: any) => Promise<unknown>, done: string, failed: string) => {
    const { onProgress, finish } = createExportProgress(notify.progress, label);
    try {
      await work(onProgress);
      finish(done);
    } catch (error: any) {
      finish(error?.message || failed, true);
    }
  };

  const setFilter = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setPage(1);
  };

  return (
    <PageTemplate title="Admin audit logs" description="Track admin changes and bulk operations.">
      {!isAdmin ? (
        <StatePanel title="Admin access required" description="You need an admin account to view audit logs." size="compact" />
      ) : (
        <Stack gap={4}>
          <Card padding={4}>
            <Stack gap={3}>
              <Text weight="semibold">Summary</Text>
              <Grid columns={{ minWidth: 240, max: 4 }} gap={3} width="100%">
                <MetricStrip>
                  <Metric label="Total events" value={(summary?.total ?? total).toLocaleString()} />
                </MetricStrip>
                <Card padding={3}>
                  <Stack gap={2}>
                    <Selector label="Trend" value={String(bucketDays)} options={RANGES} onChange={(value) => { setBucketDays(Number(value)); setPage(1); }} />
                    <Stack direction="horizontal" gap={1} align="end" wrap="wrap">
                      {trendData.length === 0 && placeholder('No events in this period.')}
                      {trendData.map((item) => (
                        <Stack key={item.date} gap={1} align="center">
                          <div
                            role="img"
                            aria-label={`${item.date}: ${item.count} events`}
                            style={{ width: '1rem', height: `${Math.max(0.375, (item.count / trendMax) * 4)}rem`, borderRadius: 'var(--radius-element)', background: 'var(--color-accent, currentColor)' }}
                          />
                          <Text type="supporting" color="secondary">{item.date.slice(5)}</Text>
                        </Stack>
                      ))}
                    </Stack>
                    <div>
                      <Button
                        label="Export trend CSV"
                        variant="secondary"
                        size="sm"
                        onClick={() => void runExport('Export Trend CSV', (onProgress) => exportAdminAuditTrend({ ...baseFilters, days: bucketDays }, { onProgress }), 'Trend export complete', 'Trend export failed')}
                      />
                    </div>
                  </Stack>
                </Card>
                <Card padding={3}>
                  <Stack gap={2}>
                    <Text type="supporting" color="secondary">Top actions</Text>
                    {actionBreakdown.length === 0 && placeholder('No actions to show.')}
                    {actionBreakdown.map((item) => (
                      <Stack key={item.action} direction="horizontal" gap={2} align="center">
                        <Text type="code" maxLines={1} hasTruncateTooltip>{item.action}</Text>
                        <div style={{ flex: 1, minWidth: '2.5rem' }}>
                          <div style={{ height: '0.5rem', width: `${Math.round((item.count / actionMax) * 100)}%`, background: 'var(--color-accent, currentColor)', borderRadius: 'var(--radius-element)' }} />
                        </div>
                        <Text hasTabularNumbers>{item.count}</Text>
                      </Stack>
                    ))}
                  </Stack>
                </Card>
                <Card padding={3}>
                  <Stack gap={2}>
                    <Text type="supporting" color="secondary">Top admins</Text>
                    {(summary?.topAdmins || []).length === 0 && placeholder('No administrator activity to show.')}
                    {(summary?.topAdmins || []).map((item) => (
                      <Stack key={item.adminEmail} direction="horizontal" gap={2}>
                        <Text type="code" maxLines={1} hasTruncateTooltip>{item.adminEmail}</Text>
                        <Text hasTabularNumbers>{item.count}</Text>
                      </Stack>
                    ))}
                  </Stack>
                </Card>
              </Grid>
            </Stack>
          </Card>

          <Card padding={4}>
            <Stack gap={3}>
              <Grid columns={{ minWidth: 180, max: 6 }} gap={3} width="100%">
                <Selector label="Action" placeholder="Any action" hasClear value={actionFilter} options={ACTIONS} onChange={(value) => { setActionFilter(value || null); setPage(1); }} />
                <Selector label="Role" placeholder="Any role" hasClear value={roleFilter} options={ROLES} onChange={(value) => { setRoleFilter(value || null); setPage(1); }} />
                <TextInput label="Admin ID" value={adminIdFilter} onChange={setFilter(setAdminIdFilter)} />
                <TextInput label="Search action or admin" value={search} onChange={setFilter(setSearch)} />
                <TextInput
                  label="From day"
                  placeholder="YYYY-MM-DD"
                  value={fromDay}
                  status={fromDay && !DATE.test(fromDay) ? { type: 'error', message: 'Use YYYY-MM-DD' } : undefined}
                  onChange={setFilter(setFromDay)}
                />
                <TextInput
                  label="To day"
                  placeholder="YYYY-MM-DD"
                  value={toDay}
                  status={toDay && !DATE.test(toDay) ? { type: 'error', message: 'Use YYYY-MM-DD' } : undefined}
                  onChange={setFilter(setToDay)}
                />
              </Grid>
              <Stack direction="horizontal" gap={2}>
                <Button label="Refresh" variant="secondary" onClick={() => void refetch()} />
                <Button label="Export CSV" variant="secondary" onClick={() => void runExport('Export CSV', (onProgress) => exportAdminAuditLogs(baseFilters, { onProgress }), 'Export complete', 'Export failed')} />
              </Stack>

              {isLoading ? (
                <LoadingState />
              ) : items.length === 0 ? (
                <StatePanel glyph="searching" tone="neutral" size="compact" title={isError ? 'Could not load audit logs' : 'No audit entries match'} description={isError ? 'Nothing was changed. Try again.' : 'Change the filters to see more.'} />
              ) : (
                <Stack gap={0}>
                  <RowTable<AdminAuditLog>
                    label="Admin audit log"
                    rows={items}
                    rowKey={(row) => String(row.id)}
                    columns={[
                      { key: 'time', header: 'Timestamp', render: (row) => <Text>{formatDateTime(row.createdAt)}</Text> },
                      { key: 'action', header: 'Action', render: (row) => <Text>{codeLabel(row.action)}</Text> },
                      {
                        key: 'admin',
                        header: 'Admin',
                        render: (row) => (
                          <Stack gap={0}>
                            <Text>{row.adminEmail || '—'}</Text>
                            {row.adminId ? <Text type="code" color="secondary" maxLines={1} hasTruncateTooltip>{row.adminId}</Text> : <Text type="supporting" color="secondary">—</Text>}
                          </Stack>
                        ),
                      },
                      { key: 'role', header: 'Role', width: '8rem', render: (row) => <Text>{roleLabel(row.adminRole)}</Text> },
                      { key: 'summary', header: 'Summary', render: (row) => <Text>{buildSummary(row)}</Text> },
                      {
                        key: 'details',
                        header: 'Details',
                        render: (row) => (
                          <Collapsible defaultIsOpen={false} trigger={<Text type="supporting">Show filters and limits</Text>}>
                            <Stack gap={2}>
                              <Text type="supporting" color="secondary">Filters:</Text>
                              <pre className="clamped-code-block console-code-reset-wrap">{JSON.stringify(row.filters || {}, null, 2)}</pre>
                              <Text type="supporting" color="secondary">Rate limits:</Text>
                              <pre className="clamped-code-block console-code-reset-wrap">{JSON.stringify(row.rateLimits || {}, null, 2)}</pre>
                            </Stack>
                          </Collapsible>
                        ),
                      },
                    ]}
                  />
                </Stack>
              )}

              {total > 0 && (
                <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap">
                  <Text color="secondary">{`Page ${page} of ${lastPage} · ${total.toLocaleString()} entries`}</Text>
                  <Stack direction="horizontal" gap={2} align="center">
                    <Selector label="Rows per page" value={String(pageSize)} options={PAGE_SIZES} onChange={(value) => { setPageSize(Number(value)); setPage(1); }} />
                    <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
                    <Button label="Next" variant="secondary" size="sm" isDisabled={page >= lastPage} onClick={() => setPage(page + 1)} />
                  </Stack>
                </Stack>
              )}
            </Stack>
          </Card>
        </Stack>
      )}
    </PageTemplate>
  );
};
