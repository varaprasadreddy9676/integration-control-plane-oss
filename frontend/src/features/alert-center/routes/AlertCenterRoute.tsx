import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Divider } from '@astryxdesign/core/Divider';
import { DropdownMenu, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { FilterBar } from '../../../components/common/FilterBar';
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
import { StatPillRow } from '../../../components/common/StatPillRow';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { useNotify } from '../../../hooks/useNotify';
import { getAuthUser } from '../../../utils/auth-storage';
import { buildUrlWithOrgId } from '../../../utils/navigation';
import { useObjectLink } from '../../../utils/object-links';
import { canReadUiConfig } from '../../../utils/permissions';
import { ALERT_TYPE_NAMES, alertFacts, alertStatusWord, alertTypeName } from '../alertWording';

const AlertStatus = ({ log }: { log: Pick<AlertCenterLog, 'status' | 'channel'> }) => {
  const word = alertStatusWord(log);
  return <StatusBadge status={word.status} label={word.label} size="small" />;
};

const STATUS_OPTIONS = [
  { value: 'SENT', label: 'Sent' },
  { value: 'FAILED', label: 'Problems' },
  { value: 'SKIPPED', label: 'Skipped' },
  { value: 'RESOLVED', label: 'Resolved' },
];

const CHANNEL_OPTIONS = [
  { value: 'EMAIL', label: 'Email' },
  { value: 'SYSTEM', label: 'Noticed by the gateway' },
];

const DESCRIPTION = 'Problems the gateway noticed, and the failure emails it sent about them.';
const PAGE_SIZE = 25;
const LOAD_LIMIT = 100;
const isForbidden = (error: unknown) => (error as { statusCode?: number } | null)?.statusCode === 403;
// Being refused will not change on another try, so say it at once.
const retry = (failures: number, error: Error) => !isForbidden(error) && failures < 3;
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs(value).format('YYYY-MM-DD') === value;

/** The last `days` days as a typed day range. */
export function lastDays(days: number): [string, string] {
  return [dayjs().subtract(days, 'day').format('YYYY-MM-DD'), dayjs().format('YYYY-MM-DD')];
}

/** The two typed days as a range, or null when either is blank or not a day (YYYY-MM-DD). */
export function typedRange(from: string, to: string): [string, string] | null {
  return isDay(from) && isDay(to) ? [from, to] : null;
}

/** The whole of both days in the viewer's own time zone, which is the zone the list shows times in. */
export function wholeDays(range: [string, string] | null): { startDate?: string; endDate?: string } {
  if (!range) return {};
  return { startDate: dayjs(range[0]).startOf('day').toISOString(), endDate: dayjs(range[1]).endOf('day').toISOString() };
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
    return startDate && endDate ? typedRange(startDate, endDate) : null;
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
    error,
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
        ...wholeDays(dateRange),
        limit: LOAD_LIMIT,
      }),
    retry,
    staleTime: 30_000, // treat data as fresh for 30s — prevents re-fetch on every sidebar navigation
  });
  const { data: alertStatus } = useQuery({
    queryKey: ['alert-center-status'],
    queryFn: getAlertCenterStatus,
    retry,
    staleTime: 60 * 1000,
  });
  const objectLink = useObjectLink();
  const allowUiConfig = canReadUiConfig(getAuthUser());
  const { data: uiConfig, isSuccess: uiConfigLoaded } = useQuery({
    queryKey: ['uiConfig'],
    queryFn: getUIConfig,
    enabled: allowUiConfig,
    staleTime: 5 * 60 * 1000,
  });
  const { data: tenantInfo, isSuccess: tenantLoaded } = useQuery({
    queryKey: ['tenant-info'],
    queryFn: getTenantInfo,
    staleTime: 5 * 60 * 1000,
  });

  // Stats come from a dedicated endpoint that ignores statusFilter,
  // so the counts stay correct whichever status is chosen.
  const { data: loadedStats, refetch: refetchStats } = useQuery({
    queryKey: ['alert-center-stats', channelFilter, typeFilter, search, dateRange],
    queryFn: () =>
      getAlertCenterStatsSummary({
        channel: channelFilter || undefined,
        type: typeFilter || undefined,
        search: search || undefined,
        ...wholeDays(dateRange),
      }),
    retry,
    staleTime: 30 * 1000,
  });

  const stats = loadedStats ?? { total: 0, sent: 0, failed: 0, skipped: 0 };

  const typeOptions = useMemo(() => {
    const values = Array.from(new Set(logs.map((log) => log.type).filter(Boolean)));
    const merged = values.length ? values : Object.keys(ALERT_TYPE_NAMES);
    return merged.map((value) => ({ value, label: alertTypeName(value) }));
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
    // refetch() resolves even when loading failed; its result says which.
    const [result] = await Promise.all([refetch(), refetchStats()]);
    if (result.isError) notify.error(`The alerts could not be refreshed: ${result.error.message}`);
    else notify.success('Alerts refreshed');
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
        ...wholeDays(dateRange),
      };
      if (format === 'csv') await exportAlertCenterLogsToCsv(filters, { onProgress });
      else await exportAlertCenterLogsToJson(filters, { onProgress });
      finish('Export complete');
    } catch (error) {
      finish(error instanceof Error ? error.message : 'Could not export the alerts', true);
    } finally {
      setExportLoading(false);
    }
  };

  const reportRecipient = uiConfig?.notifications?.failureEmailReports?.email || tenantInfo?.tenantEmail;
  const lastRun = alertStatus?.lastRunLog;
  const lastPage = Math.max(1, Math.ceil(logs.length / PAGE_SIZE));
  const shown = logs.slice((Math.min(page, lastPage) - 1) * PAGE_SIZE, Math.min(page, lastPage) * PAGE_SIZE);
  // How many alerts match in all, when the counters can say so (they do not count resolved ones apart).
  const matching = !loadedStats ? undefined
    : !statusFilter ? stats.total
      : ({ SENT: stats.sent, FAILED: stats.failed, SKIPPED: stats.skipped } as Record<string, number>)[statusFilter];
  const countText = logs.length < LOAD_LIMIT
    ? `${logs.length} ${logs.length === 1 ? 'alert' : 'alerts'}`
    : matching === undefined
      ? `Latest ${logs.length} alerts. There may be more: choose fewer days to see older ones`
      : matching > logs.length
        ? `Latest ${logs.length} of ${matching.toLocaleString()} alerts. Choose fewer days to see older ones`
        : `${logs.length} alerts`;
  const hasFilters = Boolean(statusFilter || channelFilter || typeFilter || search || dateRange);
  const badDay = (value: string) => (value && !isDay(value) ? { type: 'error' as const, message: 'Use YYYY-MM-DD' } : undefined);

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

  if (isForbidden(error)) {
    return (
      <PageTemplate title="Alerts" description={DESCRIPTION} compact>
        <StatePanel title="You don't have access to alerts" description="Only administrators can see them." />
      </PageTemplate>
    );
  }

  return (
    <PageTemplate
      title="Alerts"
      description={DESCRIPTION}
      compact
      actions={
        <Stack direction="horizontal" gap={2} wrap="wrap">
          <Button label="Refresh" variant="secondary" size="sm" isLoading={isFetching} onClick={() => void handleRefresh()} />
          <DropdownMenu button={{ label: 'More', size: 'sm', variant: 'secondary' }}>
            <DropdownMenuItem label="Export as CSV" isDisabled={exportLoading} onClick={() => void handleExport('csv')} />
            <DropdownMenuItem label="Export as JSON" isDisabled={exportLoading} onClick={() => void handleExport('json')} />
          </DropdownMenu>
        </Stack>
      }
    >
      <section className="alert-center-summary" aria-label="Alert totals">
        <StatPillRow
          activeFilter={statusFilter}
          onFilterChange={setStatusFilter}
          items={[
            { title: 'All', value: stats.total, tone: cssVar.text.secondary, filterValue: null, trend: stats.trend?.map((point) => point.total) },
            { title: 'Problems', value: stats.failed, tone: colors.error[600], filterValue: 'FAILED', trend: stats.trend?.map((point) => point.failed) },
            { title: 'Sent', value: stats.sent, tone: colors.success[600], filterValue: 'SENT', trend: stats.trend?.map((point) => point.sent) },
            { title: 'Skipped', value: stats.skipped, tone: colors.warning[700], filterValue: 'SKIPPED', trend: stats.trend?.map((point) => point.skipped) },
          ]}
        />
        <Text type="supporting" color="secondary" display="block">
          {stats.trend ? 'Counts are shown across the selected alert window.' : 'Totals include all alert dates, so no trend is shown.'}
        </Text>
        <dl className="alert-center-metadata" aria-label="Failure report emails">
          <div>
            <dt>Failure report goes to</dt>
            <dd>
              {reportRecipient
                || (!allowUiConfig && 'Only administrators can see this')
                || (uiConfigLoaded && tenantLoaded
                  ? <>Nobody yet. <Link to={buildUrlWithOrgId('/settings')}>Set up alert channels</Link></>
                  : '—')}
            </dd>
          </div>
          <div>
            <dt>Next check for failures</dt>
            <dd>{alertStatus?.nextRunAt ? formatDateTime(alertStatus.nextRunAt) : alertStatus?.enabled ? '—' : 'Turned off'}</dd>
          </div>
          <div>
            <dt>Last report</dt>
            <dd>{lastRun?.status ? <AlertStatus log={{ status: lastRun.status, channel: 'EMAIL' }} /> : 'None yet'}</dd>
          </div>
          <div>
            <dt>Failures in the last report</dt>
            <dd>{typeof lastRun?.totalFailures === 'number' ? lastRun.totalFailures : '—'}</dd>
          </div>
        </dl>
      </section>

      <FilterBar rightSlot={<Button label="Clear filters" variant="ghost" size="sm" onClick={handleClearFilters} />}>
        <SearchInput value={search} onChange={setSearch} isNarrow={false} label="Search alerts" placeholder="Search alerts" width={200} />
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
          {error && !isFetching ? (
            <StatePanel
              size="compact"
              title="The alerts could not be loaded"
              description="This does not mean there are none. Try again in a moment."
              actions={<Button label="Try again" variant="secondary" onClick={() => void handleRefresh()} />}
            />
          ) : logs.length === 0 && !isFetching ? (
            // The filter bar already carries Clear filters; the empty state only explains.
            <StatePanel
              size="compact"
              glyph="searching"
              title={hasFilters ? 'No alerts match these filters' : 'No alerts yet'}
              description={hasFilters ? 'Change or clear a filter to see more.' : 'Alerts appear here when the gateway notices a problem or sends a failure email.'}
            />
          ) : (
            <Stack gap={2}>
              <RowTable<AlertCenterLog>
                label="Alerts"
                rows={shown}
                rowKey={(row) => row.id}
                emptyText="Loading alerts…"
                columns={[
                  { key: 'time', header: 'Time', render: (row) => <Text>{formatDateTime(row.createdAt)}</Text> },
                  { key: 'status', header: 'Status', render: (row) => <AlertStatus log={row} /> },
                  {
                    key: 'subject',
                    header: 'What happened',
                    width: 'minmax(0, 2.5fr)',
                    render: (row) => (
                      <Stack gap={0}>
                        <Text>{alertTypeName(row.type)}</Text>
                        {row.subject && <Text type="supporting" color="secondary" maxLines={2} hasTruncateTooltip>{row.subject}</Text>}
                      </Stack>
                    ),
                  },
                  { key: 'recipients', header: 'Sent to', width: 'minmax(0, 1.2fr)', render: (row) => <Text maxLines={1} hasTruncateTooltip>{formatRecipients(row.recipients)}</Text> },
                  { key: 'failures', header: 'Failures', render: (row) => <Text>{typeof row.totalFailures === 'number' ? String(row.totalFailures) : '—'}</Text> },
                  { key: 'details', header: 'Details', render: (row) => <Button label="View" variant="ghost" size="sm" aria-label={`View ${row.subject || alertTypeName(row.type)}`} onClick={() => setSelectedLog(row)} /> },
                ]}
              />
              <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap">
                <Text color="secondary">{`Page ${Math.min(page, lastPage)} of ${lastPage} · ${countText}`}</Text>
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
            <Text type="large">{alertTypeName(selectedLog.type)}</Text>
            {selectedLog.subject && <Text>{selectedLog.subject}</Text>}
            <Stack gap={2}>
              {field('Status', <AlertStatus log={selectedLog} />)}
              {alertFacts(selectedLog).map((fact) => (
                <Fragment key={fact.label}>
                  {field(fact.label, fact.link ? <Link to={'path' in fact.link ? buildUrlWithOrgId(fact.link.path) : objectLink(fact.link)}>{fact.value}</Link> : fact.value)}
                </Fragment>
              ))}
              {selectedLog.windowStart && selectedLog.windowEnd && field('Period', `${formatDateTime(selectedLog.windowStart)} to ${formatDateTime(selectedLog.windowEnd)}`)}
              {typeof selectedLog.totalFailures === 'number' && field('Failures', String(selectedLog.totalFailures))}
              {(selectedLog.recipients || []).length > 0 && field('Sent to', (selectedLog.recipients || []).join(', '))}
              {field('Recorded at', formatDateTime(selectedLog.createdAt))}
              {selectedLog.providerUrl && field('Email service', <Text type="code" className="console-word-break-all">{selectedLog.providerUrl}</Text>)}
            </Stack>

            <Divider />

            {selectedLog.errorMessage && (
              <Stack gap={1}>
                <Stack direction="horizontal" gap={2} align="center" justify="between">
                  <Text weight="semibold">{selectedLog.channel === 'EMAIL' ? 'Why' : 'What the gateway found'}</Text>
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
                  <Text weight="semibold">Stack trace</Text>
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
                  <Text weight="semibold">Technical details</Text>
                  <Button label="Copy JSON" variant="secondary" size="sm" onClick={() => void copyToClipboard(JSON.stringify(selectedLog.payload, null, 2), 'Technical details')} />
                </Stack>
                <Collapsible defaultIsOpen={false} trigger={<Text type="supporting" color="secondary">Show or hide technical details</Text>}>
                  {codeBlock(formatJsonForDisplay(selectedLog.payload))}
                </Collapsible>
              </Stack>
            )}

            {selectedLog.providerResponse && (
              <Stack gap={1}>
                <Stack direction="horizontal" gap={2} align="center" justify="between">
                  <Stack direction="horizontal" gap={2} align="center">
                    <Text weight="semibold">Email service response</Text>
                    <Text type="supporting" color="secondary">HTTP {selectedLog.providerResponse.status}</Text>
                  </Stack>
                  <Button label="Copy" variant="secondary" size="sm" aria-label="Copy provider response" onClick={() => void copyToClipboard(selectedLog.providerResponse?.body || '', 'Provider response')} />
                </Stack>
                <Collapsible defaultIsOpen trigger={<Text type="supporting" color="secondary">Show or hide the response</Text>}>
                  {codeBlock(formatTextOrJsonForDisplay(selectedLog.providerResponse.body) || '(empty)')}
                </Collapsible>
              </Stack>
            )}

            {!selectedLog.errorMessage && !selectedLog.errorStack && !selectedLog.payload && !selectedLog.providerResponse && (
              <div className="alert-center-empty-detail">
                <Text type="supporting" color="secondary">There is nothing more to show for this alert.</Text>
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
