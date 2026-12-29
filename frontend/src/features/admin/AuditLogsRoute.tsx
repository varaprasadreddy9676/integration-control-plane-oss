import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid } from '@astryxdesign/core/Grid';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { LoadingState } from '../../components/common/ConsoleStates';
import { FilterBar } from '../../components/common/FilterBar';
import { MetaTag } from '../../components/common/MetaTag';
import { PageTemplate } from '../../components/common/PageTemplate';
import { RowTable } from '../../components/common/RowTable';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { Metric, MetricStrip, Panel } from '../../design-system/primitives';
import { useNotify } from '../../hooks/useNotify';
import {
  exportAuditLogs,
  getAdminAuditActionTypes,
  getAdminAuditLogs,
  getAdminAuditResourceTypes,
  getAdminAuditStats,
} from '../../services/api';
import { createExportProgress } from '../../utils/export-progress';
import { formatDate, formatDateTimeWithSeconds, formatTime } from '../../utils/format';
import { codeLabel, roleLabel } from '../../utils/labels';

const safeStr = (val: unknown): string => {
  if (val == null) return '-';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
};

interface AuditLog {
  _id: string;
  timestamp: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  userId?: string;
  userEmail?: string;
  userRole?: string;
  orgId?: number;
  changes?: { before?: any; after?: any };
  metadata?: Record<string, any>;
  ipAddress?: string;
  userAgent?: string;
  success: boolean;
  errorMessage?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUS_OPTIONS = [
  { value: 'true', label: 'Success only' },
  { value: 'false', label: 'Failed only' },
];
const PAGE_SIZES = ['25', '50', '100'].map((value) => ({ label: `${value} per page`, value }));

export const getActionVariant = (action: string) => {
  const normalized = action.toLowerCase();
  if (normalized.includes('create')) return 'success' as const;
  if (normalized.includes('update')) return 'info' as const;
  if (normalized.includes('delete') || normalized.includes('failed')) return 'error' as const;
  if (normalized.includes('login')) return 'info' as const;
  return 'neutral' as const;
};

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <Stack gap={0}>
    <Text type="supporting" color="secondary">{label}</Text>
    {typeof children === 'string' ? <Text>{children}</Text> : children}
  </Stack>
);

export const AuditLogsRoute = () => {
  const notify = useNotify();
  const [selectedLog, setSelectedLog] = useState<AuditLog | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [fromDay, setFromDay] = useState('');
  const [toDay, setToDay] = useState('');
  const [filters, setFilters] = useState({
    action: undefined as string | undefined,
    resourceType: undefined as string | undefined,
    success: undefined as boolean | undefined,
    page: 1,
    limit: 50,
  });
  const startDate = DATE.test(fromDay) ? fromDay : undefined;
  const endDate = DATE.test(toDay) ? toDay : undefined;
  const search = searchInput.trim() || undefined;

  const { data: logsData, isLoading, isError, refetch } = useQuery({
    queryKey: ['audit-logs', filters, startDate, endDate, search],
    queryFn: () =>
      getAdminAuditLogs({ startDate, endDate, action: filters.action, resourceType: filters.resourceType, success: filters.success, search, page: filters.page, limit: filters.limit }),
    staleTime: 30_000,
  });

  const { data: stats } = useQuery({
    queryKey: ['audit-stats', startDate, endDate],
    queryFn: () => getAdminAuditStats({ startDate, endDate }),
    staleTime: 30_000,
  });
  const { data: actionTypes = [] } = useQuery({ queryKey: ['admin-audit-action-types'], queryFn: getAdminAuditActionTypes, staleTime: 5 * 60_000 });
  const { data: resourceTypes = [] } = useQuery({ queryKey: ['admin-audit-resource-types'], queryFn: getAdminAuditResourceTypes, staleTime: 5 * 60_000 });

  const handleExport = async (format: 'json' | 'csv') => {
    const { onProgress, finish } = createExportProgress(notify.progress, `Export ${format.toUpperCase()}`);
    try {
      await exportAuditLogs({ format, startDate, endDate, action: filters.action, resourceType: filters.resourceType, success: filters.success, search }, { onProgress });
      finish('Export complete');
    } catch {
      finish('Export failed', true);
    }
  };

  const change = (next: Partial<typeof filters>) => setFilters((current) => ({ ...current, ...next, page: 1 }));
  const anyFilter = Boolean(startDate || endDate || fromDay || toDay || filters.action || filters.resourceType || filters.success !== undefined || searchInput);
  const logs: AuditLog[] = logsData?.logs || [];
  const pagination = logsData?.pagination;

  return (
    <PageTemplate
      title="Audit log"
      description="Track all system activities and user actions"
      actions={
        <Stack direction="horizontal" gap={2} wrap="wrap">
          <Button label="Refresh" variant="secondary" onClick={() => void refetch()} />
          <Button label="Export JSON" variant="secondary" onClick={() => void handleExport('json')} />
          <Button label="Export CSV" variant="secondary" onClick={() => void handleExport('csv')} />
        </Stack>
      }
    >
      <Stack gap={4}>
        {stats && (
          <MetricStrip className="ds-metrics--four audit-stats-strip" aria-label="Audit summary">
            <Metric label="Total events" value={stats.totalLogs.toLocaleString()} />
            <Metric label="Success rate" value={`${stats.successRate}%`} />
            <Metric label="Failed actions" value={stats.failedActions.toLocaleString()} tone={stats.failedActions > 0 ? 'bad' : 'neutral'} />
            <Metric label="Action types" value={stats.actionsByType.length} />
          </MetricStrip>
        )}

        <FilterBar
          rightSlot={
            anyFilter ? (
              <Button
                label="Clear filters"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearchInput('');
                  setFromDay('');
                  setToDay('');
                  setFilters((current) => ({ action: undefined, resourceType: undefined, success: undefined, page: 1, limit: current.limit }));
                }}
              />
            ) : null
          }
        >
          <Grid columns={{ minWidth: 170, max: 6 }} gap={3} width="100%">
            <TextInput label="From day" placeholder="YYYY-MM-DD" value={fromDay} status={fromDay && !DATE.test(fromDay) ? { type: 'error', message: 'Use YYYY-MM-DD' } : undefined} onChange={(value) => { setFromDay(value); setFilters((c) => ({ ...c, page: 1 })); }} />
            <TextInput label="To day" placeholder="YYYY-MM-DD" value={toDay} status={toDay && !DATE.test(toDay) ? { type: 'error', message: 'Use YYYY-MM-DD' } : undefined} onChange={(value) => { setToDay(value); setFilters((c) => ({ ...c, page: 1 })); }} />
            <TextInput label="Search" placeholder="Search user, action, resource..." value={searchInput} onChange={(value) => { setSearchInput(value); setFilters((c) => ({ ...c, page: 1 })); }} />
            <Selector label="Action" placeholder="All actions" hasClear value={filters.action ?? null} options={actionTypes.map((action) => ({ value: action, label: codeLabel(action) }))} onChange={(value) => change({ action: value || undefined })} />
            <Selector label="Resource" placeholder="All resources" hasClear value={filters.resourceType ?? null} options={resourceTypes.map((resource) => ({ value: resource, label: codeLabel(resource) }))} onChange={(value) => change({ resourceType: value || undefined })} />
            <Selector label="Status" placeholder="All statuses" hasClear value={filters.success === undefined ? null : String(filters.success)} options={STATUS_OPTIONS} onChange={(value) => change({ success: value ? value === 'true' : undefined })} />
          </Grid>
        </FilterBar>

        <section aria-label="Audit events">
          <Stack direction="horizontal" justify="between" align="center" wrap="wrap">
            <Stack direction="horizontal" gap={2}>
              <Text weight="semibold">Audit events</Text>
              {pagination && <Text color="secondary">{pagination.total.toLocaleString()} total</Text>}
            </Stack>
            {pagination && <Text color="secondary">{`Page ${pagination.page} of ${pagination.totalPages}`}</Text>}
          </Stack>
          {isLoading ? (
            <LoadingState />
          ) : isError ? (
            <StatePanel glyph="disrupted" tone="critical" size="compact" title="Could not load audit events" description="Nothing was changed." actions={<Button label="Retry" variant="secondary" size="sm" onClick={() => void refetch()} />} />
          ) : logs.length === 0 ? (
            <StatePanel glyph="searching" tone="neutral" size="compact" title="No audit events match these filters" description="Change or clear a filter to see more activity." />
          ) : (
            <RowTable<AuditLog>
              label="Audit events"
              rows={logs}
              rowKey={(row) => row._id}
              columns={[
                {
                  key: 'time',
                  header: 'Timestamp',
                  render: (row) => (
                    <Stack gap={0}>
                      <Text>{formatDate(row.timestamp)}</Text>
                      <Text color="secondary" className="console-type-caption">{formatTime(row.timestamp)}</Text>
                    </Stack>
                  ),
                },
                { key: 'action', header: 'Action', width: '10rem', render: (row) => <StatusBadge label={codeLabel(row.action)} variant={getActionVariant(row.action)} size="small" /> },
                {
                  key: 'resource',
                  header: 'Resource',
                  width: 'minmax(0, 1.3fr)',
                  render: (row) => (
                    <Stack gap={0}>
                      <Text weight="semibold">{row.resourceType ? codeLabel(row.resourceType) : '-'}</Text>
                      {row.resourceId && <Text type="code" color="secondary" maxLines={1} hasTruncateTooltip>{safeStr(row.resourceId)}</Text>}
                    </Stack>
                  ),
                },
                {
                  key: 'user',
                  header: 'User',
                  width: 'minmax(0, 1.5fr)',
                  render: (row) => (
                    <Stack gap={0}>
                      <Text>{row.userEmail == null ? 'System' : safeStr(row.userEmail)}</Text>
                      {row.userRole && <MetaTag size="small">{roleLabel(row.userRole)}</MetaTag>}
                    </Stack>
                  ),
                },
                { key: 'status', header: 'Status', width: '6rem', render: (row) => <StatusBadge status={row.success ? 'SUCCESS' : 'FAILED'} label={row.success ? 'Success' : 'Failed'} size="small" /> },
                { key: 'ip', header: 'IP address', width: '9rem', render: (row) => <Text type="code" color="secondary" maxLines={1} hasTruncateTooltip>{safeStr(row.ipAddress)}</Text> },
                { key: 'details', header: 'Details', width: '6rem', render: (row) => <Button label="Details" variant="secondary" size="sm" aria-label={`Details for ${row.action} ${row._id}`} onClick={() => setSelectedLog(row)} /> },
              ]}
            />
          )}
          {pagination && pagination.total > 0 && (
            <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap" paddingBlockStart={3}>
              <Text color="secondary">{`Total ${pagination.total.toLocaleString()} events`}</Text>
              <Stack direction="horizontal" gap={2} align="center">
                <Selector label="Rows per page" value={String(filters.limit)} options={PAGE_SIZES} onChange={(value) => setFilters((c) => ({ ...c, limit: Number(value), page: 1 }))} />
                <Button label="Previous" variant="secondary" size="sm" isDisabled={filters.page <= 1} onClick={() => setFilters((c) => ({ ...c, page: c.page - 1 }))} />
                <Button label="Next" variant="secondary" size="sm" isDisabled={filters.page >= pagination.totalPages} onClick={() => setFilters((c) => ({ ...c, page: c.page + 1 }))} />
              </Stack>
            </Stack>
          )}
        </section>
      </Stack>

      <Dialog isOpen={Boolean(selectedLog)} onOpenChange={(open) => { if (!open) setSelectedLog(null); }} aria-label="Audit log details" width={800}>
        {selectedLog && (
          <Stack gap={3} padding={4}>
            <Text type="large">Audit log details</Text>
            <Grid columns={{ minWidth: 220, max: 2 }} gap={3} width="100%">
              <Field label="Timestamp">{formatDateTimeWithSeconds(selectedLog.timestamp)}</Field>
              <Field label="Action">
                <StatusBadge label={codeLabel(selectedLog.action)} variant={getActionVariant(selectedLog.action)} />
              </Field>
              <Field label="Status">
                <StatusBadge status={selectedLog.success ? 'SUCCESS' : 'FAILED'} label={selectedLog.success ? 'Success' : 'Failed'} />
              </Field>
              <Field label="Resource type">{selectedLog.resourceType ? codeLabel(selectedLog.resourceType) : '-'}</Field>
              <Field label="Resource ID"><Text type="code" maxLines={1} hasTruncateTooltip>{safeStr(selectedLog.resourceId)}</Text></Field>
              <Field label="User email">{safeStr(selectedLog.userEmail) || 'System'}</Field>
              <Field label="User role">{roleLabel(selectedLog.userRole)}</Field>
              <Field label="Organization ID"><Text type="code" maxLines={1} hasTruncateTooltip>{safeStr(selectedLog.orgId)}</Text></Field>
              <Field label="User ID"><Text type="code" maxLines={1} hasTruncateTooltip>{safeStr(selectedLog.userId)}</Text></Field>
              <Field label="IP address"><Text type="code" maxLines={1} hasTruncateTooltip>{safeStr(selectedLog.ipAddress)}</Text></Field>
              <Field label="User agent">{safeStr(selectedLog.userAgent)}</Field>
              {selectedLog.errorMessage && (
                <Field label="Error message">
                  <StatusBadge label={safeStr(selectedLog.errorMessage)} variant="error" />
                </Field>
              )}
            </Grid>

            {selectedLog.changes && (
              <>
                <Divider label="Changes" />
                <Grid columns={{ minWidth: 280, max: 2 }} gap={3} width="100%">
                  <Panel title="Before">
                    <pre className="console-code-scroll-caption">{JSON.stringify(selectedLog.changes.before ?? null, null, 2)}</pre>
                  </Panel>
                  <Panel title="After">
                    <pre className="console-code-scroll-caption">{JSON.stringify(selectedLog.changes.after ?? null, null, 2)}</pre>
                  </Panel>
                </Grid>
              </>
            )}

            {selectedLog.metadata && Object.keys(selectedLog.metadata).length > 0 && (
              <>
                <Divider label="Metadata" />
                <pre className="console-code-scroll-caption">{JSON.stringify(selectedLog.metadata, null, 2)}</pre>
              </>
            )}

            <Stack direction="horizontal" justify="end">
              <Button label="Close" variant="secondary" onClick={() => setSelectedLog(null)} />
            </Stack>
          </Stack>
        )}
      </Dialog>
    </PageTemplate>
  );
};
