import { DropdownMenu, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Tab, TabList } from '@astryxdesign/core';
import { Text } from '@astryxdesign/core/Text';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog';
import { RowTable } from '../../../components/common/RowTable';
import { TitledCard } from '../../../components/common/TitledCard';
import { exportDoneMessage } from '../../logs/utils/countUnits';
import {
  clearSystemLogs,
  exportSystemLogsToCsv,
  exportSystemLogsToJson,
  getSystemLogs,
  getSystemProcessLogTail,
  type ProcessLogTailResponse,
  type SystemLog,
} from '../../../services/api';
import { formatDateTime } from '../../../utils/format';
import { createExportProgress } from '../../../utils/export-progress';
import { useNotify } from '../../../hooks/useNotify';
import { StatusBadge, type StatusBadgeVariant } from '../../../components/common/StatusBadge';
import { InlineHint } from '../../../components/common/InlineHint';
import { StatePanel } from '../../../components/common/StatePanel';
import { Metric, MetricStrip } from '../../../design-system/primitives';

type Key = string;
const PAGE_SIZE = 25;

type LogRecord = SystemLog & {
  meta?: Record<string, any>;
  errorCategory?: string | null;
  stream?: 'app' | 'access' | string;
};

type PollGroupRow = {
  pollId: string;
  logs: LogRecord[];
  firstTimestamp: string;
  lastTimestamp: string;
  hasError: boolean;
  hasWarn: boolean;
  eventsProcessed?: number;
  retriesProcessed?: number;
};

type ActiveTab = 'app' | 'access' | 'process';

type ProcessLogLine = {
  lineNumber: number;
  text: string;
};

export const extractPollId = (message?: string): string | null => {
  if (!message) return null;
  const match = message.match(/\[POLL\s*#(\d+)\]/i);
  return match ? match[1] : null;
};

export const formatDuration = (start: string, end: string) => {
  const diffMs = new Date(end).getTime() - new Date(start).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return '-';
  if (diffMs < 1000) return `${diffMs} ms`;
  const seconds = diffMs / 1000;
  if (seconds < 60) return `${seconds.toFixed(2)} s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `${mins}m ${rem.toFixed(0)}s`;
};

export const formatBytes = (value: number) => {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let size = value;
  while (size >= 1024 && idx < units.length - 1) {
    size /= 1024;
    idx += 1;
  }
  return `${size.toFixed(size >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
};

export const filterLogsByStatus = (logs: LogRecord[], statusFilter: string) => {
  if (!logs) return [];
  if (!statusFilter) return logs;
  if (statusFilter === 'error') return logs.filter((log) => log.level === 'error');
  if (statusFilter === 'warn') return logs.filter((log) => log.level === 'warn');
  if (statusFilter === 'ok') return logs.filter((log) => !['error', 'warn'].includes(log.level));
  return logs;
};

export default function SystemLogsRoute() {
  const notify = useNotify();
  const [activeTab, setActiveTab] = useState<ActiveTab>('app');
  const [logs, setLogs] = useState<LogRecord[]>([]);
  const [processTail, setProcessTail] = useState<ProcessLogTailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [processLoading, setProcessLoading] = useState(false);
  const [levelFilter, setLevelFilter] = useState<string>('');
  const [searchFilter, setSearchFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [errorCategoryFilter, setErrorCategoryFilter] = useState<string>('');
  const [pollIdFilter, setPollIdFilter] = useState<string>('');
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date());
  const [manualRefreshPending, setManualRefreshPending] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([]);
  const [exportLoading, setExportLoading] = useState(false);
  const [serverStats, setServerStats] = useState<any>(null);
  const [serverPollStats, setServerPollStats] = useState<{
    total: number;
    withErrors: number;
    withWarnings: number;
    healthy: number;
  } | null>(null);
  const [processLineLimit, setProcessLineLimit] = useState<number>(200);
  const [clearOpen, setClearOpen] = useState(false);
  const [page, setPage] = useState(1);

  useEffect(() => {
    setSelectedRowKeys([]);
  }, [levelFilter, searchFilter, statusFilter, errorCategoryFilter, pollIdFilter, activeTab]);

  useEffect(() => {
    if (activeTab !== 'app') {
      setPollIdFilter('');
    }
  }, [activeTab]);

  useEffect(() => setPage(1), [activeTab, levelFilter, searchFilter, statusFilter, errorCategoryFilter, pollIdFilter]);

  // Use server-provided stats (unfiltered by levelFilter) so stat cards
  // stay correct regardless of the active level filter.
  const rawStats = useMemo(
    () => ({
      total: serverStats?.total ?? 0,
      error: serverStats?.error ?? 0,
      warn: serverStats?.warn ?? 0,
      info: serverStats?.info ?? 0,
      debug: serverStats?.debug ?? 0,
    }),
    [serverStats]
  );

  const pollGroups: PollGroupRow[] = useMemo(() => {
    const appLogs = logs.filter((log) => log.stream !== 'access');
    const groups: Record<string, PollGroupRow> = {};

    appLogs.forEach((log) => {
      const pollId = extractPollId(log.message) ?? 'NO_POLL';
      if (!groups[pollId]) {
        groups[pollId] = {
          pollId,
          logs: [],
          firstTimestamp: log.timestamp,
          lastTimestamp: log.timestamp,
          hasError: false,
          hasWarn: false,
          eventsProcessed: undefined,
          retriesProcessed: undefined,
        };
      }

      const group = groups[pollId];
      group.logs.push(log);
      if (log.timestamp < group.firstTimestamp) group.firstTimestamp = log.timestamp;
      if (log.timestamp > group.lastTimestamp) group.lastTimestamp = log.timestamp;
      if (log.level === 'error') group.hasError = true;
      if (log.level === 'warn') group.hasWarn = true;

      if (log.meta) {
        if (typeof log.meta.eventsProcessed === 'number') group.eventsProcessed = log.meta.eventsProcessed;
        if (typeof log.meta.retriesProcessed === 'number') group.retriesProcessed = log.meta.retriesProcessed;
      }
    });

    let filtered = Object.values(groups);
    if (statusFilter === 'error') filtered = filtered.filter((group) => group.hasError);
    if (statusFilter === 'warn') filtered = filtered.filter((group) => group.hasWarn && !group.hasError);
    if (statusFilter === 'ok') filtered = filtered.filter((group) => !group.hasError && !group.hasWarn);
    if (pollIdFilter) {
      filtered = filtered.filter((group) => group.pollId.toLowerCase().includes(pollIdFilter.toLowerCase()));
    }

    return filtered.sort((a, b) => new Date(b.lastTimestamp).getTime() - new Date(a.lastTimestamp).getTime());
  }, [logs, pollIdFilter, statusFilter]);

  // Use server-provided pollStats (unfiltered by levelFilter) so stat cards
  // stay correct regardless of the active level filter.
  const pollStats = useMemo(
    () => ({
      total: serverPollStats?.total ?? pollGroups.length,
      withErrors: serverPollStats?.withErrors ?? pollGroups.filter((group) => group.hasError).length,
      withWarnings:
        serverPollStats?.withWarnings ?? pollGroups.filter((group) => group.hasWarn && !group.hasError).length,
      healthy: serverPollStats?.healthy ?? pollGroups.filter((group) => !group.hasError && !group.hasWarn).length,
    }),
    [serverPollStats, pollGroups]
  );

  const accessLogs = useMemo(() => filterLogsByStatus(logs, statusFilter), [logs, statusFilter]);

  const errorCategoryOptions = useMemo(() => {
    if (!serverStats?.errorCategories) return [];

    const categoryLabels: Record<string, string> = {
      ui_error: 'UI Error',
      api_error: 'API Error',
      validation_error: 'Validation Error',
      business_logic: 'Business Logic',
      unhandled: 'Unhandled',
      browser_error: 'Browser Error',
      http_4xx: 'HTTP 4xx',
      http_5xx: 'HTTP 5xx',
      network: 'Network',
      transform: 'Transform',
      ratelimit: 'Rate Limit',
      database: 'Database',
      other: 'Other',
      unknown: 'Unknown',
    };

    return Object.entries(serverStats.errorCategories)
      .filter(([, count]) => Number(count) > 0)
      .map(([category, count]) => ({
        value: category,
        label: `${categoryLabels[category] || category} (${count})`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [serverStats]);

  const levelPresentation: Record<string, { label: string; variant: StatusBadgeVariant }> = {
    error: { label: 'Error', variant: 'error' },
    warn: { label: 'Warning', variant: 'warning' },
    info: { label: 'Info', variant: 'info' },
    debug: { label: 'Debug', variant: 'neutral' },
  };
  const renderLevelBadge = (level: string) => {
    const presentation = levelPresentation[level] || levelPresentation.info;
    return <StatusBadge status={level} label={presentation.label} variant={presentation.variant} />;
  };

  const hasActiveFilters =
    activeTab === 'process'
      ? false
      : !!(levelFilter || searchFilter || statusFilter || errorCategoryFilter || (activeTab === 'app' && pollIdFilter));

  const fetchLogs = async ({ silent = false, manual = false }: { silent?: boolean; manual?: boolean } = {}) => {
    if (activeTab === 'process') return;
    if (!silent) setLoading(true);
    if (manual) setManualRefreshPending(true);

    try {
      const response = await getSystemLogs({
        limit: 200,
        level: levelFilter || undefined,
        search: searchFilter || undefined,
        errorCategory: errorCategoryFilter || undefined,
        pollId: activeTab === 'app' && pollIdFilter ? pollIdFilter : undefined,
        source: activeTab,
      });
      // Access Logs for orgs/runtimes with no access-log file yet can come back
      // without a `logs` array; `pollGroups`/`accessLogs` below run unconditionally
      // on every render and call .filter()/.length on this, which crashed the whole
      // page via the error boundary whenever it was undefined.
      setLogs((response.logs ?? []) as LogRecord[]);
      setServerStats(response.stats || null);
      setServerPollStats(response.pollStats || null);
      setLastRefresh(new Date());
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to fetch system logs';
      notify.error(errorMessage);
    } finally {
      if (!silent) setLoading(false);
      if (manual) setManualRefreshPending(false);
    }
  };

  const fetchProcessTail = async ({ silent = false, manual = false }: { silent?: boolean; manual?: boolean } = {}) => {
    if (!silent) setProcessLoading(true);
    if (manual) setManualRefreshPending(true);

    try {
      const response = await getSystemProcessLogTail({ lines: processLineLimit });
      setProcessTail(response);
      setLastRefresh(new Date());
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to fetch process output';
      notify.error(errorMessage);
    } finally {
      if (!silent) setProcessLoading(false);
      if (manual) setManualRefreshPending(false);
    }
  };

  useEffect(() => {
    if (activeTab !== 'process') {
      fetchLogs();
    }
  }, [activeTab, levelFilter, searchFilter, errorCategoryFilter, pollIdFilter]);

  useEffect(() => {
    if (activeTab === 'process') {
      fetchProcessTail();
    }
  }, [activeTab, processLineLimit]);

  const handleQuickStatusFilter = (status: 'error' | 'warn' | 'ok' | '') => {
    setStatusFilter((current) => (current === status ? '' : status));
    setSelectedRowKeys([]);
  };

  const handleClearFilters = () => {
    setLevelFilter('');
    setSearchFilter('');
    setStatusFilter('');
    setErrorCategoryFilter('');
    setPollIdFilter('');
    setSelectedRowKeys([]);
  };

  const handleExport = async (exportType: 'all' | 'selected' | 'filtered', format: 'csv' | 'json') => {
    if (exportLoading || activeTab === 'process') return;

    let onProgress: ReturnType<typeof createExportProgress>['onProgress'] | undefined;
    let finish: ReturnType<typeof createExportProgress>['finish'] | undefined;

    try {
      setExportLoading(true);
      const filters = {
        level: levelFilter || undefined,
        search: searchFilter || undefined,
        errorCategory: errorCategoryFilter || undefined,
        pollId: activeTab === 'app' && pollIdFilter ? pollIdFilter : undefined,
        status: statusFilter || undefined,
        source: activeTab,
      };

      if (exportType === 'selected' && activeTab === 'app') {
        if (selectedRowKeys.length === 0) {
          notify.warning('Please select poll cycles to export');
          return;
        }
        ({ onProgress, finish } = createExportProgress(notify.progress, `Export ${format.toUpperCase()}`));
        const selectedPollIds = selectedRowKeys
          .map((key) => {
            const match = String(key).match(/^poll-(.+)-/);
            return match ? match[1] : null;
          })
          .filter(Boolean);
        const pollIdList = selectedPollIds.join(',');
        const exportSelected = format === 'csv' ? exportSystemLogsToCsv : exportSystemLogsToJson;
        const result = await exportSelected({ ...filters, pollId: pollIdList }, { onProgress });
        finish(exportDoneMessage(result?.written, 'log lines'));
        return;
      }

      ({ onProgress, finish } = createExportProgress(notify.progress, `Export ${format.toUpperCase()}`));
      const exportLogs = format === 'csv' ? exportSystemLogsToCsv : exportSystemLogsToJson;
      const result = await exportLogs(exportType === 'all' ? { source: activeTab } : filters, { onProgress });
      finish(exportDoneMessage(result?.written, 'log lines'));
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to export logs';
      if (finish) {
        finish(errorMessage, true);
      } else {
        notify.error(errorMessage);
      }
    } finally {
      setExportLoading(false);
    }
  };

  const runClear = async () => {
    setClearOpen(false);
    try {
      const result = await clearSystemLogs();
      if (result?.archived) notify.success('Log files cleared. A copy of each was kept on the server.');
      else notify.info('There were no log files to clear.');
      setSelectedRowKeys([]);
      if (activeTab === 'process') {
        await fetchProcessTail();
      } else {
        await fetchLogs();
      }
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Failed to clear logs');
    }
  };

  const handleDownloadPollCycle = async (group: PollGroupRow) => {
    const { onProgress, finish } = createExportProgress(notify.progress, 'Download JSON');
    try {
      setExportLoading(true);
      await exportSystemLogsToJson({ pollId: group.pollId, source: 'app' }, { onProgress });
      finish(`Downloaded poll cycle ${group.pollId}`);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to download poll cycle';
      finish(errorMessage, true);
    } finally {
      setExportLoading(false);
    }
  };

  const pollKey = (group: PollGroupRow) => `poll-${group.pollId}-${group.firstTimestamp}`;
  const toggleSelected = (key: Key, checked: boolean) => setSelectedRowKeys((prev) => (checked ? [...prev, key] : prev.filter((existing) => existing !== key)));
  const pageCount = (count: number) => Math.max(1, Math.ceil(count / PAGE_SIZE));
  const slice = <T,>(rows: T[]) => rows.slice((Math.min(page, pageCount(rows.length)) - 1) * PAGE_SIZE, Math.min(page, pageCount(rows.length)) * PAGE_SIZE);

  const pager = (count: number, noun: string) => (
    <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap">
      <Text color="secondary">{`Page ${Math.min(page, pageCount(count))} of ${pageCount(count)} · ${count} ${noun}${count === 1 ? '' : 's'}`}</Text>
      <Stack direction="horizontal" gap={2}>
        <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
        <Button label="Next" variant="secondary" size="sm" isDisabled={page >= pageCount(count)} onClick={() => setPage(page + 1)} />
      </Stack>
    </Stack>
  );

  const emptyState = (title: string, description: string, refreshTitle: string) =>
    hasActiveFilters ? (
      <StatePanel glyph="searching" size="compact" title={title} description={description} actions={<Button label="Clear filters" variant="secondary" onClick={handleClearFilters} />} />
    ) : (
      <StatePanel glyph="searching" size="compact" title={refreshTitle} description={activeTab === 'app' ? 'Worker, scheduler, and backend logs from the last 24 hours appear here.' : 'Recent rotated access logs appear here.'} actions={<Button label="Refresh logs" variant="secondary" onClick={() => void fetchLogs({ manual: true, silent: true })} />} />
    );

  const renderTimeline = (group: PollGroupRow) => {
    const sorted = [...(group.logs ?? [])].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    const startTime = new Date(sorted[0]?.timestamp).getTime();
    const relative = (timestamp: string) => {
      const diffMs = new Date(timestamp).getTime() - startTime;
      return diffMs < 1000 ? `+${diffMs}ms` : `+${(diffMs / 1000).toFixed(2)}s`;
    };
    return (
      <Stack gap={3}>
        <Stack direction="horizontal" gap={2} align="center" justify="between" wrap="wrap">
          <Text weight="semibold">Poll cycle timeline</Text>
          <Stack direction="horizontal" gap={2} align="center">
            <Text type="supporting" color="secondary">
              {sorted.length} event{sorted.length > 1 ? 's' : ''} · {formatDuration(group.firstTimestamp, group.lastTimestamp)} duration
            </Text>
            <Button label="Download JSON" variant="secondary" size="sm" isDisabled={exportLoading} onClick={() => void handleDownloadPollCycle(group)} />
          </Stack>
        </Stack>
        {sorted.map((entry, index) => (
          <Card key={`${entry.timestamp}-${index}`} className="system-log-entry-card" data-level={['error', 'warn', 'debug'].includes(entry.level) ? entry.level : 'info'} padding={3}>
            <Stack gap={2}>
              <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
                {renderLevelBadge(entry.level)}
                <Text type="code">{relative(entry.timestamp)}</Text>
                {entry.errorCategory && <Text type="supporting" color="secondary">{entry.errorCategory}</Text>}
              </Stack>
              <Text className="system-log-message">{entry.message}</Text>
              <Text type="supporting" color="secondary">{formatDateTime(entry.timestamp)}</Text>
              {entry.meta && Object.keys(entry.meta).length > 0 && (
                <div className="system-log-metadata">
                  <pre className="system-log-metadata__content">{JSON.stringify(entry.meta, null, 2)}</pre>
                </div>
              )}
            </Stack>
          </Card>
        ))}
      </Stack>
    );
  };

  const pageDescription =
    activeTab === 'app'
      ? 'Monitor application logs, worker activity, and scheduler cycles.'
      : activeTab === 'access'
        ? 'Inspect rotated access logs from the backend request stream.'
        : 'Tail the process bootstrap output from nohup.out.';

  const exportButtons = [
    { label: 'Export last 24 hours (CSV)', onClick: () => handleExport('all', 'csv'), disabled: exportLoading },
    { label: 'Export last 24 hours (JSON)', onClick: () => handleExport('all', 'json'), disabled: exportLoading },
    { label: 'Export filtered (CSV)', onClick: () => handleExport('filtered', 'csv'), disabled: !hasActiveFilters || exportLoading },
    { label: 'Export filtered (JSON)', onClick: () => handleExport('filtered', 'json'), disabled: !hasActiveFilters || exportLoading },
  ];

  const summaryItems =
    activeTab === 'app'
      ? [
          { label: 'Poll Cycles', value: pollStats.total, detail: `${rawStats.total} raw logs in window`, filter: '' as const },
          { label: 'With Errors', value: pollStats.withErrors, detail: `${rawStats.error} error-level log lines`, filter: 'error' as const, tone: pollStats.withErrors > 0 ? ('bad' as const) : ('neutral' as const) },
          { label: 'With Warnings', value: pollStats.withWarnings, detail: `${rawStats.warn} warning logs`, filter: 'warn' as const },
          { label: 'Healthy', value: pollStats.healthy, detail: 'No issues', filter: 'ok' as const },
        ]
      : [
          { label: 'Access Entries', value: accessLogs.length, detail: `${serverStats?.byStream?.access ?? accessLogs.length} in period`, filter: '' as const },
          { label: '5xx / Errors', value: rawStats.error, detail: 'Server-side request failures', filter: 'error' as const, tone: rawStats.error > 0 ? ('bad' as const) : ('neutral' as const) },
          { label: '4xx / Warnings', value: rawStats.warn, detail: 'Client/request warnings', filter: 'warn' as const },
          { label: 'Informational', value: rawStats.info, detail: '2xx/3xx and normal traffic', filter: 'ok' as const },
        ];

  return (
    <PageTemplate
      title="System logs"
      description={pageDescription}
      compact
      actions={
        activeTab === 'process' ? null : (
          <Stack direction="horizontal" gap={2} wrap="wrap">
            <DropdownMenu button={{ label: 'Export', size: 'sm', variant: 'secondary' }}>
              {exportButtons.map((item) => (
                <DropdownMenuItem key={item.label} label={item.label} isDisabled={item.disabled} onClick={() => void item.onClick()} />
              ))}
            </DropdownMenu>
          </Stack>
        )
      }
    >
      <TabList role="tablist" aria-label="System log source" value={activeTab} onChange={(key) => setActiveTab(key as ActiveTab)} hasDivider className="console-margin-bottom-3">
        <Tab value="app" label="Application Logs" />
        <Tab value="access" label="Access Logs" />
        <Tab value="process" label="Process Output" />
      </TabList>

      <ConfirmDialog
        isOpen={clearOpen}
        onClose={() => setClearOpen(false)}
        title="Clear log files for the whole gateway?"
        description="This empties two files: today's application log and today's access log. It affects everyone who uses this gateway, in every organization, not only the tab you are on. A copy of each file is kept on the server, but this page can no longer show those lines. Logs from earlier days stay."
        actionLabel="Clear log files"
        destructive
        onConfirm={runClear}
      />

      {activeTab === 'process' ? (
        <>
          <div className="system-logs-process-toolbar">
            <Selector label="Process output line count" isLabelHidden placeholder="Lines" hasClear={false} value={String(processLineLimit)} onChange={(value) => setProcessLineLimit(Number(value ?? 200))} options={[{ value: '100', label: 'Last 100 lines' }, { value: '200', label: 'Last 200 lines' }, { value: '500', label: 'Last 500 lines' }]} />
            <div className="system-logs-process-actions">
              <Button label={manualRefreshPending ? 'Refreshing…' : 'Refresh'} variant="secondary" size="sm" isLoading={manualRefreshPending} onClick={() => void fetchProcessTail({ manual: true, silent: true })} />
            </div>
          </div>

          {processTail?.truncated && <InlineHint tone="warning">Showing only the latest lines from nohup.out to keep the response fast.</InlineHint>}

          <Card className="system-logs-process-card" padding={4}>
            <Stack gap={3}>
              <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
                <Text type="code">{processTail?.fileName || 'nohup.out'}</Text>
                <Text type="supporting" color="secondary">{processTail?.returnedLines || 0} lines</Text>
                <Text type="supporting" color="secondary">{formatBytes(processTail?.sizeBytes || 0)}</Text>
                <Text type="supporting" color="secondary">{processTail?.updatedAt ? `Updated ${formatDateTime(processTail.updatedAt)}` : 'No process log found'}</Text>
              </Stack>

              {!processTail?.fileExists ? (
                <StatePanel glyph="searching" size="compact" title="No process output found" description="The process output file does not exist at the configured path." />
              ) : (
                <div className="system-logs-process-output">
                  {(processTail.lines || []).map((line: ProcessLogLine) => (
                    <div key={`${line.lineNumber}-${line.text.slice(0, 20)}`} className="system-log-process-line">
                      <span className="system-log-line-number">{line.lineNumber}</span>
                      <span className="system-log-message">{line.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </Stack>
          </Card>
        </>
      ) : (
        <>
          <section aria-label="Log summary">
            <MetricStrip className="ds-metrics--four system-logs-summary-grid">
              {summaryItems.map((item) => (
                <Metric
                  key={item.label}
                  label={item.label}
                  value={item.value}
                  detail={item.detail}
                  tone={'tone' in item ? item.tone : 'neutral'}
                  onClick={item.filter ? () => handleQuickStatusFilter(item.filter) : undefined}
                  ariaLabel={item.filter ? `${item.label} ${item.value}, filter` : undefined}
                />
              ))}
            </MetricStrip>
          </section>

          {activeTab === 'app' && selectedRowKeys.length > 0 && (
            <Card className="system-logs-selection-card" padding={3}>
              <Stack direction="horizontal" gap={2} align="center" justify="between" wrap="wrap">
                <Stack direction="horizontal" gap={2} align="center">
                  <Text weight="semibold">{selectedRowKeys.length} poll cycle(s) selected</Text>
                  <Button label="Clear selection" variant="ghost" size="sm" onClick={() => setSelectedRowKeys([])} />
                </Stack>
                <Stack direction="horizontal" gap={2}>
                  <Button label="Select cycles with errors" variant="secondary" size="sm" onClick={() => setSelectedRowKeys(pollGroups.filter((group) => group.hasError).map(pollKey))} />
                  <Button label="Export Selected (JSON)" variant="secondary" size="sm" onClick={() => void handleExport('selected', 'json')} />
                </Stack>
              </Stack>
            </Card>
          )}

          <div className="system-logs-filter-toolbar">
            <Selector label="Filter logs by status" isLabelHidden placeholder="Status" hasClear value={statusFilter || null} onChange={(value) => setStatusFilter(value || '')} options={[{ value: 'error', label: activeTab === 'access' ? '5xx / Errors' : 'With Errors' }, { value: 'warn', label: activeTab === 'access' ? '4xx / Warnings' : 'With Warnings' }, { value: 'ok', label: activeTab === 'access' ? 'Informational' : 'Healthy' }]} />
            <Selector label="Filter logs by level" isLabelHidden placeholder="Log Level" hasClear value={levelFilter || null} onChange={(value) => setLevelFilter(value || '')} options={[{ value: 'info', label: 'Info' }, { value: 'warn', label: 'Warning' }, { value: 'error', label: 'Error' }, { value: 'debug', label: 'Debug' }]} />
            <Selector label="Filter logs by error category" isLabelHidden placeholder={errorCategoryOptions.length === 0 ? 'No error categories' : 'Error Category'} hasClear isDisabled={errorCategoryOptions.length === 0} value={errorCategoryFilter || null} onChange={(value) => setErrorCategoryFilter(value || '')} options={errorCategoryOptions} />
            {activeTab === 'app' && <TextInput label="Filter logs by poll ID" isLabelHidden placeholder="Poll ID (e.g., 1252)" hasClear value={pollIdFilter} onChange={setPollIdFilter} />}
            <TextInput label={activeTab === 'app' ? 'Search log messages' : 'Search access log URL, method, or message'} isLabelHidden type="search" placeholder={activeTab === 'app' ? 'Search messages...' : 'Search URL, method, or message...'} hasClear value={searchFilter} onChange={setSearchFilter} />
            <div className="system-logs-filter-actions">
              {hasActiveFilters && <Button label="Clear Filters" variant="secondary" size="sm" onClick={handleClearFilters} />}
              <Button label={manualRefreshPending ? 'Refreshing…' : 'Refresh'} variant="secondary" size="sm" isLoading={manualRefreshPending} onClick={() => void fetchLogs({ manual: true, silent: true })} />
            </div>
          </div>

          <div className="full-bleed-table">
            <Card className="panel" padding={3}>
              {loading && (activeTab === 'app' ? pollGroups.length === 0 : accessLogs.length === 0) ? (
                <StatePanel glyph="connecting" tone="busy" size="compact" title="Loading logs" />
              ) : activeTab === 'app' ? (
                pollGroups.length === 0 ? (
                  emptyState('No poll cycles match these filters', 'Clear filters to see more results.', 'No application logs found')
                ) : (
                  <Stack gap={3}>
                    {slice(pollGroups).map((group) => {
                      const key = pollKey(group);
                      const errors = (group.logs ?? []).filter((log) => log.level === 'error').length;
                      const warnings = (group.logs ?? []).filter((log) => log.level === 'warn').length;
                      const health = group.hasError
                        ? { status: 'FAILED', label: 'Has errors', variant: 'error' as const }
                        : group.hasWarn
                          ? { status: 'WARNING', label: 'Warnings only', variant: 'warning' as const }
                          : { status: 'HEALTHY', label: 'Healthy', variant: 'neutral' as const };
                      const label = group.pollId === 'NO_POLL' ? 'Ungrouped logs' : `POLL #${group.pollId}`;
                      return (
                        <article key={key} aria-label={label}>
                          <Stack direction="horizontal" gap={3} align="center" wrap="wrap">
                            <CheckboxInput label={`Select ${label}`} isLabelHidden value={selectedRowKeys.includes(key)} onChange={(checked) => toggleSelected(key, checked)} />
                            <Stack gap={0}>
                              <Text type="code">{label}</Text>
                              <Text type="supporting" color="secondary">{(group.logs ?? []).length} step{(group.logs ?? []).length > 1 ? 's' : ''}</Text>
                            </Stack>
                            <Stack gap={0}>
                              <Text color="secondary">{formatDateTime(group.firstTimestamp)} → {formatDateTime(group.lastTimestamp)}</Text>
                              <Text type="supporting" color="secondary">Duration: {formatDuration(group.firstTimestamp, group.lastTimestamp)}</Text>
                            </Stack>
                            <Stack gap={0}>
                              <StatusBadge status={health.status} label={health.label} variant={health.variant} />
                              <Text type="supporting" color="secondary">
                                {errors} {errors === 1 ? 'error' : 'errors'} · {warnings} {warnings === 1 ? 'warning' : 'warnings'}
                                {typeof group.eventsProcessed === 'number' ? ` · ${group.eventsProcessed} events` : ''}
                                {typeof group.retriesProcessed === 'number' ? ` · ${group.retriesProcessed} retries` : ''}
                              </Text>
                            </Stack>
                          </Stack>
                          {(group.logs ?? []).length > 0 && (
                            <Collapsible defaultIsOpen={false} trigger={<Text type="supporting" color="secondary">{`Show steps for ${label}`}</Text>}>
                              <div className="system-log-expanded-row">{renderTimeline(group)}</div>
                            </Collapsible>
                          )}
                        </article>
                      );
                    })}
                    {pager(pollGroups.length, 'poll cycle')}
                  </Stack>
                )
              ) : accessLogs.length === 0 ? (
                emptyState('No access logs match these filters', 'Adjust or clear filters to widen the view.', 'No access logs found')
              ) : (
                <Stack gap={2}>
                  <RowTable<LogRecord>
                    label="Access logs"
                    rows={slice(accessLogs)}
                    rowKey={(record) => `${record.timestamp}-${record.message}`}
                    columns={[
                      { key: 'time', header: 'Time', render: (record) => <Text>{formatDateTime(record.timestamp)}</Text> },
                      { key: 'level', header: 'Level', render: (record) => renderLevelBadge(record.level) },
                      {
                        key: 'request',
                        header: 'Request',
                        width: 'minmax(0, 2.5fr)',
                        render: (record) => (
                          <Stack gap={0}>
                            <Text weight="semibold">{record.meta?.method || 'REQUEST'} {record.meta?.url || record.message}</Text>
                            <Text type="supporting" color="secondary">stream: {record.stream || 'access'}</Text>
                          </Stack>
                        ),
                      },
                      { key: 'status', header: 'Status', render: (record) => <Text>{record.meta?.status ?? '—'}</Text> },
                      { key: 'time-ms', header: 'Resp. time', render: (record) => <Text>{typeof record.meta?.responseTimeMs === 'number' ? `${record.meta.responseTimeMs} ms` : '—'}</Text> },
                    ]}
                  />
                  {pager(accessLogs.length, 'access log')}
                </Stack>
              )}
            </Card>
          </div>

          <TitledCard
            title="Clear log files"
            actions={<Button label="Clear log files" variant="destructive" size="sm" isDisabled={exportLoading || loading} onClick={() => setClearOpen(true)} />}
          >
            <Text color="secondary">Empties the application log and the access log for the whole gateway, in every organization. A copy is kept on the server.</Text>
          </TitledCard>
        </>
      )}
    </PageTemplate>
  );
}
