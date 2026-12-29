import { useEffect, useMemo, useState } from 'react';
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
import { usePermissions } from '../../../hooks/usePermissions';
import {
  getScheduledIntegrations,
  deleteScheduledIntegration,
  bulkDeleteScheduledIntegrations,
  getIntegrations,
  updateScheduledIntegration,
  getScheduledIntegrationStats,
  retryScheduledIntegration,
  getScheduledRetryEligibility,
  exportScheduledIntegrationsToCsv,
} from '../../../services/api';
import { createExportProgress } from '../../../utils/export-progress';
import type { ScheduledIntegration } from '../../../mocks/types';
import { formatDateTime } from '../../../utils/format';
import { cssVar } from '../../../design-system/utils';
import { Link } from 'react-router-dom';
import { buildUrlWithOrgId, useNavigateWithParams } from '../../../utils/navigation';
import { useObjectLink } from '../../../utils/object-links';
import { ReplayVerdict } from '../../logs/components/ReplayVerdict';
import { sendBlockedBecause } from '../../logs/utils/replayEligibility';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import relativeTime from 'dayjs/plugin/relativeTime';

// Without it a date is read loosely: 2030-13-45 would become a day in 2031.
dayjs.extend(customParseFormat);
dayjs.extend(relativeTime);

const PAGE_SIZES = ['10', '20', '50', '100'];
const LIST_LIMIT = 500;
const PERIODS = [
  { value: '2', label: 'Finished: last 2 days' },
  { value: '7', label: 'Finished: last 7 days' },
  { value: '30', label: 'Finished: last 30 days' },
  { value: '365', label: 'Finished: last 12 months' },
];
const DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

/** A typed "YYYY-MM-DD HH:mm" as a date, or null when it is not one. */
export function parseScheduleTime(text: string): dayjs.Dayjs | null {
  if (!DATE_TIME.test(text.trim())) return null;
  const parsed = dayjs(text.trim(), 'YYYY-MM-DD HH:mm', true);
  return parsed.isValid() ? parsed : null;
}

/** Still waiting, so its time can be changed and it can be cancelled. */
const isWaiting = (row: ScheduledIntegration) => row.status === 'PENDING' || row.status === 'OVERDUE';
const isSeries = (row: ScheduledIntegration) => Boolean(row.recurringConfig);
const nameOf = (row: ScheduledIntegration) => `${row.integrationName || 'Delivery'} (${row.eventType}), ${formatDateTime(row.scheduledFor)}`;

/** What cancelling these rows does, with their names. */
export function cancelSummary(rows: ScheduledIntegration[]): string {
  const NAMED = 8;
  const names = rows.slice(0, NAMED).map(nameOf).join('; ');
  const more = rows.length > NAMED ? `; and ${rows.length - NAMED} more` : '';
  const series = rows.filter(isSeries).length;
  const seriesNote = series === 0 ? '' : series === 1
    ? ' One of them repeats: its later deliveries are not sent either.'
    : ` ${series} of them repeat: their later deliveries are not sent either.`;
  return `These messages will not be sent: ${names}${more}.${seriesNote} This cannot be undone.`;
}

/** The rows a view shows: everything, or failures only, narrowed by the search text. */
export function visibleDeliveries(rows: ScheduledIntegration[], tab: 'all' | 'failures', search: string) {
  let result = rows;
  if (tab === 'failures') result = result.filter((row) => row.status === 'FAILED' || row.status === 'OVERDUE');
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
      return `Cancelled${record.cancellationInfo ? ' because the appointment changed' : ''}.${record.cancelReason ? ` Reason: ${record.cancelReason}.` : ''}`;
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
  mayEdit: boolean;
  mayRetry: boolean;
  mayCancel: boolean;
}

const DetailDrawer = ({ record, onClose, onRetry, onCancel, onEditTime, navigateTo, mayEdit, mayRetry, mayCancel }: DetailDrawerProps) => {
  const objectLink = useObjectLink();
  if (!record) return null;

  const canEdit = mayEdit && isWaiting(record);
  const canCancel = mayCancel && isWaiting(record);
  const canRetry = mayRetry && record.status === 'FAILED';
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
            {canCancel && <Button label="Cancel delivery" variant="destructive" size="sm" onClick={() => onCancel(record)} />}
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
          {field('Event type', <Text type="code" maxLines={1} hasTruncateTooltip>{record.eventType}</Text>)}
          {field('Target URL', <Text type="code" maxLines={1} hasTruncateTooltip>{record.targetUrl}</Text>)}
          {record.deliveredAt && field('Delivered at', formatDateTime(record.deliveredAt))}
          {field('Created', formatDateTime(record.createdAt))}
        </Stack>

        <Divider />

        <Stack gap={1} align="start">
          <Text type="supporting" color="secondary">Links</Text>
          {record.integrationConfigId && <Button label="View source integration" variant="ghost" size="sm" onClick={() => navigateTo(`/integrations/${record.integrationConfigId}`)} />}
          {record.originalEventId && <Button label={`Find original event (ID: ${record.originalEventId})`} variant="ghost" size="sm" onClick={() => navigateTo(objectLink({ type: 'event', eventId: record.originalEventId }))} />}
          {record.deliveryLogId && <Button label="View delivery log" variant="ghost" size="sm" onClick={() => navigateTo(objectLink({ type: 'delivery', id: record.deliveryLogId!, mode: 'full' }))} />}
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
  const objectLink = useObjectLink();
  const { createScheduledJob, editScheduledJob, deleteScheduledJob } = usePermissions();
  // The server asks for scheduled:create to send again, scheduled:edit to move and scheduled:delete to cancel.
  const mayRetry = createScheduledJob();
  const mayEdit = editScheduledJob();
  const mayCancel = deleteScheduledJob();

  const [statusFilter, setStatusFilter] = useState<string | undefined>(undefined);
  const [integrationFilter, setIntegrationFilter] = useState<string>();
  const [eventTypeFilter, setEventTypeFilter] = useState<string>();
  const [search, setSearch] = useState('');
  const [period, setPeriod] = useState('2');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [exportLoading, setExportLoading] = useState(false);
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [activeTab, setActiveTab] = useState<'all' | 'failures'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [reschedule, setReschedule] = useState<{ row: ScheduledIntegration; when: dayjs.Dayjs } | null>(null);

  const [drawerRecord, setDrawerRecord] = useState<ScheduledIntegration | null>(null);
  const [cancelTarget, setCancelTarget] = useState<ScheduledIntegration | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [retryTarget, setRetryTarget] = useState<ScheduledIntegration | null>(null);
  const [retryReason, setRetryReason] = useState('');
  const [confirmedTarget, setConfirmedTarget] = useState(false);

  const {
    data: scheduledIntegrations = [],
    refetch: refetchScheduled,
    isFetching: scheduledFetching,
    isError: scheduledFailed,
    error: scheduledError,
    isSuccess: scheduledLoaded,
  } = useQuery<ScheduledIntegration[]>({
    queryKey: ['scheduled-integrations', statusFilter, integrationFilter, eventTypeFilter, period],
    queryFn: () => getScheduledIntegrations({ status: statusFilter, integrationConfigId: integrationFilter, eventType: eventTypeFilter, limit: LIST_LIMIT, terminalWindowDays: Number(period) }),
    staleTime: 30_000,
  });

  const { data: stats, isError: statsFailed, refetch: refetchStats } = useQuery({
    queryKey: ['scheduled-integrations-stats', integrationFilter, eventTypeFilter, period],
    queryFn: () => getScheduledIntegrationStats({ integrationConfigId: integrationFilter, eventType: eventTypeFilter, terminalWindowDays: Number(period) }),
    staleTime: 30_000,
  });

  const { data: integrations = [] } = useQuery({
    queryKey: ['integrations'],
    queryFn: () => getIntegrations(),
    staleTime: 60_000,
  });

  const retryMutation = useMutation({
    mutationFn: ({ id, reason, confirmChangedTarget }: { id: string; reason: string; confirmChangedTarget: boolean }) =>
      retryScheduledIntegration(id, reason, { confirmChangedTarget }),
    onSuccess: () => {
      notify.success('Queued. It is sent in about 30 seconds. Refresh the list to see the result.');
      void queryClient.invalidateQueries({ queryKey: ['scheduled-integrations'] });
      void queryClient.invalidateQueries({ queryKey: ['scheduled-integrations-stats'] });
      setRetryTarget(null);
      setRetryReason('');
      setDrawerRecord(null);
    },
    onError: (err: unknown) => {
      notify.error(`Could not queue the retry: ${err instanceof Error ? err.message : 'no answer from the server'}`);
      // The server decided on what it knows now, so show that.
      void retryCheck.refetch();
      void refetchScheduled();
    },
  });

  // Read only: the server's answer to "may this be sent again?", asked afresh each time the dialog opens.
  const retryCheck = useQuery({
    queryKey: ['scheduled-retry-eligibility', retryTarget?.id],
    queryFn: () => getScheduledRetryEligibility(retryTarget!.id),
    enabled: Boolean(retryTarget),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  const retryBlocked = retryCheck.isFetching || retryCheck.isError ||
    sendBlockedBecause(retryCheck.data, { confirmedChangedTarget: confirmedTarget }) !== null;

  const filtered = useMemo(() => visibleDeliveries(scheduledIntegrations, activeTab, search), [scheduledIntegrations, search, activeTab]);
  const failureCount = useMemo(() => scheduledIntegrations.filter((sw) => sw.status === 'FAILED' || sw.status === 'OVERDUE').length, [scheduledIntegrations]);
  const eventTypes = useMemo(() => Array.from(new Set(scheduledIntegrations.map((sw) => sw.eventType))).sort(), [scheduledIntegrations]);

  const lastPage = Math.max(1, Math.ceil(filtered.length / pageSize));
  const shown = filtered.slice((Math.min(page, lastPage) - 1) * pageSize, Math.min(page, lastPage) * pageSize);
  const reset = () => setPage(1);
  // Only rows on screen that can still be cancelled, whatever was ticked before the list changed.
  const selectable = mayCancel ? shown.filter(isWaiting) : [];
  const selectedRows = selectable.filter((row) => selectedIds.includes(row.id));

  // A tick belongs to the list it was made in: cancelling cannot be undone, so nothing out of sight stays ticked.
  useEffect(() => {
    setSelectedIds([]);
    setBulkOpen(false);
  }, [statusFilter, integrationFilter, eventTypeFilter, search, activeTab, page, pageSize, period]);

  const closeRetry = () => {
    setRetryTarget(null);
    setRetryReason('');
    setConfirmedTarget(false);
  };
  const openRetry = (record: ScheduledIntegration) => {
    setRetryTarget(record);
    setRetryReason('');
    setConfirmedTarget(false);
  };
  const refreshAll = () => {
    void refetchScheduled();
    void refetchStats();
  };

  const startEdit = (record: ScheduledIntegration) => {
    setEditingRowId(record.id);
    setEditingText(dayjs(record.scheduledFor).format('YYYY-MM-DD HH:mm'));
  };
  const stopEdit = () => {
    setEditingRowId(null);
    setEditingText('');
  };

  const askReschedule = (row: ScheduledIntegration) => {
    const when = parseScheduleTime(editingText);
    if (!when) {
      notify.error('Please enter a valid date and time as YYYY-MM-DD HH:mm');
      return;
    }
    setReschedule({ row, when });
  };

  const confirmReschedule = async () => {
    if (!reschedule) return;
    try {
      await updateScheduledIntegration(reschedule.row.id, { scheduledFor: reschedule.when.second(0).millisecond(0).toISOString() });
      notify.success(reschedule.when.valueOf() <= Date.now() ? 'Moved to now. It is sent next.' : 'Send time changed');
      stopEdit();
    } catch (error) {
      notify.error(`The time was not changed: ${error instanceof Error ? error.message : 'no answer from the server'}`);
    }
    setReschedule(null);
    refreshAll();
  };

  const handleCancelConfirm = async () => {
    if (!cancelTarget) return;
    try {
      await deleteScheduledIntegration(cancelTarget.id, cancelReason.trim() || undefined);
      notify.success(isSeries(cancelTarget) ? 'Cancelled. The later deliveries of this series are not sent either.' : 'Delivery cancelled');
      setCancelTarget(null);
      setCancelReason('');
      setDrawerRecord(null);
      void refetchScheduled();
      void queryClient.invalidateQueries({ queryKey: ['scheduled-integrations-stats'] });
    } catch (error) {
      notify.error(`Could not cancel it: ${error instanceof Error ? error.message : 'no answer from the server'}`);
      refreshAll();
    }
  };

  const handleRetryConfirm = () => {
    if (!retryTarget || retryReason.trim().length < 3 || retryBlocked || retryMutation.isPending) return;
    retryMutation.mutate({ id: retryTarget.id, reason: retryReason.trim(), confirmChangedTarget: confirmedTarget });
  };

  const handleBulkDelete = async () => {
    try {
      const result = await bulkDeleteScheduledIntegrations(selectedRows.map((row) => row.id));
      if (result.deletedCount > 0) notify.success(`Cancelled ${result.deletedCount} ${result.deletedCount === 1 ? 'delivery' : 'deliveries'}`);
      if (result.failedIds.length > 0) notify.warning(`${result.failedIds.length} not cancelled: already being sent, sent or cancelled. Check their status in the list.`);
      setSelectedIds([]);
      setBulkOpen(false);
      void refetchScheduled();
      void queryClient.invalidateQueries({ queryKey: ['scheduled-integrations-stats'] });
    } catch (error) {
      setBulkOpen(false);
      notify.error(`Could not cancel them: ${error instanceof Error ? error.message : 'no answer from the server'}. Check their status in the list.`);
      refreshAll();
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
  const allShownSelected = selectable.length > 0 && selectedRows.length === selectable.length;
  const retryTooShort = retryReason.trim().length > 0 && retryReason.trim().length < 3;
  const sendsNow = Boolean(reschedule && reschedule.when.valueOf() <= Date.now());
  const resultsEmpty = shown.length === 0 && !scheduledFetching;

  return (
    <PageTemplate
      className="scheduled-deliveries-template"
      title="Delayed deliveries"
      description={`Messages waiting for their send time.${scheduledLoaded ? ` ${filtered.length} shown${failureCount > 0 ? `, ${failureCount} need attention` : ''}.` : ''}`}
      compact
      actions={
        <Stack direction="horizontal" gap={2}>
          <Button label="Export" variant="secondary" size="sm" isLoading={exportLoading} isDisabled={scheduledFetching} onClick={() => void handleExportCsv()} />
          <Button label="Refresh" variant="secondary" size="sm" isLoading={scheduledFetching} onClick={refreshAll} />
        </Stack>
      }
    >
      {scheduledFetching ? (
        <StatePanel glyph="connecting" tone="busy" title="Loading scheduled deliveries" size="compact" />
      ) : statsFailed || !stats ? (
        scheduledFailed || !statsFailed ? null : (
          <Banner status="warning" title="The counts could not be loaded" description="The list below is not affected." endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refetchStats()} />} />
        )
      ) : (
        <>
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
          <Text type="supporting" color="secondary" display="block">
            Waiting deliveries are always included in these totals, so there is no single time window for a trend.
          </Text>
        </>
      )}

      <Card className="scheduled-panel scheduled-panel--spaced" padding={3}>
        <Stack direction="horizontal" gap={2} align="end" wrap="wrap">
          <Selector label="Filter scheduled deliveries by status" isLabelHidden placeholder="Status" hasClear value={statusFilter ?? null} onChange={(value) => { setActiveTab('all'); setStatusFilter(value ?? undefined); reset(); }} options={[{ value: 'PENDING', label: 'Pending' }, { value: 'OVERDUE', label: 'Overdue' }, { value: 'SENT', label: 'Sent' }, { value: 'FAILED', label: 'Failed' }, { value: 'CANCELLED', label: 'Cancelled' }]} />
          <Selector label="Filter scheduled deliveries by integration" isLabelHidden placeholder="Integration" hasClear value={integrationFilter ?? null} onChange={(value) => { setIntegrationFilter(value ?? undefined); reset(); }} options={integrations.map((w) => ({ value: w.id, label: w.name }))} />
          <Selector label="Filter scheduled deliveries by event type" isLabelHidden placeholder="Event type" hasClear value={eventTypeFilter ?? null} onChange={(value) => { setEventTypeFilter(value ?? undefined); reset(); }} options={eventTypes.map((et) => ({ value: et, label: et }))} />
          <Selector label="How far back to show finished deliveries" isLabelHidden hasClear={false} value={period} onChange={(value) => { setPeriod(value ?? '2'); reset(); }} options={PERIODS} />
          <TextInput label="Search deliveries" isLabelHidden type="search" placeholder="Search name, event, URL, payload, error, ID…" hasClear value={search} onChange={(value) => { setSearch(value); reset(); }} />
        </Stack>
        <Text type="supporting" color="secondary">
          Deliveries that are still waiting are always listed. Finished ones (sent, failed or cancelled) are listed only if they were due in the period you choose.
          {scheduledIntegrations.length >= LIST_LIMIT ? ` Only the ${LIST_LIMIT} oldest are listed. Choose a status, an integration or a shorter period to see the others.` : ''}
        </Text>
      </Card>

      {selectedRows.length > 0 && (
        <Card className="scheduled-panel scheduled-panel--spaced scheduled-selection-panel" padding={3}>
          <Stack direction="horizontal" gap={2} align="center" justify="between" wrap="wrap">
            <Stack direction="horizontal" gap={2} align="center">
              <Text weight="semibold">{selectedRows.length} selected</Text>
              <Button label="Clear" variant="secondary" size="sm" onClick={() => setSelectedIds([])} />
            </Stack>
            <Button label={`Cancel ${selectedRows.length} ${selectedRows.length === 1 ? 'delivery' : 'deliveries'}`} variant="destructive" onClick={() => setBulkOpen(true)} />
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
        {scheduledFailed && !scheduledFetching ? (
          <StatePanel
            size="compact"
            title="The delayed deliveries could not be loaded"
            description={`This does not mean there are none. ${scheduledError instanceof Error ? scheduledError.message : ''}`}
            actions={<Button label="Try again" variant="secondary" onClick={refreshAll} />}
          />
        ) : resultsEmpty ? (
          activeTab === 'failures' ? (
            <StatePanel size="compact" glyph="searching" title="No failed or overdue deliveries in this period" />
          ) : (
            <StatePanel size="compact" glyph="searching" title="No scheduled deliveries match" description="Change or clear a filter to see more." />
          )
        ) : (
          <Stack gap={2}>
            <RowTable<ScheduledIntegration>
              label="Scheduled deliveries"
              emptyText={scheduledFetching ? 'Loading deliveries…' : undefined}
              rows={shown}
              rowKey={(row) => row.id}
              columns={[
                ...(selectable.length > 0 ? [{ key: 'select', header: 'Select', headerContent: <CheckboxInput isLabelHidden label={`Select all ${selectable.length} waiting on this page`} value={allShownSelected} onChange={(checked: boolean) => setSelectedIds(checked ? selectable.map((row) => row.id) : [])} />, width: '2.5rem', render: (row: ScheduledIntegration) => isWaiting(row) ? <CheckboxInput label={`Select ${nameOf(row)}`} isLabelHidden value={selectedIds.includes(row.id)} onChange={(checked) => toggle(row.id, checked)} /> : null }] : []),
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
                            <Button label="Save" variant="primary" size="sm" onClick={() => askReschedule(row)} />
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
                { key: 'eventType', header: 'Event type', width: 'minmax(10rem, 1.4fr)', render: (row) => <Text type="code" maxLines={1} hasTruncateTooltip>{row.eventType}</Text> },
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
                      {mayRetry && row.status === 'FAILED' && <Button label="Retry" variant="secondary" size="sm" onClick={() => openRetry(row)} />}
                      {mayEdit && isWaiting(row) && <Button label="Reschedule" variant="secondary" size="sm" aria-label={`Reschedule ${row.integrationName}`} onClick={() => startEdit(row)} />}
                      {mayCancel && isWaiting(row) && <Button label="Cancel" variant="ghost" size="sm" onClick={() => { setCancelTarget(row); setCancelReason(''); }} />}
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
        onRetry={(r) => { setDrawerRecord(null); openRetry(r); }}
        onCancel={(r) => { setDrawerRecord(null); setCancelTarget(r); setCancelReason(''); }}
        onEditTime={(r) => { setDrawerRecord(null); startEdit(r); }}
        navigateTo={navigate}
        mayEdit={mayEdit}
        mayRetry={mayRetry}
        mayCancel={mayCancel}
      />

      <ConfirmDialog
        isOpen={reschedule !== null}
        onClose={() => setReschedule(null)}
        title={sendsNow ? 'Send this message now?' : 'Change the send time?'}
        description={!reschedule ? '' : sendsNow
          ? `${formatDateTime(reschedule.when)} has already passed, so "${reschedule.row.integrationName}" is sent right away instead of at ${formatDateTime(reschedule.row.scheduledFor)}. A reminder that is more than an hour late, or whose appointment has passed, is cancelled instead of sent.`
          : `"${reschedule.row.integrationName}" is sent at ${formatDateTime(reschedule.when)} (in ${reschedule.when.fromNow(true)}) instead of ${formatDateTime(reschedule.row.scheduledFor)}.`}
        actionLabel={sendsNow ? 'Send now' : 'Change time'}
        onConfirm={confirmReschedule}
      />

      <ConfirmDialog
        isOpen={bulkOpen}
        onClose={() => setBulkOpen(false)}
        title={`Cancel ${selectedRows.length} ${selectedRows.length === 1 ? 'delivery' : 'deliveries'}?`}
        description={cancelSummary(selectedRows)}
        actionLabel="Cancel deliveries"
        destructive
        onConfirm={handleBulkDelete}
      />

      <Dialog isOpen={cancelTarget !== null} onOpenChange={(open) => { if (!open) { setCancelTarget(null); setCancelReason(''); } }} aria-label="Cancel scheduled delivery" purpose="form" width={480}>
        {cancelTarget && (
          <Stack gap={3} padding={4}>
            <Text type="large">Cancel scheduled delivery</Text>
            <Text>{`"${cancelTarget.integrationName}" (${cancelTarget.eventType}), due ${formatDateTime(cancelTarget.scheduledFor)}, will not be sent. This cannot be undone.`}</Text>
            {isSeries(cancelTarget) && <Banner status="warning" title="This also ends the series" description="This delivery repeats. If you cancel it, the later ones are not sent either." />}
            <TextArea label="Reason" isOptional placeholder="e.g. Customer cancelled the order, duplicate delivery…" value={cancelReason} maxLength={300} onChange={setCancelReason} />
            <Stack direction="horizontal" gap={2} justify="end">
              <Button label="Keep scheduled" variant="secondary" onClick={() => { setCancelTarget(null); setCancelReason(''); }} />
              <Button label="Cancel delivery" variant="destructive" onClick={() => void handleCancelConfirm()} />
            </Stack>
          </Stack>
        )}
      </Dialog>

      <Dialog isOpen={retryTarget !== null} onOpenChange={(open) => { if (!open) closeRetry(); }} aria-label="Retry failed delivery" purpose="form" width={480}>
        {retryTarget && (
          <Stack gap={3} padding={4}>
            <Text type="large">Retry failed delivery</Text>
            <Text>{`This sends "${retryTarget.integrationName}" (${retryTarget.eventType}) for real, in about 30 seconds.`}</Text>
            <ReplayVerdict
              eligibility={retryCheck.data}
              loading={retryCheck.isFetching}
              failed={retryCheck.isError}
              confirmed={confirmedTarget}
              onConfirmChange={setConfirmedTarget}
              checkLink={retryCheck.data?.deliveryLogId ? objectLink({ type: 'delivery', id: retryCheck.data.deliveryLogId }) : undefined}
            />
            {retryTarget.errorMessage && <Banner status="error" title="Previous error" description={retryTarget.errorMessage} />}
            <TextArea label="Reason" isRequired placeholder="e.g. Upstream API recovered, retrying after fix…" value={retryReason} maxLength={300} status={retryTooShort ? { type: 'error', message: 'At least 3 characters required' } : undefined} onChange={setRetryReason} />
            <Stack direction="horizontal" gap={2} justify="end">
              <Button label="Cancel" variant="secondary" onClick={closeRetry} />
              <Button label="Retry now" variant="primary" isDisabled={retryReason.trim().length < 3 || retryBlocked} isLoading={retryMutation.isPending} onClick={handleRetryConfirm} />
            </Stack>
          </Stack>
        )}
      </Dialog>
    </PageTemplate>
  );
};
