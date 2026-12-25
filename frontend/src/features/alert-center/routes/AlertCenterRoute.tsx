import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Divider } from '@astryxdesign/core/Divider';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { FilterBar } from '../../../components/common/FilterBar';
import { Metric, MetricStrip } from '../../../design-system/primitives';
import { SearchInput } from '../../../components/common/ListControls';
import { RowTable } from '../../../components/common/RowTable';
import {
  exportAlertCenterLogsToCsv,
  exportAlertCenterLogsToJson,
  getAlertCenterLogs,
  getAlertCenterStatsSummary,
  getAlertCenterStatus,
  getTenantInfo,
  getUIConfig,
} from '../../../services/api';
import type { AlertCenterLog } from '../../../mocks/types';
import { formatDateTime } from '../../../utils/format';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { createExportProgress } from '../../../utils/export-progress';
import { cssVar } from '../../../design-system/utils';
import { StatePanel } from '../../../components/common/StatePanel';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { useNotify } from '../../../hooks/useNotify';
import { getAuthUser } from '../../../utils/auth-storage';
import { canReadUiConfig } from '../../../utils/permissions';

const alertStatusCopy: Record<string, { label: string; status: string }> = {
  SENT: { label: 'Delivered', status: 'SUCCESS' },
  FAILED: { label: 'Failed', status: 'FAILED' },
  SKIPPED: { label: 'Skipped', status: 'SKIPPED' },
  RESOLVED: { label: 'Resolved', status: 'SUCCESS' },
};

const AlertStatus = ({ status }: { status?: string }) => {
  const normalizedStatus = String(status || '').toUpperCase();
  const copy = alertStatusCopy[normalizedStatus];
  return <StatusBadge status={copy?.status || normalizedStatus} label={copy?.label || status || 'Unknown'} size="small" />;
};

const STATUS_OPTIONS = [
  { value: 'SENT', label: 'Delivered' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'SKIPPED', label: 'Skipped' },
  { value: 'RESOLVED', label: 'Resolved' },
];

const CHANNEL_OPTIONS = [
  { value: 'EMAIL', label: 'Email' },
  { value: 'SYSTEM', label: 'System' },
];

const TYPE_LABELS: Record<string, string> = {
  DELIVERY_FAILURE_REPORT: 'Delivery Failure Report',
  EVENT_SOURCE_DOWN: 'Event Source Down',
  EVENT_SOURCE_RECOVERED: 'Event Source Recovered',
  INTEGRATION_DELIVERY_FAILING: 'Integration Deliveries Failing',
  INTEGRATION_DELIVERY_RECOVERED: 'Integration Deliveries Recovered',
  SCHEDULED_JOB_MISSED: 'Scheduled Job Missed a Run',
  WORKER_DOWN: 'Background Worker Down',
  WORKER_RECOVERED: 'Background Worker Recovered',
};

const PAGE_SIZE = 25;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The last `days` days as a typed day range. */
export function lastDays(days: number): [string, string] {
  return [dayjs().subtract(days, 'day').format('YYYY-MM-DD'), dayjs().format('YYYY-MM-DD')];
}

/** The two typed days as a range, or null when either is blank or not a day (YYYY-MM-DD). */
export function typedRange(from: string, to: string): [string, string] | null {
  return DAY.test(from) && DAY.test(to) ? [from, to] : null;
}

const formatRecipients = (recipients?: string[]) => {
  if (!recipients || recipients.length === 0) return '—';
  if (recipients.length === 1) return recipients[0];
  return `${recipients[0]} +${recipients.length - 1}`;
};

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const AlertCenterRoute = () => {
  const colors = cssVar.legacy;
  const notify = useNotify();
  const [searchParams, setSearchParams] = useSearchParams();

  // Use a ref to read searchParams without subscribing to its changes,
  // preventing circular re-renders between URL and state.
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;

  // Initialize filter state from URL params using lazy useState initializers.
  // Default statusFilter to 'FAILED' when no status param is present in the URL.
  const [statusFilter, setStatusFilter] = useState<string | undefined>(() => searchParams.get('status') || 'FAILED');
  const [channelFilter, setChannelFilter] = useState<string | undefined>(() => searchParams.get('channel') || undefined);
  const [typeFilter, setTypeFilter] = useState<string | undefined>(() => searchParams.get('type') || undefined);
  const [search, setSearch] = useState(() => searchParams.get('search') || '');
  const [dateRange, setDateRange] = useState<[string, string] | null>(() => {
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    return startDate && endDate ? [startDate, endDate] : null;
  });
  const [fromDay, setFromDay] = useState(() => searchParams.get('startDate') || '');
  const [toDay, setToDay] = useState(() => searchParams.get('endDate') || '');
  const [exportLoading, setExportLoading] = useState(false);
  const [selectedLog, setSelectedLog] = useState<AlertCenterLog | null>(null);
  const [page, setPage] = useState(1);

  // Backend doesn't support server-side pagination yet, so this pages the loaded records.
  useEffect(() => setPage(1), [statusFilter, channelFilter, typeFilter, search, dateRange]);

  const chooseRange = (range: [string, string] | null) => {
    setDateRange(range);
    setFromDay(range?.[0] ?? '');
    setToDay(range?.[1] ?? '');
  };
  const typeDay = (from: string, to: string) => {
    setFromDay(from);
    setToDay(to);
    setDateRange(typedRange(from, to));
  };

  // Single direction sync: state -> URL only.
  useEffect(() => {
    const params = new URLSearchParams(searchParamsRef.current);

    if (statusFilter) params.set('status', statusFilter);
    else params.delete('status');
    if (channelFilter) params.set('channel', channelFilter);
    else params.delete('channel');
    if (typeFilter) params.set('type', typeFilter);
    else params.delete('type');
    if (search) params.set('search', search);
    else params.delete('search');
    if (dateRange?.[0] && dateRange?.[1]) {
      params.set('startDate', dateRange[0]);
      params.set('endDate', dateRange[1]);
    } else {
      params.delete('startDate');
      params.delete('endDate');
    }

    if (params.toString() !== searchParamsRef.current.toString()) {
      setSearchParams(params, { replace: true });
    }
  }, [statusFilter, channelFilter, typeFilter, search, dateRange, setSearchParams]);

  const {
    data: logs = [],
    isFetching,
    refetch,
  } = useQuery<AlertCenterLog[]>({
    queryKey: ['alert-center', statusFilter, channelFilter, typeFilter, search, dateRange],
    queryFn: () =>
      getAlertCenterLogs({
        status: statusFilter || undefined,
        channel: channelFilter || undefined,
        type: typeFilter || undefined,
        search: search || undefined,
        startDate: dateRange?.[0],
        endDate: dateRange?.[1],
        limit: 100,
      }),
    staleTime: 30_000, // treat data as fresh for 30s — prevents re-fetch on every sidebar navigation
  });
  const { data: alertStatus } = useQuery({
    queryKey: ['alert-center-status'],
    queryFn: getAlertCenterStatus,
    staleTime: 60 * 1000,
  });
  const allowUiConfig = canReadUiConfig(getAuthUser());
  const { data: uiConfig } = useQuery({
    queryKey: ['uiConfig'],
    queryFn: getUIConfig,
    enabled: allowUiConfig,
    staleTime: 5 * 60 * 1000,
  });
  const { data: tenantInfo } = useQuery({
    queryKey: ['tenant-info'],
    queryFn: getTenantInfo,
    staleTime: 5 * 60 * 1000,
  });

  // Stats come from a dedicated endpoint that ignores statusFilter,
  // so the counts stay correct whichever status is chosen.
  const { data: stats = { total: 0, sent: 0, failed: 0, skipped: 0 } } = useQuery({
    queryKey: ['alert-center-stats', channelFilter, typeFilter, search, dateRange],
    queryFn: () =>
      getAlertCenterStatsSummary({
        channel: channelFilter || undefined,
        type: typeFilter || undefined,
        search: search || undefined,
        startDate: dateRange?.[0],
        endDate: dateRange?.[1],
      }),
    staleTime: 30 * 1000,
  });

  const typeOptions = useMemo(() => {
    const values = Array.from(new Set(logs.map((log) => log.type).filter(Boolean)));
    const merged = values.length ? values : Object.keys(TYPE_LABELS);
    return merged.map((value) => ({ value, label: TYPE_LABELS[value] || value }));
  }, [logs]);

  const jsonColors = {
    key: cssVar.text.secondary,
    string: colors.success[700],
    number: colors.info[700],
    boolean: colors.warning[700],
    null: cssVar.text.muted,
  };

  const formatJsonForDisplay = (value: unknown) => {
    const json = JSON.stringify(value, null, 2) || '';
    const escaped = escapeHtml(json);
    return escaped.replace(
      /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"\s*:)|("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*")|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?/g,
      (match) => {
        if (match.startsWith('"') && match.endsWith(':')) return `<span style="color: ${jsonColors.key}; font-weight: 600;">${match}</span>`;
        if (match.startsWith('"')) return `<span style="color: ${jsonColors.string};">${match}</span>`;
        if (match === 'true' || match === 'false') return `<span style="color: ${jsonColors.boolean}; font-weight: 600;">${match}</span>`;
        if (match === 'null') return `<span style="color: ${jsonColors.null};">${match}</span>`;
        return `<span style="color: ${jsonColors.number};">${match}</span>`;
      }
    );
  };

  const formatTextOrJsonForDisplay = (value?: string | null) => {
    if (!value) return '';
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return formatJsonForDisplay(JSON.parse(trimmed));
      } catch {
        return escapeHtml(value);
      }
    }
    return escapeHtml(value);
  };

  const handleClearFilters = () => {
    setStatusFilter(undefined);
    setChannelFilter(undefined);
    setTypeFilter(undefined);
    setSearch('');
    chooseRange(null);
  };

  const copyToClipboard = async (text: string, label: string) => {
    const copied = await copyTextToClipboard(text);
    if (copied) notify.success(`${label} copied to clipboard`);
    else notify.error('Failed to copy to clipboard');
  };

  const handleRefresh = async () => {
    try {
      await refetch();
      notify.success('Alert logs refreshed');
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Failed to refresh logs');
    }
  };

  const handleExport = async (format: 'csv' | 'json') => {
    if (exportLoading) return;
    setExportLoading(true);
    const { onProgress, finish } = createExportProgress(notify.progress, `Export ${format.toUpperCase()}`);
    try {
      const filters = {
        status: statusFilter || undefined,
        channel: channelFilter || undefined,
        type: typeFilter || undefined,
        search: search || undefined,
        startDate: dateRange?.[0],
        endDate: dateRange?.[1],
      };
      if (format === 'csv') await exportAlertCenterLogsToCsv(filters, { onProgress });
      else await exportAlertCenterLogsToJson(filters, { onProgress });
      finish('Export complete');
    } catch (error) {
      finish(error instanceof Error ? error.message : 'Failed to export logs', true);
    } finally {
      setExportLoading(false);
    }
  };

  const lastPage = Math.max(1, Math.ceil(logs.length / PAGE_SIZE));
  const shown = logs.slice((Math.min(page, lastPage) - 1) * PAGE_SIZE, Math.min(page, lastPage) * PAGE_SIZE);
  const hasFilters = Boolean(statusFilter || channelFilter || typeFilter || dateRange);
  const badDay = (value: string) => (value && !DAY.test(value) ? { type: 'error' as const, message: 'Use YYYY-MM-DD' } : undefined);

  const field = (name: string, value: React.ReactNode) => (
    <Stack direction="horizontal" gap={3} align="start" wrap="wrap">
      <Text type="supporting" color="secondary" style={{ minWidth: 120 }}>{name}</Text>
      {typeof value === 'string' ? <Text>{value}</Text> : value}
    </Stack>
  );

  const codeBlock = (html: string) => (
    <div className="alert-center-detail-surface">
      <pre className="clamped-code-block alert-center-code-block">
        <code className="clamped-code-inline console-display-block" dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );

  return (
    <PageTemplate
      title="Alerts"
      description="Monitor outbound alerting activity across channels."
      compact
      actions={
        <Stack direction="horizontal" gap={2} wrap="wrap">
          <Button label="Export CSV" variant="secondary" size="sm" isDisabled={exportLoading} onClick={() => void handleExport('csv')} />
          <Button label="Export JSON" variant="secondary" size="sm" isDisabled={exportLoading} onClick={() => void handleExport('json')} />
          <Button label="Refresh" variant="secondary" size="sm" isLoading={isFetching} onClick={() => void handleRefresh()} />
          <Button label="Clear filters" variant="secondary" size="sm" onClick={handleClearFilters} />
        </Stack>
      }
    >
      <section className="alert-center-summary" aria-label="Alert totals">
        <MetricStrip className="ds-metrics--four">
          <Metric label="Total alerts" value={stats.total} />
          <Metric label="Delivered" value={stats.sent} />
          <Metric label="Failed" value={stats.failed} tone={stats.failed > 0 ? 'bad' : 'neutral'} />
          <Metric label="Skipped" value={stats.skipped} />
        </MetricStrip>
        <dl className="alert-center-metadata" aria-label="Alert configuration status">
          <div>
            <dt>Next run</dt>
            <dd>{alertStatus?.nextRunAt ? formatDateTime(alertStatus.nextRunAt) : alertStatus?.enabled ? '—' : 'Disabled'}</dd>
          </div>
          <div>
            <dt>Last run</dt>
            <dd>{alertStatus?.lastRunLog?.status ? <AlertStatus status={alertStatus.lastRunLog.status} /> : '—'}</dd>
          </div>
          <div>
            <dt>Last run failures</dt>
            <dd>{typeof alertStatus?.lastRunLog?.totalFailures === 'number' ? alertStatus.lastRunLog.totalFailures : '—'}</dd>
          </div>
          <div>
            <dt>Recipient</dt>
            <dd>{uiConfig?.notifications?.failureEmailReports?.email || tenantInfo?.tenantEmail || 'Not configured'}</dd>
          </div>
        </dl>
      </section>

      <FilterBar>
        <SearchInput value={search} onChange={setSearch} isNarrow={false} label="Search alert logs" placeholder="Search alerts" width={200} />
        <Selector label="Filter by status" isLabelHidden placeholder="Status" hasClear value={statusFilter ?? null} onChange={(value) => setStatusFilter(value || undefined)} options={STATUS_OPTIONS} />
        <Selector label="Filter by channel" isLabelHidden placeholder="Channel" hasClear value={channelFilter ?? null} onChange={(value) => setChannelFilter(value || undefined)} options={CHANNEL_OPTIONS} />
        <Selector label="Filter by type" isLabelHidden placeholder="Type" hasClear value={typeFilter ?? null} onChange={(value) => setTypeFilter(value || undefined)} options={typeOptions} />
        <TextInput label="From day" isLabelHidden placeholder="From YYYY-MM-DD" value={fromDay} status={badDay(fromDay)} onChange={(value) => typeDay(value, toDay)} />
        <TextInput label="To day" isLabelHidden placeholder="To YYYY-MM-DD" value={toDay} status={badDay(toDay)} onChange={(value) => typeDay(fromDay, value)} />
        <Stack direction="horizontal" gap={1}>
          <Button label="Last 24h" variant="ghost" size="sm" onClick={() => chooseRange(lastDays(1))} />
          <Button label="Last 7d" variant="ghost" size="sm" onClick={() => chooseRange(lastDays(7))} />
          <Button label="Last 30d" variant="ghost" size="sm" onClick={() => chooseRange(lastDays(30))} />
        </Stack>
      </FilterBar>

      <div className="full-bleed-table">
        <Card padding={3}>
          {logs.length === 0 && !isFetching ? (
            // The toolbar already carries Clear filters; the empty state only explains.
            <StatePanel
              size="compact"
              glyph="searching"
              title={hasFilters ? 'No alerts match these filters' : 'No alerts yet'}
              description={hasFilters ? 'Change or clear a filter to see more.' : 'Alerts appear here when a failure notification is sent.'}
            />
          ) : (
            <Stack gap={2}>
              <RowTable<AlertCenterLog>
                label="Alert logs"
                rows={shown}
                rowKey={(row) => row.id}
                columns={[
                  { key: 'time', header: 'Time', render: (row) => <Text>{formatDateTime(row.createdAt)}</Text> },
                  { key: 'status', header: 'Status', render: (row) => (row.status ? <AlertStatus status={row.status} /> : <Text>—</Text>) },
                  { key: 'subject', header: 'Subject', width: 'minmax(0, 2fr)', render: (row) => <Text maxLines={1} hasTruncateTooltip>{row.subject || '—'}</Text> },
                  { key: 'recipients', header: 'Recipients', width: 'minmax(0, 1.5fr)', render: (row) => <Text maxLines={1} hasTruncateTooltip>{formatRecipients(row.recipients)}</Text> },
                  { key: 'failures', header: 'Failures', render: (row) => <Text>{typeof row.totalFailures === 'number' ? String(row.totalFailures) : '—'}</Text> },
                  { key: 'details', header: 'Details', render: (row) => <Button label="View" variant="ghost" size="sm" aria-label={`View ${row.subject || row.id}`} onClick={() => setSelectedLog(row)} /> },
                ]}
              />
              <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap">
                <Text color="secondary">{`Page ${Math.min(page, lastPage)} of ${lastPage} · ${logs.length} alerts`}</Text>
                <Stack direction="horizontal" gap={2}>
                  <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
                  <Button label="Next" variant="secondary" size="sm" isDisabled={page >= lastPage} onClick={() => setPage(page + 1)} />
                </Stack>
              </Stack>
            </Stack>
          )}
        </Card>
      </div>

      <Drawer label="Alert details" isOpen={selectedLog !== null} onOpenChange={(open) => { if (!open) setSelectedLog(null); }} width={720}>
        {selectedLog ? (
          <Stack gap={3} padding={4} className="alert-center-detail-stack" key={selectedLog.id}>
            <Text type="large">Alert details</Text>
            <Stack gap={2}>
              {field('Status', <AlertStatus status={selectedLog.status} />)}
              {field('Channel', selectedLog.channel || '—')}
              {field('Type', TYPE_LABELS[selectedLog.type] || selectedLog.type || '—')}
              {field('Subject', selectedLog.subject || '—')}
              {field('Recipients', (selectedLog.recipients || []).join(', ') || '—')}
              {field('Total failures', typeof selectedLog.totalFailures === 'number' ? String(selectedLog.totalFailures) : '—')}
              {field('Window', selectedLog.windowStart && selectedLog.windowEnd ? `${formatDateTime(selectedLog.windowStart)} → ${formatDateTime(selectedLog.windowEnd)}` : '—')}
              {field('Created at', formatDateTime(selectedLog.createdAt))}
              {selectedLog.providerUrl && field('Provider URL', <Text type="code" className="console-word-break-all">{selectedLog.providerUrl}</Text>)}
            </Stack>

            <Divider />

            {selectedLog.errorMessage && (
              <Stack gap={1}>
                <Stack direction="horizontal" gap={2} align="center" justify="between">
                  <Text weight="semibold">Error message</Text>
                  <Button label="Copy" variant="secondary" size="sm" aria-label="Copy error message" onClick={() => void copyToClipboard(selectedLog.errorMessage || '', 'Error message')} />
                </Stack>
                <div className="alert-center-error-detail">
                  <Text className="alert-center-code-content">{selectedLog.errorMessage}</Text>
                </div>
              </Stack>
            )}

            {selectedLog.errorStack && (
              <Stack gap={1}>
                <Stack direction="horizontal" gap={2} align="center" justify="between">
                  <Text weight="semibold">Error stack</Text>
                  <Button label="Copy" variant="secondary" size="sm" aria-label="Copy error stack" onClick={() => void copyToClipboard(selectedLog.errorStack || '', 'Error stack')} />
                </Stack>
                <div className="alert-center-detail-surface alert-center-detail-surface--spaced">
                  <Text type="code" className="alert-center-code-content">{selectedLog.errorStack}</Text>
                </div>
              </Stack>
            )}

            {selectedLog.payload && (
              <Stack gap={1}>
                <Stack direction="horizontal" gap={2} align="center" justify="between">
                  <Text weight="semibold">Payload</Text>
                  <Button label="Copy JSON" variant="secondary" size="sm" onClick={() => void copyToClipboard(JSON.stringify(selectedLog.payload, null, 2), 'Payload')} />
                </Stack>
                <Collapsible defaultIsOpen trigger={<Text type="supporting" color="secondary">Show or hide payload</Text>}>
                  {codeBlock(formatJsonForDisplay(selectedLog.payload))}
                </Collapsible>
              </Stack>
            )}

            {selectedLog.providerResponse && (
              <Stack gap={1}>
                <Stack direction="horizontal" gap={2} align="center" justify="between">
                  <Stack direction="horizontal" gap={2} align="center">
                    <Text weight="semibold">Provider response</Text>
                    <Text type="supporting" color="secondary">HTTP {selectedLog.providerResponse.status}</Text>
                  </Stack>
                  <Button label="Copy" variant="secondary" size="sm" aria-label="Copy provider response" onClick={() => void copyToClipboard(selectedLog.providerResponse?.body || '', 'Provider response')} />
                </Stack>
                <Collapsible defaultIsOpen trigger={<Text type="supporting" color="secondary">Show or hide provider response</Text>}>
                  {codeBlock(formatTextOrJsonForDisplay(selectedLog.providerResponse.body) || '(empty)')}
                </Collapsible>
              </Stack>
            )}

            {!selectedLog.errorMessage && !selectedLog.errorStack && !selectedLog.payload && !selectedLog.providerResponse && (
              <div className="alert-center-empty-detail">
                <Text type="supporting" color="secondary">No additional details available for this alert.</Text>
              </div>
            )}
          </Stack>
        ) : (
          <StatePanel glyph="connecting" tone="busy" title="Loading alert details" />
        )}
      </Drawer>
    </PageTemplate>
  );
};
