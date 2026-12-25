import { useMemo, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Tab, TabList } from '@astryxdesign/core';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog';
import { RowTable } from '../../../components/common/RowTable';
import { StatPillRow } from '../../../components/common/StatPillRow';
import { StatePanel } from '../../../components/common/StatePanel';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { InlineHint } from '../../../components/common/InlineHint';
import { useNotify } from '../../../hooks/useNotify';
import {
  getScheduledIntegrations,
  deleteScheduledIntegration,
  bulkDeleteScheduledIntegrations,
  getIntegrations,
  updateScheduledIntegration,
  getScheduledIntegrationStats,
  retryScheduledIntegration,
  exportScheduledIntegrationsToCsv,
} from '../../../services/api';
import { createExportProgress } from '../../../utils/export-progress';
import type { ScheduledIntegration } from '../../../mocks/types';
import { formatDateTime } from '../../../utils/format';
import { cssVar } from '../../../design-system/utils';
import { Link } from 'react-router-dom';
import { buildUrlWithOrgId, useNavigateWithParams } from '../../../utils/navigation';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import relativeTime from 'dayjs/plugin/relativeTime';

// Without it a date is read loosely: 2030-13-45 would become a day in 2031.
dayjs.extend(customParseFormat);
dayjs.extend(relativeTime);

const PAGE_SIZES = ['10', '20', '50', '100'];
const DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

/** A typed "YYYY-MM-DD HH:mm" as a date, or null when it is not one. */
export function parseScheduleTime(text: string): dayjs.Dayjs | null {
  if (!DATE_TIME.test(text.trim())) return null;
  const parsed = dayjs(text.trim(), 'YYYY-MM-DD HH:mm', true);
  return parsed.isValid() ? parsed : null;
}

/** The rows a view shows: failures only, or everything except cancelled unless asked for, narrowed by the search text. */
export function visibleDeliveries(rows: ScheduledIntegration[], tab: 'all' | 'failures', statusFilter: string | undefined, search: string) {
  let result = rows;
  if (tab === 'failures') result = result.filter((row) => row.status === 'FAILED' || row.status === 'OVERDUE');
  else if (statusFilter !== 'CANCELLED') result = result.filter((row) => row.status !== 'CANCELLED');
  if (search) {
    const needle = search.toLowerCase();
    result = result.filter((row) =>
      [row.integrationName, row.eventType, row.targetUrl, row.status, row.originalEventId, row.errorMessage, row.id,
        row.payload ? JSON.stringify(row.payload) : '', row.recurringConfig ? JSON.stringify(row.recurringConfig) : '',
        row.cancellationInfo ? JSON.stringify(row.cancellationInfo) : '']
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(needle))
    );
  }
  return result;
}

// ─── helpers ───────────────────────────────────────────────────────────────

const getStatusLabel = (status: ScheduledIntegration['status']) =>
  status === 'SENT' ? 'Delivered' : status.charAt(0) + status.slice(1).toLowerCase();

const getStatusVariant = (status: ScheduledIntegration['status']) => {
  switch (status) {
    case 'SENT':
      return 'success' as const;
    case 'FAILED':
      return 'error' as const;
    case 'OVERDUE':
      return 'warning' as const;
    case 'PENDING':
      return 'warning' as const;
    default:
      return 'neutral' as const;
  }
};

const statusExplanation = (record: ScheduledIntegration): string => {
  switch (record.status) {
    case 'PENDING':
      return `Waiting to fire at ${formatDateTime(record.scheduledFor)}.`;
    case 'OVERDUE':
      return `Was scheduled for ${formatDateTime(record.scheduledFor)} but has not fired yet. The worker may be busy or restarting.`;
    case 'SENT':
      return `Delivered successfully${record.deliveredAt ? ` at ${formatDateTime(record.deliveredAt)}` : ''}.`;
    case 'FAILED':
      return `Delivery failed${record.attemptCount ? ` after ${record.attemptCount} attempt(s)` : ''}.${record.errorMessage ? '' : ' No error detail available.'}`;
    case 'CANCELLED':
      return `Manually cancelled${record.cancellationInfo ? ' due to appointment change.' : '.'}`;
    default:
      return 'Unknown status.';
  }
};

// ─── detail drawer ─────────────────────────────────────────────────────────

interface DetailDrawerProps {
  record: ScheduledIntegration | null;
  onClose: () => void;
  onRetry: (record: ScheduledIntegration) => void;
  onCancel: (record: ScheduledIntegration) => void;
  onEditTime: (record: ScheduledIntegration) => void;
  navigateTo: (path: string) => void;
}

const DetailDrawer = ({ record, onClose, onRetry, onCancel, onEditTime, navigateTo }: DetailDrawerProps) => {
  if (!record) return null;

  const canEdit = record.status === 'PENDING' || record.status === 'OVERDUE';
  const canRetry = record.status === 'FAILED';
  const field = (name: string, value: React.ReactNode) => (
    <Stack gap={1}>
      <Text type="supporting" color="secondary">{name}</Text>
      {typeof value === 'string' ? <Text>{value}</Text> : value}
    </Stack>
  );

  return (
    <Drawer label="Scheduled delivery" isOpen onOpenChange={(open) => { if (!open) onClose(); }} width={520}>
      <Stack gap={3} padding={4}>
        <Stack direction="horizontal" gap={2} align="center" justify="between" wrap="wrap">
          <Stack direction="horizontal" gap={2} align="center">
            <StatusBadge status={record.status} label={getStatusLabel(record.status)} variant={getStatusVariant(record.status)} size="small" />
            <Text weight="semibold">{record.integrationName || 'Scheduled Delivery'}</Text>
          </Stack>
          <Stack direction="horizontal" gap={2}>
            {canEdit && <Button label="Reschedule" variant="secondary" size="sm" onClick={() => onEditTime(record)} />}
            {canRetry && <Button label="Retry" variant="primary" size="sm" onClick={() => onRetry(record)} />}
            {canEdit && <Button label="Cancel delivery" variant="destructive" size="sm" onClick={() => onCancel(record)} />}
          </Stack>
        </Stack>

        <InlineHint tone={record.status === 'FAILED' ? 'error' : record.status === 'OVERDUE' ? 'warning' : record.status === 'SENT' ? 'success' : 'info'}>
          {statusExplanation(record)}
        </InlineHint>

        {record.errorMessage && (
          <Stack gap={1}>
            <Text type="supporting" color="secondary">Error</Text>
            <div className="scheduled-error-detail">{record.errorMessage}</div>
            {record.attemptCount !== undefined && record.attemptCount > 1 && <Text type="supporting" color="secondary">Failed after {record.attemptCount} attempt(s)</Text>}
          </Stack>
        )}

        {record.retryReason && (
          <Stack gap={1}>
            <Text type="supporting" color="secondary">Last retry reason</Text>
            <Text>{record.retryReason}</Text>
            {record.retriedAt && <Text type="supporting" color="secondary">Retried {dayjs(record.retriedAt).fromNow()}</Text>}
          </Stack>
        )}

        <Divider />

        <Stack gap={2}>
          {field('Scheduled for', `${formatDateTime(record.scheduledFor)} (${dayjs(record.scheduledFor).fromNow()})`)}
          {field('Event type', record.eventType)}
          {field('Target URL', <Text maxLines={2} hasTruncateTooltip>{record.targetUrl}</Text>)}
          {record.deliveredAt && field('Delivered at', formatDateTime(record.deliveredAt))}
          {field('Created', formatDateTime(record.createdAt))}
        </Stack>

        <Divider />

        <Stack gap={1} align="start">
          <Text type="supporting" color="secondary">Links</Text>
          {record.integrationConfigId && <Button label="View source integration" variant="ghost" size="sm" onClick={() => navigateTo(`/integrations/${record.integrationConfigId}`)} />}
          {record.originalEventId && <Button label={`Find original event (ID: ${record.originalEventId})`} variant="ghost" size="sm" onClick={() => navigateTo(`/logs?search=${record.originalEventId}`)} />}
          {record.deliveryLogId && <Button label="View delivery log" variant="ghost" size="sm" onClick={() => navigateTo(`/logs?search=${record.deliveryLogId}`)} />}
        </Stack>

        {record.cancellationInfo && (
          <>
            <Divider />
            <Stack gap={1}>
              <Text type="supporting" color="secondary">Cancellation info</Text>
              {record.cancellationInfo.entityId && <Text>Entity ID: {record.cancellationInfo.entityId}</Text>}
              {record.cancellationInfo.scheduledDateTime && <Text>Appointment time: {formatDateTime(record.cancellationInfo.scheduledDateTime)}</Text>}
            </Stack>
          </>
        )}

        {record.payload && (
          <>
            <Divider />
            <Stack gap={1}>
              <Text type="supporting" color="secondary">Payload</Text>
              <pre className="clamped-code-block console-mono-caption console-margin-none">{JSON.stringify(record.payload, null, 2)}</pre>
            </Stack>
          </>
        )}
      </Stack>
    </Drawer>
  );
};

// ─── main component ─────────────────────────────────────────────────────────

export const ScheduledIntegrationsRoute = () => {
  const colors = cssVar.legacy;
  const notify = useNotify();
  const navigate = useNavigateWithParams();
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<string | undefined>(undefined);
  const [integrationFilter, setIntegrationFilter] = useState<string>();
  const [eventTypeFilter, setEventTypeFilter] = useState<string>();
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [exportLoading, setExportLoading] = useState(false);
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [activeTab, setActiveTab] = useState<'all' | 'failures'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [reschedule, setReschedule] = useState<{ id: string; when: dayjs.Dayjs } | null>(null);

  const [drawerRecord, setDrawerRecord] = useState<ScheduledIntegration | null>(null);
  const [cancelTarget, setCancelTarget] = useState<ScheduledIntegration | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [retryTarget, setRetryTarget] = useState<ScheduledIntegration | null>(null);
  const [retryReason, setRetryReason] = useState('');

  const {
    data: scheduledIntegrations = [],
    refetch: refetchScheduled,
    isFetching: scheduledFetching,
  } = useQuery<ScheduledIntegration[]>({
    queryKey: ['scheduled-integrations', statusFilter, integrationFilter, eventTypeFilter],
    queryFn: () => getScheduledIntegrations({ status: statusFilter, integrationConfigId: integrationFilter, eventType: eventTypeFilter, limit: 500 }),
    staleTime: 30_000,
  });

  const { data: stats = { total: 0, pending: 0, overdue: 0, sent: 0, failed: 0, cancelled: 0 } } = useQuery({
    queryKey: ['scheduled-integrations-stats', integrationFilter, eventTypeFilter],
    queryFn: () => getScheduledIntegrationStats({ integrationConfigId: integrationFilter, eventType: eventTypeFilter }),
    staleTime: 30_000,
  });

  const { data: integrations = [] } = useQuery({
    queryKey: ['integrations'],
    queryFn: () => getIntegrations(),
    staleTime: 60_000,
  });

  const retryMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => retryScheduledIntegration(id, reason),
    onSuccess: () => {
      notify.success('Queued for retry — will fire in ~30 seconds');
      void queryClient.invalidateQueries({ queryKey: ['scheduled-integrations'] });
      void queryClient.invalidateQueries({ queryKey: ['scheduled-integrations-stats'] });
      setRetryTarget(null);
      setRetryReason('');
      setDrawerRecord(null);
    },
    onError: (err: unknown) => notify.error(err instanceof Error ? err.message : 'Failed to retry'),
  });

  const filtered = useMemo(() => visibleDeliveries(scheduledIntegrations, activeTab, statusFilter, search), [scheduledIntegrations, search, statusFilter, activeTab]);
  const failureCount = useMemo(() => scheduledIntegrations.filter((sw) => sw.status === 'FAILED' || sw.status === 'OVERDUE').length, [scheduledIntegrations]);
  const eventTypes = useMemo(() => Array.from(new Set(scheduledIntegrations.map((sw) => sw.eventType))).sort(), [scheduledIntegrations]);

  const lastPage = Math.max(1, Math.ceil(filtered.length / pageSize));
  const shown = filtered.slice((Math.min(page, lastPage) - 1) * pageSize, Math.min(page, lastPage) * pageSize);
  const reset = () => setPage(1);

  const startEdit = (record: ScheduledIntegration) => {
    setEditingRowId(record.id);
    setEditingText(dayjs(record.scheduledFor).format('YYYY-MM-DD HH:mm'));
  };
  const stopEdit = () => {
    setEditingRowId(null);
    setEditingText('');
  };

  const askReschedule = (recordId: string) => {
    const when = parseScheduleTime(editingText);
    if (!when) {
      notify.error('Please enter a valid date and time as YYYY-MM-DD HH:mm');
      return;
    }
    setReschedule({ id: recordId, when });
  };

  const confirmReschedule = async () => {
    if (!reschedule) return;
    try {
      await updateScheduledIntegration(reschedule.id, { scheduledFor: reschedule.when.second(0).millisecond(0).toISOString() });
      notify.success('Scheduled time updated');
      setReschedule(null);
      stopEdit();
      void refetchScheduled();
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Failed to update');
    }
  };

  const handleCancelConfirm = async () => {
    if (!cancelTarget) return;
    try {
      await deleteScheduledIntegration(cancelTarget.id, cancelReason.trim() || undefined);
      notify.success('Scheduled event cancelled');
      setCancelTarget(null);
      setCancelReason('');
      setDrawerRecord(null);
      void refetchScheduled();
      void queryClient.invalidateQueries({ queryKey: ['scheduled-integrations-stats'] });
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Failed to cancel');
    }
  };

  const handleRetryConfirm = () => {
    if (!retryTarget || retryReason.trim().length < 3) return;
    retryMutation.mutate({ id: retryTarget.id, reason: retryReason.trim() });
  };

  const handleBulkDelete = async () => {
    try {
      const result = await bulkDeleteScheduledIntegrations(selectedIds);
      notify.success(`Cancelled ${result.deletedCount} event(s)`);
      if (result.failedIds.length > 0) notify.warning(`Failed to cancel ${result.failedIds.length} event(s)`);
      setSelectedIds([]);
      setBulkOpen(false);
      void refetchScheduled();
      void queryClient.invalidateQueries({ queryKey: ['scheduled-integrations-stats'] });
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Failed to cancel events');
    }
  };

  const handleExportCsv = async () => {
    if (exportLoading) return;
    setExportLoading(true);
    try {
      const { onProgress, finish } = createExportProgress(notify.progress, 'Export CSV');
      await exportScheduledIntegrationsToCsv(
        { status: statusFilter || undefined, integrationConfigId: integrationFilter || undefined, eventType: eventTypeFilter || undefined },
        { onProgress }
      );
      finish('Export complete');
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Export failed');
    } finally {
      setExportLoading(false);
    }
  };

  const toggle = (id: string, checked: boolean) => setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((key) => key !== id)));
  const allShownSelected = shown.length > 0 && shown.every((row) => selectedIds.includes(row.id));
  const retryTooShort = retryReason.trim().length > 0 && retryReason.trim().length < 3;
  const rescheduleDiffMs = reschedule ? reschedule.when.valueOf() - Date.now() : 0;
  const resultsEmpty = shown.length === 0 && !scheduledFetching;

  return (
    <PageTemplate
      className="scheduled-deliveries-template"
      title="Delayed deliveries"
      description={`Messages waiting for their send time. ${filtered.length} shown${failureCount > 0 ? `, ${failureCount} need attention` : ''}.`}
      compact
      actions={
        <Stack direction="horizontal" gap={2}>
          <Button label="Export" variant="secondary" size="sm" isLoading={exportLoading} isDisabled={scheduledFetching} onClick={() => void handleExportCsv()} />
          <Button label="Refresh" variant="secondary" size="sm" isLoading={scheduledFetching} onClick={() => void refetchScheduled()} />
        </Stack>
      }
    >
      {scheduledFetching ? (
        <StatePanel glyph="connecting" tone="busy" title="Loading scheduled deliveries" size="compact" />
      ) : (
        <StatPillRow
          activeFilter={statusFilter}
          onFilterChange={(filter) => {
            setActiveTab('all');
            setStatusFilter(filter && filter !== statusFilter ? filter : undefined);
            reset();
          }}
          items={[
            { title: 'Total', value: stats.total, tone: cssVar.text.secondary, filterValue: null },
            { title: 'Pending', value: stats.pending, tone: colors.info[600], filterValue: 'PENDING' },
            { title: 'Overdue', value: stats.overdue, tone: colors.warning[600], filterValue: 'OVERDUE' },
            { title: 'Sent', value: stats.sent, tone: colors.success[600], filterValue: 'SENT' },
            { title: 'Failed', value: stats.failed, tone: colors.error[600], filterValue: 'FAILED' },
            { title: 'Cancelled', value: stats.cancelled, tone: colors.warning[600], filterValue: 'CANCELLED' },
          ]}
        />
      )}

      <Card className="scheduled-panel scheduled-panel--spaced" padding={3}>
        <Stack direction="horizontal" gap={2} align="end" wrap="wrap">
          <Selector label="Filter scheduled deliveries by status" isLabelHidden placeholder="Status" hasClear value={statusFilter ?? null} onChange={(value) => { setActiveTab('all'); setStatusFilter(value ?? undefined); reset(); }} options={[{ value: 'PENDING', label: 'Pending' }, { value: 'OVERDUE', label: 'Overdue' }, { value: 'SENT', label: 'Sent' }, { value: 'FAILED', label: 'Failed' }, { value: 'CANCELLED', label: 'Cancelled' }]} />
          <Selector label="Filter scheduled deliveries by integration" isLabelHidden placeholder="Integration" hasClear value={integrationFilter ?? null} onChange={(value) => { setIntegrationFilter(value ?? undefined); reset(); }} options={integrations.map((w) => ({ value: w.id, label: w.name }))} />
          <Selector label="Filter scheduled deliveries by event type" isLabelHidden placeholder="Event type" hasClear value={eventTypeFilter ?? null} onChange={(value) => { setEventTypeFilter(value ?? undefined); reset(); }} options={eventTypes.map((et) => ({ value: et, label: et }))} />
          <TextInput label="Search deliveries" isLabelHidden type="search" placeholder="Search name, event, URL, payload, error, ID…" hasClear value={search} onChange={(value) => { setSearch(value); reset(); }} />
        </Stack>
      </Card>

      {selectedIds.length > 0 && (
        <Card className="scheduled-panel scheduled-panel--spaced scheduled-selection-panel" padding={3}>
          <Stack direction="horizontal" gap={2} align="center" justify="between" wrap="wrap">
            <Stack direction="horizontal" gap={2} align="center">
              <Text weight="semibold">{selectedIds.length} selected</Text>
              <Button label="Clear" variant="secondary" size="sm" onClick={() => setSelectedIds([])} />
            </Stack>
            <Button label="Bulk cancel" variant="destructive" onClick={() => setBulkOpen(true)} />
          </Stack>
        </Card>
      )}

      <TabList
        role="tablist"
        aria-label="Scheduled delivery views"
        value={activeTab}
        onChange={(value) => { setActiveTab(value as 'all' | 'failures'); setStatusFilter(undefined); reset(); }}
        size="sm"
        hasDivider
      >
        <Tab id="scheduled-deliveries-all-tab" value="all" label="All deliveries" panelId="scheduled-delivery-results-panel" />
        <Tab id="scheduled-deliveries-failures-tab" value="failures" label={failureCount > 0 ? `Failures and overdue (${failureCount})` : 'Failures and overdue'} panelId="scheduled-delivery-results-panel" />
      </TabList>

      <div id="scheduled-delivery-results-panel" role="tabpanel" aria-labelledby={activeTab === 'all' ? 'scheduled-deliveries-all-tab' : 'scheduled-deliveries-failures-tab'} tabIndex={0}>
        {resultsEmpty ? (
          activeTab === 'failures' ? (
            <StatePanel size="compact" glyph="searching" title="No failed or overdue deliveries — all clear." />
          ) : (
            <StatePanel size="compact" glyph="searching" title="No scheduled deliveries match" description="Change or clear a filter to see more." />
          )
        ) : (
          <Stack gap={2}>
            <RowTable<ScheduledIntegration>
              label="Scheduled deliveries"
              rows={shown}
              rowKey={(row) => row.id}
              columns={[
                { key: 'select', header: 'Select', headerContent: <CheckboxInput isLabelHidden label={`Select all ${shown.length} shown`} value={allShownSelected} onChange={(checked) => setSelectedIds((prev) => (checked ? Array.from(new Set([...prev, ...shown.map((row) => row.id)])) : prev.filter((id) => !shown.some((row) => row.id === id))))} />, width: '2.5rem', render: (row) => <CheckboxInput label={`Select delivery ${row.id}`} isLabelHidden value={selectedIds.includes(row.id)} onChange={(checked) => toggle(row.id, checked)} /> },
                {
                  key: 'scheduledFor',
                  header: 'Scheduled for',
                  width: '9rem',
                  render: (row) => {
                    if (editingRowId === row.id) {
                      const bad = editingText !== '' && !parseScheduleTime(editingText);
                      return (
                        <Stack gap={1}>
                          <TextInput label="New time" isLabelHidden placeholder="YYYY-MM-DD HH:mm" value={editingText} status={bad ? { type: 'error', message: 'Use YYYY-MM-DD HH:mm' } : undefined} onChange={setEditingText} />
                          <Stack direction="horizontal" gap={1}>
                            <Button label="Save" variant="primary" size="sm" onClick={() => askReschedule(row.id)} />
                            <Button label="Discard" variant="secondary" size="sm" onClick={stopEdit} />
                          </Stack>
                        </Stack>
                      );
                    }
                    return (
                      <Stack gap={0}>
                        <Text>{formatDateTime(row.scheduledFor)}</Text>
                        <Text type="supporting" color="secondary">{dayjs(row.scheduledFor).fromNow()}</Text>
                      </Stack>
                    );
                  },
                },
                { key: 'integration', header: 'Integration', width: 'minmax(0, 1.6fr)', render: (row) => <Link to={buildUrlWithOrgId(`/integrations/${row.integrationConfigId}`)}><Text as="span" color="accent" weight="semibold">{row.integrationName}</Text></Link> },
                { key: 'eventType', header: 'Event type', render: (row) => <Text>{row.eventType}</Text> },
                {
                  key: 'status',
                  header: 'Status',
                  render: (row) => (
                    <Stack gap={1}>
                      <StatusBadge status={row.status} label={getStatusLabel(row.status)} variant={getStatusVariant(row.status)} size="small" />
                      {row.errorMessage && <Text type="supporting" color="secondary" maxLines={2} hasTruncateTooltip>{row.errorMessage}</Text>}
                    </Stack>
                  ),
                },
                {
                  key: 'actions',
                  header: 'Actions',
                  width: '16rem',
                  render: (row) => (
                    <Stack direction="horizontal" gap={1} wrap="wrap">
                      <Button label="Details" variant="secondary" size="sm" aria-label={`Details for ${row.integrationName}`} onClick={() => setDrawerRecord(row)} />
                      {row.status === 'FAILED' && <Button label="Retry" variant="secondary" size="sm" onClick={() => { setRetryTarget(row); setRetryReason(''); }} />}
                      {(row.status === 'PENDING' || row.status === 'OVERDUE') && <Button label="Reschedule" variant="secondary" size="sm" aria-label={`Reschedule ${row.integrationName}`} onClick={() => startEdit(row)} />}
                      {(row.status === 'PENDING' || row.status === 'OVERDUE') && <Button label="Cancel" variant="ghost" size="sm" onClick={() => { setCancelTarget(row); setCancelReason(''); }} />}
                    </Stack>
                  ),
                },
              ]}
            />
            <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap" className="list-pager">
              <Text color="secondary">{`Page ${Math.min(page, lastPage)} of ${lastPage} · ${filtered.length} deliveries`}</Text>
              <Stack direction="horizontal" gap={2} align="end">
                <Selector label="Rows per page" isLabelHidden value={String(pageSize)} hasClear={false} options={PAGE_SIZES.map((size) => ({ value: size, label: `${size} per page` }))} onChange={(value) => { setPageSize(Number(value ?? 20)); reset(); }} />
                <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
                <Button label="Next" variant="secondary" size="sm" isDisabled={page >= lastPage} onClick={() => setPage(page + 1)} />
              </Stack>
            </Stack>
          </Stack>
        )}
      </div>

      <DetailDrawer
        record={drawerRecord}
        onClose={() => setDrawerRecord(null)}
        onRetry={(r) => { setDrawerRecord(null); setRetryTarget(r); setRetryReason(''); }}
        onCancel={(r) => { setDrawerRecord(null); setCancelTarget(r); setCancelReason(''); }}
        onEditTime={(r) => { setDrawerRecord(null); startEdit(r); }}
        navigateTo={navigate}
      />

      <ConfirmDialog
        isOpen={reschedule !== null}
        onClose={() => setReschedule(null)}
        title="Confirm reschedule"
        description={reschedule ? `New time: ${reschedule.when.format('YYYY-MM-DD HH:mm')}. Fires ${rescheduleDiffMs < 0 ? 'in the past (will be OVERDUE immediately)' : `in ${reschedule.when.fromNow(true)}`}.` : ''}
        actionLabel="Reschedule"
        onConfirm={confirmReschedule}
      />

      <ConfirmDialog
        isOpen={bulkOpen}
        onClose={() => setBulkOpen(false)}
        title="Bulk cancel scheduled events"
        description={`Cancel ${selectedIds.length} scheduled event(s)? This cannot be undone.`}
        actionLabel="Cancel events"
        destructive
        onConfirm={handleBulkDelete}
      />

      <Dialog isOpen={cancelTarget !== null} onOpenChange={(open) => { if (!open) { setCancelTarget(null); setCancelReason(''); } }} aria-label="Cancel scheduled delivery" purpose="form" width={480}>
        {cancelTarget && (
          <Stack gap={3} padding={4}>
            <Text type="large">Cancel scheduled delivery</Text>
            <Text>{`Cancel ${cancelTarget.integrationName} scheduled for ${formatDateTime(cancelTarget.scheduledFor)}?`}</Text>
            <TextArea label="Reason" isOptional placeholder="e.g. Customer cancelled the order, duplicate delivery…" value={cancelReason} maxLength={300} onChange={setCancelReason} />
            <Stack direction="horizontal" gap={2} justify="end">
              <Button label="Keep scheduled" variant="secondary" onClick={() => { setCancelTarget(null); setCancelReason(''); }} />
              <Button label="Cancel delivery" variant="destructive" onClick={() => void handleCancelConfirm()} />
            </Stack>
          </Stack>
        )}
      </Dialog>

      <Dialog isOpen={retryTarget !== null} onOpenChange={(open) => { if (!open) { setRetryTarget(null); setRetryReason(''); } }} aria-label="Retry failed delivery" purpose="form" width={480}>
        {retryTarget && (
          <Stack gap={3} padding={4}>
            <Text type="large">Retry failed delivery</Text>
            <InlineHint>The delivery will be rescheduled to fire in about 30 seconds.</InlineHint>
            {retryTarget.errorMessage && <Banner status="error" title="Previous error" description={retryTarget.errorMessage} />}
            <TextArea label="Reason" isRequired placeholder="e.g. Upstream API recovered, retrying after fix…" value={retryReason} maxLength={300} status={retryTooShort ? { type: 'error', message: 'At least 3 characters required' } : undefined} onChange={setRetryReason} />
            <Stack direction="horizontal" gap={2} justify="end">
              <Button label="Cancel" variant="secondary" onClick={() => { setRetryTarget(null); setRetryReason(''); }} />
              <Button label="Retry now" variant="primary" isDisabled={retryReason.trim().length < 3} isLoading={retryMutation.isPending} onClick={handleRetryConfirm} />
            </Stack>
          </Stack>
        )}
      </Dialog>
    </PageTemplate>
  );
};
