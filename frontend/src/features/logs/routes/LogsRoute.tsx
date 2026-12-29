import { Button as Action } from '@astryxdesign/core/Button';
import { MonitoringHeader, MonitoringRow } from '../../../components/common/ConsoleRows';
import { LoadingState, PartialState, UnknownOutcomeState } from '../../../components/common/ConsoleStates';
import { DeliveryRecord } from '../components/DeliveryRecord';
import { ReplayVerdict } from '../components/ReplayVerdict';
import { matchesStatus, replayCandidate, stopsReplay, wasNotSent } from '../utils/recovery';
import { readSafeConvenience, writeSafeConvenience } from '../../../utils/workspace-storage';
import { useCallback, useMemo, useRef, useState, useEffect, useLayoutEffect } from 'react';
import {
  App,
  Card,
  DatePicker,
  Input,
  Select,
  Space,
  Grid,
  Dropdown,
  Modal,
  Skeleton,
  Tooltip,
  Drawer,
} from '@/components/common/controls';
import { Icon as GatewayIcon } from '../../../components/common/Icon';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { logsCountLabel } from '../utils/countLabel';
import { exportDoneMessage, unitLabel } from '../utils/countUnits';
import { describeReplay, newOperationKey, summariseReplays, type ReplayResponse } from '../utils/replayOutcome';
import { extractIntegrationRevisionStamp, matchIntegrationRevision } from '../utils/revisionMatch';
import { ReplayConfirmModal } from '../components/ReplayConfirmModal';
import { outcomeLabel, requestKind, REQUEST_TITLES } from '../utils/outcomeLabel';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { ObjectInspector } from '../../../components/common/ObjectInspector';
import { OperationReceipt, useOperationReceipts } from '../../../components/common/OperationReceipt';
import { RetainedTabs, type RetainedTabItem } from '../../../components/common/RetainedTabs';
import { ModernTable } from '../../../components/common/ModernTable';
import type { ComponentProps } from 'react';
import { getStatusLabel, StatusBadge } from '../../../components/common/StatusBadge';
import { MetaTag } from '../../../components/common/MetaTag';
import { StatPillRow } from '../../../components/common/StatPillRow';
import { DeliveryFollowUpPanel, FollowUpTag } from '../components/DeliveryFollowUpPanel';
import { buildStageTabItems, StageSummaryTags } from '../../stages/components/DeliveryStageTabs';
import { DeliveryFlow } from '../../stages/components/DeliveryFlow';
import { isLiveStatus } from '../utils/liveRun';
import { LiveRunNotice } from '../../../components/common/LiveRunNotice';
import { checkAndReplay, getDeliveryStages, type StageRun, type StageState } from '../../../services/stages-api';
import { DeliveryFollowUpSummary } from '../components/DeliveryFollowUpSummary';
import { FollowUpChecks } from '../components/FollowUpChecks';
import { StatePanel } from '../../../components/common/StatePanel';
import { SearchInput } from '../../../components/common/ListControls';
import {
  getReplayEligibility,
  getLogs,
  getIntegrations,
  exportLogsToCsv,
  exportLogsToJson,
  exportSelectedLogs,
  getLogById,
  retryLog,
  bulkRetryLogs,
  bulkDeleteLogs,
  getEventTypes,
  getUIConfig,
  getUIConfigOverride,
  getLogStatsSummary,
  getDeliveryFollowUpStats,
  getIntegrationRevisions,
  type PaginatedResponse,
  getIntegrationCredentials,
  getInboundIntegrationCredentials,
} from '../../../services/api';
import type { DeliveryLog } from '../../../mocks/types';
import { formatDate, formatDateTimeWithSeconds, formatTime } from '../../../utils/format';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { getCallerInfo } from '../../../utils/caller';
import { CallerCard } from '../components/CallerCard';
import { createExportProgress } from '../../../utils/export-progress';
import { useDesignTokens, withAlpha, spacingToNumber, cssVar } from '../../../design-system/utils';
import { generateCurlCommand, revealHeader } from '../../../utils/curl';
import { usePermissions } from '../../../hooks/usePermissions';
import activityTracker, { ACTIVITY_EVENTS } from '../../../services/activity-tracker';
import { DeliveryTraceTimeline } from '../components/DeliveryTraceTimeline';
import { SourceEventPanel, hasSourceEvent } from '../components/SourceEventPanel';
import { usePaginatedTable } from '../../../hooks/usePaginatedTable';
import { useWorkspacePreferences } from '../../../hooks/useWorkspacePreferences';
import { SavedViewsMenu } from '../components/SavedViewsMenu';
import { filtersFromView, filtersToSave, rangeToSave, resolveViewRange } from '../utils/savedViews';
import { createSavedView, deleteSavedView, listSavedViews, type SavedView } from '../../../services/saved-views';
import { applyColumnPreferences, type WorkspaceFilters } from '../../../services/workspace-preferences';
import { ColumnPreferencesButton, type ColumnPreferenceOption } from '../../../components/common/ColumnPreferencesButton';
import { useAuth } from '../../../app/auth-context';
import { bodiesHiddenFor } from '../../../utils/permissions';
import { useTenant } from '../../../app/tenant-context';
import { Hl7LogPanel, isHl7LogLike } from '../components/Hl7LogPanel';
import { LogCodeViewer } from '../components/LogCodeViewer';
import { ReplayPayloadModal } from '../components/ReplayPayloadModal';
import dayjs, { type Dayjs } from 'dayjs';
import { Button } from '../../../components/common/LegacyButton';
import { Text } from '@astryxdesign/core/Text';
import { BulkRecoveryPanel } from '../components/BulkRecoveryPanel';
import { useObjectLink } from '../../../utils/object-links';

const { RangePicker } = DatePicker;

// Helper to get today's date range as ISO start/end
const getTodayDateRange = (): [string, string] => {
  const start = dayjs().startOf('day').toISOString();
  const end = dayjs().endOf('day').toISOString();
  return [start, end];
};

/** Last N days inclusive of today, as ISO start/end. */
const getRangeForLastDays = (days: number): [string, string] => [
  dayjs()
    .subtract(days - 1, 'day')
    .startOf('day')
    .toISOString(),
  dayjs().endOf('day').toISOString(),
];

const formatForCodeBlock = (value: unknown): string => {
  if (value === null || value === undefined) return 'No response body';
  try {
    // Partners often answer JSON on one long line: lay it out like any other JSON.
    const parsed = typeof value === 'string' && /^\s*[{[]/.test(value) ? JSON.parse(value) : value;
    return typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2);
  } catch (err) {
    return String(value);
  }
};

const maskSecret = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value) return null;
  if (value.length <= 4) return '****';
  return `${value.slice(0, 2)}${'*'.repeat(Math.max(4, value.length - 4))}${value.slice(-2)}`;
};

/** A script job that has not finished: its output is still being written and the drawer follows it. */
const isLiveScriptRun = (log: Partial<DeliveryLog> | null | undefined): boolean =>
  isScriptJobLogLike(log) && isLiveStatus(log?.status);

const FORCE_RETRY_TEXT =
  'After repeated failures the gateway pauses sending to a partner for a while. Force retry ignores that pause and sends the real message now. Use it only when you know the partner is working again. Only failed deliveries are sent.';

const LIVE_OUTPUT_POLL_MS = 3000;

const DAY_OF_WEEK_OPTIONS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SCHEDULED_TRIGGER_TYPES = new Set(['SCHEDULE', 'SCHEDULED']);
const LOG_COLUMN_OPTIONS: ColumnPreferenceOption[] = [
  { key: 'createdAt', label: 'Time' },
  { key: 'integrationName', label: 'Integration' },
  { key: 'direction', label: 'Flow' },
  { key: 'eventType', label: 'Event' },
  { key: 'status', label: 'Status' },
  { key: 'errorCategory', label: 'Category' },
  { key: 'responseStatus', label: 'HTTP Status' },
  { key: 'responseTimeMs', label: 'Latency' },
  { key: 'attemptCount', label: 'Attempts' },
  { key: 'actions', label: 'Actions' },
];
const PINNED_LOG_COLUMNS = ['createdAt', 'integrationName'];

const isScriptJobLogLike = (log: Partial<DeliveryLog> | null | undefined): boolean => {
  if (!log) return false;
  const config = (log as any).integrationConfig || {};
  return (
    String(log.direction || '').toUpperCase() === 'SCRIPT_JOB' ||
    String(log.httpMethod || '').toUpperCase() === 'SCRIPT_JOB' ||
    String(config.direction || '').toUpperCase() === 'SCRIPT_JOB' ||
    String(config.jobType || '').toUpperCase() === 'SCRIPT_JOB' ||
    (String(config.runtime || '').toUpperCase() === 'NODE_PROCESS' && Boolean(config.script))
  );
};

const getScriptLogs = (log: any): Array<{ level: string; message: string; ts: string }> => {
  const direct = log?.metadata?.scriptLogs;
  if (Array.isArray(direct) && direct.length > 0) return direct;

  const fromSteps = Array.isArray(log?.steps)
    ? log.steps.flatMap((step: any) => (Array.isArray(step?.metadata?.scriptLogs) ? step.metadata.scriptLogs : []))
    : [];
  return fromSteps;
};

const deriveDateRangeFromDays = (value: string | null): [string, string] | null => {
  const parsedDays = Number.parseInt(String(value || ''), 10);
  if (!Number.isFinite(parsedDays) || parsedDays <= 0) return null;
  const end = dayjs().endOf('day');
  const start =
    parsedDays <= 1
      ? dayjs().startOf('day')
      : dayjs()
          .subtract(parsedDays - 1, 'day')
          .startOf('day');
  return [start.toISOString(), end.toISOString()];
};

// Typing a date by hand is the slowest, most error-prone way to answer the
// questions people actually bring to this screen ("did it break today?",
// "what happened this week?"). One click covers almost all of them.
const DATE_RANGE_PRESETS = [
  {
    label: 'Today',
    value: () => [dayjs().startOf('day'), dayjs().endOf('day')] as [Dayjs, Dayjs],
  },
  {
    label: 'Yesterday',
    value: () => [dayjs().subtract(1, 'day').startOf('day'), dayjs().subtract(1, 'day').endOf('day')] as [Dayjs, Dayjs],
  },
  {
    label: 'Last 7 days',
    value: () => [dayjs().subtract(6, 'day').startOf('day'), dayjs().endOf('day')] as [Dayjs, Dayjs],
  },
  {
    label: 'Last 30 days',
    value: () => [dayjs().subtract(29, 'day').startOf('day'), dayjs().endOf('day')] as [Dayjs, Dayjs],
  },
  {
    label: 'This month',
    value: () => [dayjs().startOf('month'), dayjs().endOf('day')] as [Dayjs, Dayjs],
  },
];

const normalizeHourFilter = (value: string | null): string | undefined => {
  if (value == null || value === '') return undefined;
  const hour = Number.parseInt(String(value), 10);
  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return undefined;
  return String(hour);
};

const normalizeDayOfWeekFilter = (value: string | null): string | undefined => {
  if (value == null || value === '') return undefined;
  const raw = String(value).trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) {
    const numeric = Number.parseInt(raw, 10);
    if (numeric >= 0 && numeric <= 6) return DAY_OF_WEEK_OPTIONS[numeric];
    if (numeric >= 1 && numeric <= 7) return DAY_OF_WEEK_OPTIONS[(numeric + 6) % 7];
    return undefined;
  }
  const upper = raw.toUpperCase();
  return DAY_OF_WEEK_OPTIONS.find((day) => day.toUpperCase() === upper) || undefined;
};

const deriveFlowFilterFromParams = (direction: string | null, triggerType: string | null): string | undefined => {
  const normalizedDirection = direction ? String(direction).toUpperCase() : '';
  const normalizedTriggerType = triggerType ? String(triggerType).toUpperCase() : '';
  if (normalizedDirection === 'SCHEDULED' || SCHEDULED_TRIGGER_TYPES.has(normalizedTriggerType)) {
    return 'SCHEDULED';
  }
  if (['INBOUND', 'OUTBOUND', 'COMMUNICATION'].includes(normalizedDirection)) {
    return normalizedDirection;
  }
  return undefined;
};

interface ExecutionSpan {
  name: string;
  kind: string;
  status: 'ok' | 'error';
  duration?: number;
  startedAt?: number;
  method?: string;
  url?: string;
  statusCode?: number;
  authType?: string;
  attempt?: number;
  error?: string;
  message?: string;
  requestBody?: string;
  responseBody?: string;
  children?: ExecutionSpan[];
}

const TraceSpanRow = ({
  span,
  depth,
  totalDuration,
}: {
  span: ExecutionSpan;
  depth: number;
  totalDuration: number;
}) => {
  const [open, setOpen] = useState(false);
  const isError = span.status === 'error';
  const pct = Math.max(2, ((span.duration || 0) / (totalDuration || 1)) * 100);
  const hasDetail = span.requestBody || span.responseBody || span.error || span.message;
  return (
    <div className="logs-trace-span" style={{ paddingLeft: depth * 16 }}>
      <div className="logs-trace-span-row" data-interactive={hasDetail} onClick={() => hasDetail && setOpen((v) => !v)}>
        <span className="logs-trace-duration">{span.duration != null ? `${span.duration}ms` : ''}</span>
        {isError && <span aria-label="Span failed" className="logs-trace-error-dot" />}
        <Text type="code">{span.kind}</Text>
        <span className="logs-trace-name" data-error={isError}>
          {span.name}
          {span.method ? ` ${span.method}` : ''}
          {span.url ? <span className="logs-trace-url"> {span.url}</span> : null}
          {span.message ? <span className="console-text-secondary"> — {span.message}</span> : null}
          {span.statusCode != null ? (
            <Text
              type="code"
              className={span.statusCode >= 400 ? 'console-margin-left-2 console-text-error' : 'console-margin-left-2'}
            >
              {span.statusCode}
            </Text>
          ) : null}
          {span.authType ? <span className="logs-trace-metadata">[{span.authType}]</span> : null}
          {span.attempt != null ? <span className="logs-trace-metadata">attempt {span.attempt}</span> : null}
        </span>
        <div className="logs-trace-progress" data-kind={span.kind} data-error={isError}>
          <div className="logs-trace-progress-fill" style={{ width: `${pct}%` }} />
        </div>
      </div>
      {open && hasDetail && (
        <div className="logs-trace-span-details" data-kind={span.kind} data-error={isError}>
          {span.error && <div className="logs-trace-error-message">{span.error}</div>}
          {span.requestBody && (
            <div className="console-margin-bottom-1">
              <div className="logs-trace-section-label">Request</div>
              <pre className="logs-trace-code-preview">
                {typeof span.requestBody === 'string' ? span.requestBody : JSON.stringify(span.requestBody, null, 2)}
              </pre>
            </div>
          )}
          {span.responseBody && (
            <div>
              <div className="logs-trace-section-label">Response</div>
              <pre className="logs-trace-code-preview">
                {typeof span.responseBody === 'string' ? span.responseBody : JSON.stringify(span.responseBody, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
      {span.children?.map((ch, i) => (
        <TraceSpanRow key={i} span={ch} depth={depth + 1} totalDuration={totalDuration} />
      ))}
    </div>
  );
};

const TraceWaterfall = ({ spans }: { spans: ExecutionSpan[] }) => {
  const { spacing } = useDesignTokens();
  const totalDuration = spans.reduce((s, sp) => s + (sp.duration || 0), 0) || 1;
  return (
    <div className="console-padding-y-2">
      <div className="logs-trace-summary">
        <span>{spans.length} spans</span>
        <span>·</span>
        <span>total {spans.reduce((s, sp) => s + (sp.duration || 0), 0)}ms</span>
      </div>
      {spans.map((sp, i) => (
        <TraceSpanRow key={i} span={sp} depth={0} totalDuration={totalDuration} />
      ))}
    </div>
  );
};

export const LogsRoute = () => {
  const { orgId } = useTenant();
  const { user } = useAuth();
  return <DeliveryWorkspace key={`${orgId}-${user?.id}-${user?.role}`} />;
};

const DeliveryWorkspace = () => {
  const { spacing, token } = useDesignTokens();
  const { retryDLQ, exportLogs, deleteLogs, isSuperAdmin } = usePermissions();
  const { orgId } = useTenant();
  // cURL previews mask credentials by default — they get pasted into tickets.
  // Admins can reveal them to get a command that actually runs; deliberately
  // per-visit state, so it never persists into someone's next session.
  const [revealCredentials, setRevealCredentials] = useState(false);
  // The log only carries masked credentials; revealing fetches the real ones
  // from the audited, super-admin-only credentials endpoint.
  const [revealedConfig, setRevealedConfig] = useState<any>(null);

  // Revealing a credential is a deliberate exception to the default masking,
  // and the resulting command carries a working secret. Record who did it and
  // when. Flushed immediately rather than left in the batch queue — an audit
  // event that a closed tab can discard is not an audit event.
  const toggleRevealCredentials = async () => {
    if (revealCredentials) {
      setRevealCredentials(false);
      setRevealedConfig(null);
      return;
    }
    const integrationId = detailRecord?.integrationConfigId;
    if (!integrationId) return;
    try {
      const config =
        detailRecord?.direction === 'INBOUND'
          ? await getInboundIntegrationCredentials(String(integrationId))
          : await getIntegrationCredentials(String(integrationId));
      setRevealedConfig(config);
      setRevealCredentials(true);
      activityTracker.track({
        event: ACTIVITY_EVENTS.CREDENTIAL_REVEALED,
        metadata: {
          surface: 'delivery-log-curl',
          integrationId,
          integrationName: detailRecord?.integrationName ?? null,
          logId: detailRecord?.id ?? null,
          orgId,
        },
      });
      void activityTracker.flush();
    } catch (error) {
      msgApi.error(error instanceof Error ? error.message : 'Could not load the credentials');
    }
  };
  const colors = cssVar.legacy;
  const { user } = useAuth();
  const isPortalSession = !!(user as any)?.isPortalSession || user?.role === 'VIEWER';
  const bodiesHidden = bodiesHiddenFor(user);
  const { message: msgApi, modal } = App.useApp();
  const screens = Grid.useBreakpoint();
  const [topNavHeight, setTopNavHeight] = useState(64);
  const isNarrow = !screens.md;
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const [statusFilter, setStatusFilter] = useState<string | undefined>(() => searchParams.get('status') || undefined);
  const [integrationFilter, setIntegrationFilter] = useState<string | undefined>(
    () => searchParams.get('integrationId') || undefined
  );
  const [providerFilter, setProviderFilter] = useState<string | undefined>(
    () => searchParams.get('provider') || undefined
  );
  const [eventTypeFilter, setEventTypeFilter] = useState<string | undefined>(
    () => searchParams.get('eventType') || undefined
  );
  const [flowFilter, setFlowFilter] = useState<string | undefined>(() =>
    deriveFlowFilterFromParams(searchParams.get('direction'), searchParams.get('triggerType'))
  );
  const [errorCategoryFilter, setErrorCategoryFilter] = useState<string | undefined>(
    () => searchParams.get('errorCategory') || undefined
  );
  const [clientIpFilter, setClientIpFilter] = useState<string | undefined>(
    () => searchParams.get('clientIp') || undefined
  );
  const [hourFilter, setHourFilter] = useState<string | undefined>(() => normalizeHourFilter(searchParams.get('hour')));
  const [dayOfWeekFilter, setDayOfWeekFilter] = useState<string | undefined>(() =>
    normalizeDayOfWeekFilter(searchParams.get('dayOfWeek'))
  );
  const [dateRange, setDateRange] = useState<[string, string] | null>(() => {
    if (searchParams.get('dateRange') === 'all') return null;
    const s = searchParams.get('startDate');
    const e = searchParams.get('endDate');
    if (s && e) return [s, e];
    const derived = deriveDateRangeFromDays(searchParams.get('days'));
    if (derived) return derived;
    return getTodayDateRange();
  });
  const [searchInput, setSearchInput] = useState(() => searchParams.get('search') || '');
  const [search, setSearch] = useState(() => (searchParams.get('search') || '').trim());
  const updateSearch = (value: string) => {
    setSearchInput(value);
    setSearch(value.trim());
  };
  const [expandedLogDetails, setExpandedLogDetails] = useState<Record<string, DeliveryLog>>({});
  // What each delivery's pipeline stages did (runs with their requests), fetched with the details.
  const [stageDetails, setStageDetails] = useState<Record<string, { states: StageState[]; runs: StageRun[] }>>({});
  const [loadingDetails, setLoadingDetails] = useState<Record<string, boolean>>({});
  const [retryingLogs, setRetryingLogs] = useState<Record<string, boolean>>({});
  const [showColumns, setShowColumns] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [exportLoading, setExportLoading] = useState(false);
  const [showMoreFilters, setShowMoreFilters] = useState(
    () =>
      searchParams.has('eventType') ||
      searchParams.has('errorCategory') ||
      searchParams.has('clientIp') ||
      searchParams.has('hour') ||
      searchParams.has('dayOfWeek')
  );
  const [manualRefreshPending, setManualRefreshPending] = useState(false);
  const [datePickerOpen, setDatePickerOpen] = useState(false);

  // Ref to read current searchParams in sync effect without subscribing to changes
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;
  const hasInitialUrlFiltersRef = useRef(
    Boolean(
      searchParams.get('status') ||
        searchParams.get('integrationId') ||
        searchParams.get('provider') ||
        searchParams.get('eventType') ||
        searchParams.get('direction') ||
        searchParams.get('triggerType') ||
        searchParams.get('errorCategory') ||
        searchParams.get('clientIp') ||
        searchParams.get('hour') ||
        searchParams.get('dayOfWeek') ||
        searchParams.get('dateRange') ||
        searchParams.get('startDate') ||
        searchParams.get('endDate') ||
        searchParams.get('days') ||
        searchParams.get('search')
    )
  );
  const {
    preferences: workspacePrefs,
    isReady: workspacePrefsReady,
    updateFilters: saveWorkspaceFilters,
    updateColumns: saveWorkspaceColumns,
    setColumnVisibility,
    setColumnOrder,
    setColumnWidth,
    updateInspector: saveWorkspaceInspector,
    recordRecentlyViewed,
  } = useWorkspacePreferences('logs');
  const restoredWorkspacePrefsRef = useRef(false);
  const lastSavedFiltersRef = useRef<string | null>(null);

  useEffect(() => {
    if (!workspacePrefsReady || restoredWorkspacePrefsRef.current) return;
    restoredWorkspacePrefsRef.current = true;
    const saved = workspacePrefs.filters;
    lastSavedFiltersRef.current = JSON.stringify(saved);
    if (hasInitialUrlFiltersRef.current) return;
    if (typeof saved.status === 'string') setStatusFilter(saved.status);
    if (typeof saved.flow === 'string') setFlowFilter(saved.flow);
    if (typeof saved.provider === 'string') setProviderFilter(saved.provider);
    if (typeof saved.errorCategory === 'string') setErrorCategoryFilter(saved.errorCategory);
    if (typeof saved.hour === 'string') setHourFilter(normalizeHourFilter(saved.hour));
    if (typeof saved.dayOfWeek === 'string') setDayOfWeekFilter(normalizeDayOfWeekFilter(saved.dayOfWeek));
    if (saved.showMoreFilters === true) setShowMoreFilters(true);
  }, [workspacePrefs.filters, workspacePrefsReady]);

  const compatibleWorkspaceFilters = useMemo<WorkspaceFilters>(() => {
    const next: WorkspaceFilters = {};
    if (statusFilter) next.status = statusFilter;
    if (flowFilter) next.flow = flowFilter;
    if (providerFilter) next.provider = providerFilter;
    if (errorCategoryFilter) next.errorCategory = errorCategoryFilter;
    if (hourFilter) next.hour = hourFilter;
    if (dayOfWeekFilter) next.dayOfWeek = dayOfWeekFilter;
    if (showMoreFilters) next.showMoreFilters = true;
    return next;
  }, [statusFilter, flowFilter, providerFilter, errorCategoryFilter, hourFilter, dayOfWeekFilter, showMoreFilters]);

  useEffect(() => {
    if (!workspacePrefsReady || !restoredWorkspacePrefsRef.current) return;
    const serialized = JSON.stringify(compatibleWorkspaceFilters);
    if (serialized === lastSavedFiltersRef.current) return;
    lastSavedFiltersRef.current = serialized;
    saveWorkspaceFilters(compatibleWorkspaceFilters);
  }, [compatibleWorkspaceFilters, saveWorkspaceFilters, workspacePrefsReady]);

  const setDateRangeWithUrl = useCallback((nextRange: [string, string] | null) => {
    // dateRange is the single source of truth. The state-to-URL effect below
    // performs the URL update after React commits this value, avoiding a race
    // where an effect with the previous range could overwrite a direct update.
    setDateRange(nextRange);
  }, []);

  // Every filter above is seeded from the URL exactly once, at mount. That is
  // fine when you arrive from elsewhere, and silently broken when you are
  // already here: the failed-deliveries badge navigates to
  // /logs?status=FAILED&dateRange=all, the URL changes, and nothing on screen
  // moves. Navigations that mean to drive the filters carry an `applyFilters`
  // marker in router state — it changes only on a real navigation, so adopting
  // it here cannot loop against the state→URL sync effect below.
  const appliedFiltersAt = (location.state as { applyFilters?: number } | null)?.applyFilters;
  useEffect(() => {
    if (!appliedFiltersAt) return;
    const params = searchParamsRef.current;

    setStatusFilter(params.get('status') || undefined);
    setIntegrationFilter(params.get('integrationId') || undefined);
    setProviderFilter(params.get('provider') || undefined);
    setEventTypeFilter(params.get('eventType') || undefined);
    setFlowFilter(deriveFlowFilterFromParams(params.get('direction'), params.get('triggerType')));
    setErrorCategoryFilter(params.get('errorCategory') || undefined);
    setClientIpFilter(params.get('clientIp') || undefined);
    setHourFilter(normalizeHourFilter(params.get('hour')));
    setDayOfWeekFilter(normalizeDayOfWeekFilter(params.get('dayOfWeek')));
    setSearchInput(params.get('search') || '');
    setSearch((params.get('search') || '').trim());

    if (params.get('dateRange') === 'all') {
      setDateRange(null);
    } else {
      const start = params.get('startDate');
      const end = params.get('endDate');
      const derived = deriveDateRangeFromDays(params.get('days'));
      if (start && end) setDateRange([start, end]);
      else if (derived) setDateRange(derived);
    }
  }, [appliedFiltersAt]);

  // Sync state → URL only (one-way). Uses ref to read current URL params
  // without subscribing to changes, breaking the circular dependency that
  // caused filter resets during data refresh.
  useEffect(() => {
    const current = searchParamsRef.current;
    const nextParams = new URLSearchParams(current);

    const syncParam = (key: string, value?: string | null) => {
      if (value == null || value === '') {
        nextParams.delete(key);
        return;
      }
      nextParams.set(key, value);
    };

    syncParam('status', statusFilter);
    syncParam('integrationId', integrationFilter);
    syncParam('provider', providerFilter);
    syncParam('eventType', eventTypeFilter);
    syncParam('errorCategory', errorCategoryFilter);
    syncParam('clientIp', clientIpFilter);
    syncParam('hour', hourFilter);
    syncParam('dayOfWeek', dayOfWeekFilter);

    if (flowFilter === 'SCHEDULED') {
      nextParams.delete('direction');
      nextParams.set('triggerType', 'SCHEDULED');
    } else if (flowFilter) {
      nextParams.set('direction', flowFilter);
      nextParams.delete('triggerType');
    } else {
      nextParams.delete('direction');
      nextParams.delete('triggerType');
    }

    // A search can hold patient details, so typed text is never written to the address.
    if (current.has('search') && (current.get('search') || '').trim() !== search) nextParams.delete('search');

    nextParams.delete('days');
    if (dateRange?.[0] && dateRange?.[1]) {
      nextParams.delete('dateRange');
      nextParams.set('startDate', dateRange[0]);
      nextParams.set('endDate', dateRange[1]);
    } else if (dateRange === null) {
      nextParams.delete('startDate');
      nextParams.delete('endDate');
      nextParams.set('dateRange', 'all');
    }

    if (nextParams.toString() !== current.toString()) {
      setSearchParams(nextParams, { replace: true });
    }
  }, [
    setSearchParams,
    statusFilter,
    integrationFilter,
    providerFilter,
    eventTypeFilter,
    flowFilter,
    errorCategoryFilter,
    clientIpFilter,
    hourFilter,
    dayOfWeekFilter,
    search,
    dateRange,
  ]);

  // Clear selection when filters change to prevent data corruption
  useEffect(() => {
    setSelectedRowKeys([]);
  }, [
    statusFilter,
    integrationFilter,
    providerFilter,
    eventTypeFilter,
    flowFilter,
    errorCategoryFilter,
    clientIpFilter,
    hourFilter,
    dayOfWeekFilter,
    search,
    dateRange,
  ]);

  // Pagination with auto-reset on filter changes
  const { currentPage, pageSize, getPaginationConfig } = usePaginatedTable({
    defaultPageSize: 15,
    pageSizeOptions: ['10', '15', '25', '50', '100'],
    resetDeps: [
      orgId,
      statusFilter,
      integrationFilter,
      providerFilter,
      eventTypeFilter,
      flowFilter,
      errorCategoryFilter,
      clientIpFilter,
      hourFilter,
      dayOfWeekFilter,
      search,
      dateRange,
    ],
    syncWithUrl: true, // Enable URL params for bookmarkable pages
  });

  const logsQueryStaleTime = 30_000;

  const resolvedDirection =
    flowFilter === 'INBOUND'
      ? 'INBOUND'
      : flowFilter === 'OUTBOUND'
        ? 'OUTBOUND'
        : flowFilter === 'COMMUNICATION'
          ? 'COMMUNICATION'
          : undefined;
  const resolvedTriggerType = flowFilter === 'SCHEDULED' ? 'SCHEDULED' : undefined;
  const timezoneOffset = hourFilter || dayOfWeekFilter ? String(new Date().getTimezoneOffset()) : undefined;

  const resolvedDateRange = useMemo(() => {
    if (!dateRange?.[0] || !dateRange?.[1]) return null;
    return [dayjs(dateRange[0]).startOf('day').toISOString(), dayjs(dateRange[1]).endOf('day').toISOString()] as [
      string,
      string,
    ];
  }, [dateRange]);

  const {
    data: logsResponse,
    refetch: refetchLogs,
    isFetching: logsFetching,
    isError: logsError,
    error: logsErrorReason,
    dataUpdatedAt: logsUpdatedAt,
  } = useQuery<PaginatedResponse<DeliveryLog>>({
    queryKey: [
      'logs',
      orgId,
      statusFilter,
      integrationFilter,
      providerFilter,
      eventTypeFilter,
      flowFilter,
      errorCategoryFilter,
      clientIpFilter,
      hourFilter,
      dayOfWeekFilter,
      search,
      resolvedDateRange,
      currentPage,
      pageSize,
    ],
    queryFn: () =>
      getLogs({
        // Sent as is, including the Pending alias: the server filters before it paginates, so matches on any page appear.
        status: statusFilter,
        integrationId: integrationFilter,
        provider: providerFilter,
        eventType: eventTypeFilter,
        direction: resolvedDirection,
        triggerType: resolvedTriggerType,
        errorCategory: errorCategoryFilter,
        clientIp: clientIpFilter,
        hour: hourFilter,
        dayOfWeek: dayOfWeekFilter,
        timezoneOffset,
        search,
        dateRange: resolvedDateRange,
        page: currentPage,
        limit: pageSize,
        groupBy: 'message',
      }),
    staleTime: logsQueryStaleTime,
  });

  const logs = logsResponse?.data || [];
  const pagination = logsResponse?.pagination;
  const isInitialLogsLoading = logsFetching && !logsResponse;

  const { data: stats, refetch: refetchStats } = useQuery({
    queryKey: [
      'logs-stats-summary',
      orgId,
      integrationFilter,
      providerFilter,
      eventTypeFilter,
      flowFilter,
      errorCategoryFilter,
      clientIpFilter,
      hourFilter,
      dayOfWeekFilter,
      search,
      resolvedDateRange,
    ],
    queryFn: () =>
      getLogStatsSummary({
        integrationId: integrationFilter,
        provider: providerFilter,
        eventType: eventTypeFilter,
        direction: resolvedDirection,
        triggerType: resolvedTriggerType,
        errorCategory: errorCategoryFilter,
        clientIp: clientIpFilter,
        hour: hourFilter,
        dayOfWeek: dayOfWeekFilter,
        timezoneOffset,
        search,
        dateRange: resolvedDateRange,
        groupBy: 'message',
      }),
    staleTime: logsQueryStaleTime,
  });

  // Results of the follow-up script of the selected integration (nothing shown until there are some).
  const { data: followUpStats } = useQuery({
    enabled: Boolean(integrationFilter),
    queryKey: ['logs-follow-up-stats', orgId, integrationFilter, resolvedDateRange],
    queryFn: () =>
      getDeliveryFollowUpStats({
        integrationId: integrationFilter,
        dateRange: resolvedDateRange,
      }),
    staleTime: logsQueryStaleTime,
  });

  // Saved views for this list, scoped to the signed-in user and organization by the server.
  const { data: savedViewsData, refetch: refetchSavedViews } = useQuery({
    queryKey: ['saved-views', 'logs', orgId],
    queryFn: () => listSavedViews('logs'),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const applySavedView = (view: SavedView) => {
    const filters = filtersFromView(view);
    setStatusFilter(filters.status);
    setIntegrationFilter(filters.integrationId);
    setProviderFilter(filters.provider);
    setEventTypeFilter(filters.eventType);
    setFlowFilter(filters.flow);
    setErrorCategoryFilter(filters.errorCategory);
    setHourFilter(normalizeHourFilter(filters.hour ?? null));
    setDayOfWeekFilter(normalizeDayOfWeekFilter(filters.dayOfWeek ?? null));
    if (filters.eventType || filters.errorCategory || filters.hour || filters.dayOfWeek) setShowMoreFilters(true);
    setDateRangeWithUrl(resolveViewRange(view.dateRange));
    msgApi.success(`Opened view "${view.name}"`);
  };

  const saveCurrentView = async (name: string, shared: boolean) => {
    try {
      await createSavedView({
        list: 'logs',
        name,
        shared,
        filters: filtersToSave({
          status: statusFilter, integrationId: integrationFilter, provider: providerFilter, eventType: eventTypeFilter,
          flow: flowFilter, errorCategory: errorCategoryFilter, hour: hourFilter, dayOfWeek: dayOfWeekFilter,
        }),
        dateRange: rangeToSave(dateRange),
      });
      msgApi.success(`Saved view "${name}"`);
      void refetchSavedViews();
    } catch (error) {
      msgApi.error(error instanceof Error ? error.message : 'Could not save the view');
    }
  };

  const removeSavedView = async (view: SavedView) => {
    try {
      await deleteSavedView(view.id);
      msgApi.success(`Deleted view "${view.name}"`);
      void refetchSavedViews();
    } catch (error) {
      msgApi.error(error instanceof Error ? error.message : 'Could not delete the view');
    }
  };

  const { data: integrations = [] } = useQuery({
    queryKey: ['integrations', orgId],
    queryFn: () => getIntegrations(),
    staleTime: 5 * 60 * 1000, // integration list changes infrequently — don't re-fetch on every focus
  });
  const providerOptions = useMemo(() => {
    const options = new Map<string, string>();

    integrations.forEach((integration) => {
      const provider = String(integration.provider || '').trim();
      if (!provider) return;
      const key = provider.toLocaleLowerCase();
      if (!options.has(key)) options.set(key, provider);
    });

    // Keep a deep-linked value selectable even when the integration catalogue
    // is temporarily incomplete or the provider was removed after the link
    // was created. The server remains the source of truth for matching.
    const selectedProvider = String(providerFilter || '').trim();
    if (selectedProvider) {
      const key = selectedProvider.toLocaleLowerCase();
      if (!options.has(key)) options.set(key, selectedProvider);
    }

    return Array.from(options.values())
      .sort((left, right) => left.localeCompare(right))
      .map((provider) => ({ value: provider, label: provider }));
  }, [integrations, providerFilter]);
  const { data: eventTypes = [] } = useQuery<string[]>({
    queryKey: ['event-types', orgId],
    queryFn: getEventTypes,
    staleTime: 5 * 60 * 1000, // event types are static — re-fetch at most every 5 minutes
  });

  useLayoutEffect(() => {
    const topNav = document.querySelector('.product-top-nav');
    if (!topNav) return;

    const measure = () => setTopNavHeight(Math.ceil(topNav.getBoundingClientRect().height));
    measure();
    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(measure);
    observer.observe(topNav);
    return () => observer.disconnect();
  }, []);

  const showCallsFromIp = (ip: string) => {
    setClientIpFilter(ip);
    setShowMoreFilters(true);
    setDetailRecord(null);
  };

  const clearExportFilter = (key: string) => {
    switch (key) {
      case 'status':
        setStatusFilter(undefined);
        break;
      case 'flow':
        setFlowFilter(undefined);
        break;
      case 'integration':
        setIntegrationFilter(undefined);
        break;
      case 'provider':
        setProviderFilter(undefined);
        break;
      case 'eventType':
        setEventTypeFilter(undefined);
        break;
      case 'errorCategory':
        setErrorCategoryFilter(undefined);
        break;
      case 'clientIp':
        setClientIpFilter(undefined);
        break;
      case 'hour':
        setHourFilter(undefined);
        break;
      case 'dayOfWeek':
        setDayOfWeekFilter(undefined);
        break;
      case 'date':
        setDateRangeWithUrl(null);
        break;
      case 'search':
        updateSearch('');
        break;
      default:
        break;
    }
  };

  const exportFilterChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; onClear?: () => void }> = [];
    if (statusFilter) {
      const label =
        statusFilter === 'FAILED'
          ? 'Failed (including abandoned)'
          : statusFilter === 'QUEUED'
            ? 'Pending (queued)'
            : getStatusLabel(statusFilter);
      chips.push({
        key: 'status',
        label: `Status: ${label}`,
        onClear: () => clearExportFilter('status'),
      });
    }
    if (flowFilter) {
      const flowLabel =
        flowFilter === 'SCHEDULED'
          ? 'Scheduled'
          : flowFilter === 'INBOUND'
            ? 'Inbound'
            : flowFilter === 'COMMUNICATION'
              ? 'Communication'
              : 'Outbound';
      chips.push({
        key: 'flow',
        label: `Flow: ${flowLabel}`,
        onClear: () => clearExportFilter('flow'),
      });
    }
    if (integrationFilter) {
      const integrationName =
        integrations.find((wh) => wh.id === integrationFilter)?.name || integrationFilter;
      chips.push({
        key: 'integration',
        label: `Integration: ${integrationName}`,
        onClear: () => clearExportFilter('integration'),
      });
    }
    if (providerFilter) {
      chips.push({
        key: 'provider',
        label: `Provider: ${providerFilter}`,
        onClear: () => clearExportFilter('provider'),
      });
    }
    if (eventTypeFilter) {
      chips.push({
        key: 'eventType',
        label: `Event: ${eventTypeFilter}`,
        onClear: () => clearExportFilter('eventType'),
      });
    }
    if (errorCategoryFilter) {
      chips.push({
        key: 'errorCategory',
        label: `Error: ${errorCategoryFilter}`,
        onClear: () => clearExportFilter('errorCategory'),
      });
    }
    if (clientIpFilter) {
      chips.push({
        key: 'clientIp',
        label: `IP: ${clientIpFilter}`,
        onClear: () => clearExportFilter('clientIp'),
      });
    }
    if (hourFilter) {
      chips.push({
        key: 'hour',
        label: `Hour: ${hourFilter.padStart(2, '0')}:00`,
        onClear: () => clearExportFilter('hour'),
      });
    }
    if (dayOfWeekFilter) {
      chips.push({
        key: 'dayOfWeek',
        label: `Day: ${dayOfWeekFilter}`,
        onClear: () => clearExportFilter('dayOfWeek'),
      });
    }
    if (dateRange?.[0] && dateRange?.[1]) {
      const startLabel = formatDate(dateRange[0]);
      const endLabel = formatDate(dateRange[1]);
      chips.push({
        key: 'date',
        label: `Date: ${startLabel} → ${endLabel}`,
        onClear: () => clearExportFilter('date'),
      });
    }
    const trimmedSearch = search.trim();
    if (trimmedSearch) {
      const display = trimmedSearch.length > 28 ? `${trimmedSearch.slice(0, 28)}…` : trimmedSearch;
      chips.push({
        key: 'search',
        label: `Search: ${display}`,
        onClear: () => clearExportFilter('search'),
      });
    }
    return chips;
  }, [
    statusFilter,
    flowFilter,
    integrationFilter,
    providerFilter,
    eventTypeFilter,
    errorCategoryFilter,
    clientIpFilter,
    hourFilter,
    dayOfWeekFilter,
    dateRange,
    search,
    integrations,
  ]);

  // The server applied every filter before pagination; the page is shown as it came.
  const filtered = logs;

  // Feeds the empty state: naming the filters that produced "nothing" is what
  // turns a dead end into something the reader can act on.
  const activeFilterSummary = useMemo(
    () => exportFilterChips.map((chip) => chip.label).join(' · '),
    [exportFilterChips]
  );
  const visibleFilterChips = useMemo(() => {
    const isDefaultTodayRange = Boolean(
      dateRange?.[0] &&
        dateRange?.[1] &&
        dayjs(dateRange[0]).isSame(dayjs(), 'day') &&
        dayjs(dateRange[1]).isSame(dayjs(), 'day')
    );
    if (!isDefaultTodayRange) return exportFilterChips;
    return exportFilterChips.filter((chip) => chip.key !== 'date');
  }, [dateRange, exportFilterChips]);
  const isNarrowedToSingleDay = useMemo(
    () => Boolean(dateRange?.[0] && dateRange?.[1] && dayjs(dateRange[0]).isSame(dayjs(dateRange[1]), 'day')),
    [dateRange]
  );

  // A number on the button only when the server counted; otherwise the button says nothing about size.
  const exportCount = logsResponse?.totalUnknown ? null : (pagination?.total ?? filtered.length);
  const exportLabel =
    exportCount === null
      ? exportFilterChips.length > 0
        ? 'Export filtered'
        : 'Export'
      : exportFilterChips.length > 0
        ? `Export filtered (${exportCount.toLocaleString()})`
        : `Export (${exportCount.toLocaleString()})`;

  const handleExportCsv = async () => {
    const { onProgress, finish } = createExportProgress(msgApi, 'Export CSV');
    try {
      const result = await exportLogsToCsv(
        {
          status: statusFilter,
          integrationId: integrationFilter,
          provider: providerFilter,
          eventType: eventTypeFilter,
          direction: resolvedDirection,
          triggerType: resolvedTriggerType,
          errorCategory: errorCategoryFilter,
          clientIp: clientIpFilter,
          hour: hourFilter,
          dayOfWeek: dayOfWeekFilter,
          timezoneOffset,
          search: search || undefined,
          dateRange: resolvedDateRange || undefined,
        },
        { onProgress }
      );
      finish(exportDoneMessage(result?.written, 'deliveries'));
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Could not export the deliveries';
      finish(errorMessage, true);
    }
  };

  // One inspect surface. Expanding in place pushed the table off screen and
  // made comparing two deliveries a collapse-scroll-expand loop; the inspector
  // keeps the list in view and binds to the URL so Back/Escape returns to the row.
  const objectLink = useObjectLink(orgId);
  const queryClient = useQueryClient();
  const {
    receipts: operationReceipts,
    checkingIds: checkingReceiptIds,
    recordReceipt,
    checkReceipt,
    dismissReceipt,
  } = useOperationReceipts({ userId: user?.id, orgId, onSettled: receipt => {
    void refetchLogs();
    if (detailRecord?.id === receipt.logId) void handleRowExpand(true, detailRecord, true);
  } });
  const urlLogId = searchParams.get('logId') || undefined;
  const urlAttemptRaw = searchParams.get('attempt');
  const urlAttempt =
    urlAttemptRaw && Number.isFinite(Number(urlAttemptRaw)) && Number(urlAttemptRaw) > 0
      ? Number(urlAttemptRaw)
      : undefined;
  const [detailRecord, setDetailRecord] = useState<DeliveryLog | null>(null);
  const [correction, setCorrection] = useState<{ record: DeliveryLog; payload: unknown } | null>(null);
  const [inspectorWidth, setInspectorWidth] = useState(50);
  const restoredInspectorSizeRef = useRef(false);
  useEffect(() => {
    if (!workspacePrefsReady || restoredInspectorSizeRef.current) return;
    restoredInspectorSizeRef.current = true;
    const savedSize = workspacePrefs.inspector.size;
    if (typeof savedSize === 'number' && savedSize >= 40 && savedSize <= 65) {
      setInspectorWidth(savedSize);
    }
  }, [workspacePrefs.inspector.size, workspacePrefsReady]);
  const inspectorRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const lastAnchoredLogIdRef = useRef<string | null>(null);
  const lastAnchorKindRef = useRef<'attempt' | 'row'>('row');
  const pendingFocusRestoreRef = useRef<{ id: string; kind: 'attempt' | 'row' } | null>(null);
  const attemptedUrlInspectRef = useRef<Set<string>>(new Set());
  const splitInspector = Boolean(screens.xl);
  const closeDetail = () => {
    const anchoredId = detailRecord?.id || urlLogId || lastAnchoredLogIdRef.current;
    const anchorKind = urlAttempt ? 'attempt' : lastAnchorKindRef.current;
    if (anchoredId) {
      pendingFocusRestoreRef.current = { id: anchoredId, kind: anchorKind };
    }
    setDetailRecord(null);
    if (searchParamsRef.current.has('logId') || searchParamsRef.current.has('attempt')) {
      const nextParams = new URLSearchParams(searchParamsRef.current);
      nextParams.delete('logId');
      nextParams.delete('attempt');
      setSearchParams(nextParams);
    }
  };
  useEffect(() => {
    if (detailRecord || !pendingFocusRestoreRef.current) return;
    const { id, kind } = pendingFocusRestoreRef.current;
    if (openerRef.current && openerRef.current.isConnected) {
      pendingFocusRestoreRef.current = null;
      openerRef.current.focus();
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (!pendingFocusRestoreRef.current) return;
      const anchors = Array.from(document.querySelectorAll<HTMLElement>('[data-log-anchor]'));
      const attemptEl = anchors.find((el) => el.getAttribute('data-log-anchor') === id);
      const rowEl = Array.from(document.querySelectorAll<HTMLElement>('[data-row-key]')).find(
        (el) => el.getAttribute('data-row-key') === id
      );
      const rowButton = rowEl?.querySelector<HTMLElement>('.logs-open-delivery') ?? null;
      const target = kind === 'attempt' ? (attemptEl ?? rowButton) : (rowButton ?? attemptEl);
      if (target) {
        pendingFocusRestoreRef.current = null;
        target.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  });
  useEffect(() => {
    if (detailRecord && splitInspector) inspectorRef.current?.focus();
  }, [Boolean(detailRecord), splitInspector]);
  // Revealed credentials belong to one integration: hide them when another log opens.
  useEffect(() => {
    setRevealCredentials(false);
    setRevealedConfig(null);
  }, [detailRecord?.id]);

  const openDeliveryDetail = async (record: DeliveryLog) => {
    // Focus goes back to what opened the panel; a click on plain row text focuses nothing, so the row's own button is found on close.
    const focused = document.activeElement as HTMLElement | null;
    if (!focused?.closest('.logs-inspector, .logs-detail-drawer')) {
      openerRef.current = focused?.closest('[data-row-key]') ? focused : null;
    }
    lastAnchoredLogIdRef.current = record.id;
    lastAnchorKindRef.current = 'row';
    setDetailRecord(record);
    if (searchParamsRef.current.get('logId') !== record.id || searchParamsRef.current.has('attempt')) {
      const nextParams = new URLSearchParams(searchParamsRef.current);
      nextParams.set('logId', record.id);
      nextParams.delete('attempt');
      setSearchParams(nextParams);
    }
    recordRecentlyViewed({
      id: String(record.id),
      type: 'delivery',
      title: record.integrationName || 'Delivery',
      subtitle: record.eventType || getStatusLabel(record.status),
      path: `/logs/${encodeURIComponent(String(record.id))}`,
    });
    if (!expandedLogDetails[record.id]) {
      await handleRowExpand(true, record);
    }
  };

  useEffect(() => {
    if (!urlLogId) {
      setDetailRecord((current) => (current ? null : current));
      return;
    }
    lastAnchoredLogIdRef.current = urlLogId;
    lastAnchorKindRef.current = urlAttempt ? 'attempt' : 'row';
    const fromPage = filtered.find((item) => item.id === urlLogId);
    const fromExpanded = expandedLogDetails[urlLogId];
    const resolved = fromExpanded || fromPage || ({ id: urlLogId } as DeliveryLog);
    setDetailRecord((current) => (current?.id === urlLogId ? current : resolved));
    if (!fromExpanded && !loadingDetails[urlLogId] && !attemptedUrlInspectRef.current.has(urlLogId)) {
      attemptedUrlInspectRef.current.add(urlLogId);
      void handleRowExpand(true, resolved);
    }
  }, [urlLogId, urlAttempt, filtered, expandedLogDetails, loadingDetails]);

  const inspectedFullLog = detailRecord ? expandedLogDetails[detailRecord.id] || detailRecord : null;
  const canOperate = !isPortalSession && Boolean(user && ['SUPER_ADMIN', 'ADMIN', 'ORG_ADMIN', 'INTEGRATION_EDITOR'].includes(user.role));
  const [notices, setNotices] = useState<Record<string, string>>({});
  const [checkedLogs, setCheckedLogs] = useState<Record<string, boolean>>({});
  const sending = useRef(new Set<string>());
  const lockKey = (id: string) => `delivery-recovery.${user?.id}.${orgId}.${id}`;
  const checkLockKey = (id: string) => `delivery-recovery-check.${user?.id}.${orgId}.${id}`;
  const noticeFor = (id: string) => notices[id] || (user?.id && readSafeConvenience<boolean>(lockKey(id)) ? 'Outcome unknown' : '');
  const receiptFor = (id: string) => operationReceipts.find(item => item.logId === id);
  const locked = (id: string) => Boolean(noticeFor(id)) || stopsReplay(receiptFor(id));
  const checkLocked = (id: string) =>
    Boolean(checkedLogs[id]) ||
    (user?.id ? Boolean(readSafeConvenience<boolean>(checkLockKey(id))) : false) ||
    receiptFor(id)?.state === 'running' ||
    receiptFor(id)?.result?.partner === 'accepted';
  const policy = useQuery({
    queryKey: ['delivery-policy', orgId, user?.id, inspectedFullLog?.id],
    queryFn: () => getReplayEligibility(inspectedFullLog!.id),
    enabled: Boolean(canOperate && inspectedFullLog && expandedLogDetails[inspectedFullLog.id] &&
      replayCandidate(inspectedFullLog) && !isScriptJobLogLike(inspectedFullLog)),
    retry: false,
  });
  const selected = filtered.filter(row => selectedRowKeys.includes(row.id));
  const selectionChecks = useQueries({
    queries: selected.map(row => ({
      queryKey: ['delivery-policy', orgId, user?.id, row.id],
      queryFn: () => getReplayEligibility(row.id),
      enabled: canOperate && replayCandidate(row) && !locked(row.id) && !isScriptJobLogLike(row),
      retry: false,
    })),
  });
  const canRetrySelection = canOperate && selected.length === selectedRowKeys.length && selected.every((row, i) => {
    const check = selectionChecks[i];
    return replayCandidate(row) && !isScriptJobLogLike(row) && !locked(row.id) && !retryingLogs[row.id] &&
      row.partnerOutcome !== 'unknown' && !check.isFetching && !check.isError &&
      check.data?.eligible && check.data.verdict === 'safe' && check.data.requires.length === 0;
  });
  const inspectedIntegrationId = inspectedFullLog?.integrationConfigId
    ? String(inspectedFullLog.integrationConfigId)
    : '';
  const inspectedRevisionStamp = detailRecord
    ? extractIntegrationRevisionStamp(
        stageDetails[detailRecord.id]?.runs,
        (inspectedFullLog as { integrationRevision?: string | number | null } | null)?.integrationRevision,
        urlAttempt
      )
    : null;
  const revisionsQuery = useQuery({
    queryKey: ['integration-history', orgId, inspectedIntegrationId],
    queryFn: () =>
      typeof getIntegrationRevisions === 'function'
        ? getIntegrationRevisions(inspectedIntegrationId)
        : Promise.resolve(null),
    enabled: Boolean(
      detailRecord &&
        inspectedIntegrationId &&
        inspectedRevisionStamp !== null &&
        inspectedRevisionStamp !== undefined &&
        typeof getIntegrationRevisions === 'function'
    ),
    retry: false,
  });
  const matchedInspectorRevision = matchIntegrationRevision(revisionsQuery.data?.revisions, inspectedRevisionStamp);

  // Triage is rarely one delivery — it is walking a run of them. Stepping
  // through the loaded page from inside the drawer beats closing, finding your
  // place, and opening the next one.
  const detailIndex = detailRecord ? filtered.findIndex((row) => row.id === detailRecord.id) : -1;

  // j/k and the arrow keys walk the run without reaching for the mouse. Ignored
  // while typing, so the search box and the date field keep their own keys.
  useEffect(() => {
    if (!detailRecord) return;
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      if (event.defaultPrevented || correction || !el?.closest('.logs-inspector, .logs-detail-drawer')) return;
      if (el.closest('input, textarea, select, [role="tablist"], [role="slider"], [contenteditable="true"]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault();
        stepDetail(1);
      } else if (event.key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault();
        stepDetail(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const stepDetail = (offset: number) => {
    if (detailIndex < 0) return;
    const next = filtered[detailIndex + offset];
    if (next) void openDeliveryDetail(next);
  };

  const handleRowExpand = async (expanded: boolean, record: DeliveryLog, refresh = false) => {
    if (expanded && (refresh || !expandedLogDetails[record.id])) {
      setLoadingDetails((prev) => ({ ...prev, [record.id]: true }));
      try {
        const [fullLog, stages] = await Promise.all([
          getLogById(record.id),
          // Stage runs are extra detail: a failure here must not hide the log.
          bodiesHidden ? null : getDeliveryStages(record.id).catch(() => null),
        ]);
        if (fullLog) {
          setExpandedLogDetails((prev) => ({ ...prev, [record.id]: fullLog }));
        }
        if (stages) {
          setStageDetails((prev) => ({ ...prev, [record.id]: stages }));
        }
      } catch (error) {
        msgApi.error(`Could not load this delivery. ${error instanceof Error ? error.message : 'Try again.'}`);
      } finally {
        setLoadingDetails((prev) => ({ ...prev, [record.id]: false }));
      }
    }
  };

  const refreshRecord = (record: DeliveryLog) => {
    void queryClient.invalidateQueries({ queryKey: ['delivery-trace', orgId, record.id] });
    void handleRowExpand(true, record, true);
    void refetchLogs();
    void refetchStats();
    if (inspectedFullLog?.id === record.id) void policy.refetch();
  };

  const [replayAsk, setReplayAsk] = useState<{ record: DeliveryLog; force: boolean; verify?: boolean } | null>(null);

  // The outcome is not known, so Retry stays off for this delivery, across navigation as well.
  const lockRetry = (id: string, message: string) => {
    setNotices(prev => ({ ...prev, [id]: message }));
    if (user?.id) writeSafeConvenience(lockKey(id), true);
  };

  /** Sends once. Answers null when the partner accepted it, otherwise what to tell the person. */
  const handleRetry = async (record: DeliveryLog, options: {
    force: boolean; confirmChangedTarget?: boolean; verify?: boolean; payload?: unknown; reason?: string; quiet?: boolean;
  }): Promise<string | null> => {
    const { id } = record;
    // Lock synchronously, before React renders a disabled button. A transport
    // failure has no receipt id, so keep the block across navigation as well.
    const isBlocked = options.verify ? checkLocked(id) : locked(id);
    if (!canOperate || sending.current.has(id) || isBlocked || !replayCandidate(record)) {
      return isBlocked
        ? 'The result of an earlier retry is not known yet. Check with the partner before sending again.'
        : 'This delivery cannot be sent again right now. Nothing was sent.';
    }
    sending.current.add(id);
    setRetryingLogs(prev => ({ ...prev, [id]: true }));
    const remember = (message: string, { verifiedCheck = false }: { verifiedCheck?: boolean } = {}) => {
      lockRetry(id, message);
      if (verifiedCheck) {
        setCheckedLogs(prev => ({ ...prev, [id]: true }));
        if (user?.id) writeSafeConvenience(checkLockKey(id), true);
      }
    };
    try {
      if (options.verify) {
        const check = await checkAndReplay(id, {
          reason: 'Check partner status before replay',
          confirmChangedTarget: options.confirmChangedTarget,
        });
        // This endpoint returns a verification run, not a partner acceptance or replay receipt.
        remember(
          check.replayed
            ? `Partner check passed. Replay ran. ${check.runId ? `Check reference ${check.runId}.` : ''}`
            : 'Outcome unknown',
          { verifiedCheck: true }
        );
      } else {
        const response = await retryLog(id, {
          force: options.force,
          reason: options.reason || (options.force ? 'Force retry from UI' : 'Manual retry from UI'),
          operationKey: newOperationKey(),
          confirmChangedTarget: options.confirmChangedTarget,
          payload: options.payload,
        });
        recordReceipt(id, response);
        const { tone, text } = describeReplay(response);
        const accepted = response.state === 'completed' && response.result?.partner === 'accepted';
        if (accepted || !options.quiet) msgApi[tone](text);
        refreshRecord(record);
        return accepted ? null : text;
      }
      refreshRecord(record);
      return null;
    } catch (error) {
      const refusal = error as { code?: string; message?: string };
      if (refusal.code === 'PROVIDER_HAS_MESSAGE' || refusal.code === 'UNVERIFIED') {
        remember(refusal.message || 'Partner status could not be confirmed. Nothing was sent.', {
          verifiedCheck: Boolean(options.verify),
        });
        return refusal.message || 'Nothing was sent.';
      }
      if (wasNotSent(error)) {
        const text = `Not sent. ${refusal.message || 'The gateway refused this retry.'}`;
        if (!options.quiet) msgApi.error(text);
        refreshRecord(record);
        return text;
      }
      remember('Outcome unknown', { verifiedCheck: Boolean(options.verify) });
      return 'There was no answer, so the message may have been sent. Check with the partner before sending again.';
    } finally {
      sending.current.delete(id);
      setRetryingLogs(prev => ({ ...prev, [id]: false }));
    }
  };

  // The editors stay open, with the correction, until the partner accepted it.
  const sendCorrection = async (record: DeliveryLog, options: { payload: unknown; reason: string; force: boolean }) => {
    const problem = await handleRetry(record, { ...options, quiet: true });
    if (problem) throw new Error(problem);
  };

  const confirmForceRetry = (record: DeliveryLog) => setReplayAsk({ record, force: true });

  // Bulk retry handler
  const handleBulkRetry = () => {
    if (selectedRowKeys.length === 0) {
      msgApi.warning('Please select deliveries to retry.');
      return;
    }

    modal.confirm({
      title: `Retry ${selectedRowKeys.length} selected ${selectedRowKeys.length === 1 ? 'delivery' : 'deliveries'}?`,
      content: 'This sends real messages to the partner again. Only failed deliveries are sent.',
      okText: 'Retry',
      cancelText: 'Cancel',
      onOk: async () => {
        try {
          const result = await bulkRetryLogs(selectedRowKeys.map((k) => String(k)));
          if (result.retriedCount > 0) {
            msgApi.success(`${result.retriedCount} waiting to be sent again`);
          }
          // The server's replay policy decides each log; say why the others were left alone.
          const skipped = result.skipped || [];
          if (skipped.length > 0) {
            const first = skipped[0]?.reasons?.[0];
            msgApi.warning(`${skipped.length} not retried${first ? `: ${first}` : ''}`);
          } else if (result.retriedCount < selectedRowKeys.length) {
            msgApi.info(`${selectedRowKeys.length - result.retriedCount} not retried because they are no longer failed`);
          }
          setSelectedRowKeys([]);
        } catch (error) {
          const reason = error instanceof Error ? error.message : 'The gateway did not answer.';
          msgApi.error(
            wasNotSent(error)
              ? `Nothing was retried. ${reason}`
              : `Could not confirm the retry, so some may already be waiting to be sent. ${reason}`
          );
        } finally {
          void refetchLogs();
          void refetchStats();
        }
      },
    });
  };

  const handleBulkForceRetry = () => {
    if (selectedRowKeys.length === 0) {
      msgApi.warning('Please select deliveries to force retry.');
      return;
    }

    modal.confirm({
      title: `Force retry ${selectedRowKeys.length} selected ${selectedRowKeys.length === 1 ? 'delivery' : 'deliveries'}?`,
      content: FORCE_RETRY_TEXT,
      okText: 'Force retry',
      okType: 'danger',
      cancelText: 'Cancel',
      onOk: async () => {
        const logIds = selectedRowKeys.map((k) => String(k));
        const nextRetrying = logIds.reduce<Record<string, boolean>>((acc, id) => {
          acc[id] = true;
          return acc;
        }, {});
        setRetryingLogs((prev) => ({ ...prev, ...nextRetrying }));

        try {
          const results = await Promise.allSettled(
            logIds.map((id) => retryLog(id, { force: true, reason: 'Force retry from UI', operationKey: newOperationKey() }))
          );
          // One line that counts every outcome, from each log's own answer.
          const answers = results.map((result, index): ReplayResponse | Error => {
            const id = logIds[index];
            if (result.status === 'fulfilled') {
              if (stopsReplay({ ...result.value, logId: id }) && result.value.result?.partner !== 'accepted') recordReceipt(id, result.value);
              return result.value;
            }
            if (wasNotSent(result.reason)) return result.reason instanceof Error ? result.reason : new Error('Not sent');
            lockRetry(id, 'Outcome unknown');
            return { operationId: '', state: 'outcome_unknown' };
          });
          const { tone, text } = summariseReplays(answers);
          const refusal = answers.find((answer): answer is Error => answer instanceof Error);
          msgApi[tone](refusal ? `${text}. ${refusal.message}` : text);
          setSelectedRowKeys([]);
          void refetchLogs();
          void refetchStats();
        } finally {
          const resetRetrying = logIds.reduce<Record<string, boolean>>((acc, id) => {
            acc[id] = false;
            return acc;
          }, {});
          setRetryingLogs((prev) => ({ ...prev, ...resetRetrying }));
        }
      },
    });
  };

  // Bulk delete handler
  const handleBulkDelete = () => {
    modal.confirm({
      title: 'Delete selected deliveries',
      content: `Permanently delete ${selectedRowKeys.length} deliveries? This action cannot be undone.`,
      okText: 'Delete',
      okType: 'danger',
      cancelText: 'Cancel',
      onOk: async () => {
        try {
          const result = await bulkDeleteLogs(selectedRowKeys.map((k) => String(k)));
          msgApi.success(`${result.deletedCount} deleted`);
          setSelectedRowKeys([]);
          refetchLogs();
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : 'Could not delete the deliveries';
          msgApi.error(errorMessage);
        }
      },
    });
  };

  // Export handler with format and scope (ALL SERVER-SIDE)
  const handleExport = async (exportType: 'all' | 'selected' | 'filtered', format: 'csv' | 'json') => {
    if (exportLoading) return;

    const filters = {
      status: statusFilter,
      integrationId: integrationFilter,
      provider: providerFilter,
      eventType: eventTypeFilter,
      direction: resolvedDirection,
      triggerType: resolvedTriggerType,
      errorCategory: errorCategoryFilter,
      clientIp: clientIpFilter,
      hour: hourFilter,
      dayOfWeek: dayOfWeekFilter,
      timezoneOffset,
      search: search || undefined,
      dateRange: dateRange || undefined,
    };

    // Calculate count before export
    let count = 0;
    if (exportType === 'selected') {
      if (selectedRowKeys.length === 0) {
        msgApi.warning('Please select deliveries to export');
        return;
      }
      count = selectedRowKeys.length;
    } else {
      count = exportType === 'all' ? logs.length : filtered.length;
    }

    // Warn for large exports (>10,000 records)
    if (count > 10000) {
      modal.confirm({
        title: 'Large Export Warning',
        content: `You're about to export ${count.toLocaleString()} deliveries. This may take several minutes and could result in a very large file. Continue?`,
        okText: 'Yes, Export',
        cancelText: 'Cancel',
        onOk: async () => {
          await performExport(exportType, format, filters, count);
        },
      });
      return;
    }

    // Proceed with export for smaller datasets
    await performExport(exportType, format, filters, count);
  };

  const performExport = async (
    exportType: 'all' | 'selected' | 'filtered',
    format: 'csv' | 'json',
    filters: any,
    count: number
  ) => {
    const { onProgress, finish } = createExportProgress(msgApi, `Export ${format.toUpperCase()}`);
    try {
      setExportLoading(true);

      if (exportType === 'selected') {
        // Server-side export for selected logs
        const result = await exportSelectedLogs(selectedRowKeys as string[], format, {
          onProgress,
        });
        finish(exportDoneMessage(result?.written, 'deliveries'));
      } else {
        // For all/filtered, use backend export
        const result =
          format === 'csv'
            ? await exportLogsToCsv(exportType === 'all' ? {} : filters, { onProgress })
            : await exportLogsToJson(exportType === 'all' ? {} : filters, { onProgress });
        finish(exportDoneMessage(result?.written, 'deliveries'));
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Could not export the deliveries';
      finish(errorMessage, true);
    } finally {
      setExportLoading(false);
    }
  };

  // Row selection config
  useEffect(() => {
    const visible = new Set(filtered.map(row => row.id));
    setSelectedRowKeys(keys => keys.every(key => visible.has(String(key))) ? keys : keys.filter(key => visible.has(String(key))));
  }, [logsResponse]);

  const rowSelection = {
    getTitleCheckboxProps: () => ({ 'aria-label': 'Select this page' }),
    selectedRowKeys,
    onChange: (newSelectedRowKeys: React.Key[]) => {
      setSelectedRowKeys(newSelectedRowKeys);
    },
  };

  const copyToClipboard = async (text: string) => {
    const copied = await copyTextToClipboard(text);
    if (copied) {
      msgApi.success('Copied to clipboard');
    } else {
      msgApi.error('Failed to copy');
    }
  };

  const [recoveryRequest, setRecoveryRequest] = useState<string[] | null>(null);
  const confirmRetry = (record: DeliveryLog) => setReplayAsk({ record, force: false });

  const handleManualRefresh = async () => {
    setManualRefreshPending(true);
    try {
      if (detailRecord) void handleRowExpand(true, detailRecord, true);
      await Promise.all([refetchLogs(), refetchStats()]);
    } finally {
      setManualRefreshPending(false);
    }
  };

  // Shared by the details drawer. This was inline in expandedRowRender; the
  // drawer reuses it verbatim so the two can never drift apart in what they
  // can show (cURL, response, HL7, provider, script logs, replay).
  const renderDeliveryDetail = (record: DeliveryLog) => {
    const loaded = expandedLogDetails[record.id];
    if (!loaded) return loadingDetails[record.id] ? <LoadingState /> : (
      <Action label="Reload delivery" onClick={() => void handleRowExpand(true, record)} />
    );
    const notice = noticeFor(record.id);
    const receipt = receiptFor(record.id);
    const noMatch = statusFilter && (!matchesStatus(loaded, statusFilter) ||
      (statusFilter === 'FAILED' && receipt?.result?.partner === 'accepted' && detailIndex < 0 && !logsFetching && !logsError));
    const nextFailure = filtered.find(item => item.id !== record.id && matchesStatus(item, 'FAILED'));
    const summary = <>
      {noMatch && <div role="status" className="delivery-record__filter-banner">
        <Text>No longer matches this filter</Text>
        {statusFilter === 'FAILED' && nextFailure && <Action size="sm" label="Next failure"
          onClick={() => void openDeliveryDetail(nextFailure)} />}
      </div>}
      {receipt && <OperationReceipt receipt={receipt} checking={Boolean(checkingReceiptIds[receipt.operationId])}
        onCheckStatus={() => void checkReceipt(receipt)} />}
      {notice === 'Outcome unknown' && loaded.status !== 'SUCCESS' && loaded.partnerOutcome !== 'accepted'
        ? <UnknownOutcomeState onCheckStatus={() => refreshRecord(record)} />
        : notice && notice !== 'Outcome unknown' && <Text role="status">{notice}</Text>}
      <DeliveryRecord log={loaded} orgId={orgId} runs={stageDetails[record.id]?.runs} restricted={bodiesHidden}
        revision={matchedInspectorRevision?.revision ?? (typeof inspectedRevisionStamp === 'number' ? inspectedRevisionStamp : undefined)}
        hasRevisionLink={Boolean(!bodiesHidden && matchedInspectorRevision && loaded.integrationConfigId)}
        attempt={urlAttempt}
        onCopy={() => void copyToClipboard(new URL(objectLink({ type: 'delivery', id: record.id, attempt: urlAttempt }), window.location.href).href)} />
      {canOperate && replayCandidate(loaded) && !isScriptJobLogLike(loaded) && !checkLocked(record.id) && (
        policy.isError || policy.data?.verdict === 'blocked' || (policy.isFetching && !locked(record.id))
          ? <ReplayVerdict eligibility={policy.data} failed={policy.isError} loading={policy.isFetching}
              confirmed={false} onConfirmChange={() => undefined} />
          : null
      )}
    </>;
    if (bodiesHidden) return summary;
    const fullLog = loaded;
    const isLoading = loadingDetails[record.id];
    const integrationConfig = fullLog.integrationConfig;
    const isScriptJobLog = isScriptJobLogLike(fullLog);
    const scriptLogs = getScriptLogs(fullLog);
    const hasScriptLogs = Array.isArray(scriptLogs) && scriptLogs.length > 0;
    const isLiveRun = isLiveScriptRun(fullLog);
    // A running job gets its output tab straight away, even before the first line, so it is there to watch.
    const showScriptTab = hasScriptLogs || isLiveRun;
    // A skipped delivery never sent a request: no HTTP status, no
    // cURL — what the operator needs is the event that was skipped.
    const isSkippedLog = fullLog.status === 'SKIPPED';
    const showSourceEvent = hasSourceEvent(fullLog);
    const stageTabs = buildStageTabItems(stageDetails[record.id]);
    const stateColor = isSkippedLog ? colors.warning : colors.error;
    // Script jobs have no real HTTP request to reconstruct — there's no
    // targetUrl/payload, so generateCurlCommand would just produce a
    // meaningless `curl -X POST "" -d '{}'`. Show the script's actual
    // console output instead (see 'script-logs' tab below).
    // Keys revealed for one integration must never be filled into another one's command.
    const revealedHere = revealCredentials && revealedConfig && String(revealedConfig.id) === String(fullLog.integrationConfigId);
    const curlConfig = revealedHere ? revealedConfig : fullLog.integrationConfig;
    const curlCommand =
      !isScriptJobLog && !isSkippedLog && curlConfig
        ? generateCurlCommand(curlConfig, fullLog.requestPayload, fullLog.requestHeaders, {
            direction: fullLog.direction,
            request: (fullLog as any).request,
            orgId: (fullLog as any).orgId,
            inboundRequestHeaders: (fullLog as any).inboundRequestHeaders,
            revealCredentials: Boolean(revealedHere),
          })
        : null;
    const isInboundLog = fullLog.direction === 'INBOUND';
    const outboundCurlCommand = (() => {
      if (!isInboundLog || !fullLog.requestHeaders || !fullLog.targetUrl) return null;
      // Merge stored outbound headers with resolved customHeaders.
      // requestHeaders only stores Authorization + Content-Type; custom headers
      // (x-partner-id, x-partner-name etc.) need to be re-resolved from inboundRequestHeaders.
      const mergedHeaders: Record<string, unknown> = {
        ...(fullLog.requestHeaders as Record<string, unknown>),
      };
      const customHdrs = (fullLog.integrationConfig as any)?.customHeaders || {};
      const callerHdrs = ((fullLog as any).inboundRequestHeaders || {}) as Record<string, unknown>;
      const lowerCaller: Record<string, string> = {};
      Object.entries(callerHdrs).forEach(([k, v]) => {
        lowerCaller[k.toLowerCase()] = String(v);
      });
      const storedLower = new Set(Object.keys(mergedHeaders).map((k) => k.toLowerCase()));
      Object.entries(customHdrs).forEach(([name, value]) => {
        // Newer logs store the value actually sent upstream; keep it over a placeholder.
        if (storedLower.has(name.toLowerCase())) return;
        const resolved = String(value).replace(
          /\{\{(\w+)\}\}/g,
          (_, k: string) => lowerCaller[k.toLowerCase()] ?? `<${k}>`
        );
        mergedHeaders[name] = resolved;
      });
      if (revealedHere) {
        Object.entries(mergedHeaders).forEach(([name, value]) => {
          mergedHeaders[name] = revealHeader(name, value, revealedConfig);
        });
      }
      return generateCurlCommand(
        {
          targetUrl: (revealedHere && revealedConfig?.targetUrl) || fullLog.targetUrl,
          httpMethod: fullLog.httpMethod || 'POST',
        } as any,
        (fullLog.requestPayload || {}) as Record<string, unknown>,
        mergedHeaders,
        { revealCredentials: Boolean(revealedHere) }
      );
    })();
    const callerInfo = isInboundLog
      ? getCallerInfo((fullLog as any).inboundRequestHeaders, (fullLog as any).clientIp)
      : null;
    const isCommunicationLog = fullLog.httpMethod === 'COMMUNICATION' || fullLog.direction === 'COMMUNICATION';
    const actionIndex = typeof fullLog.actionIndex === 'number' ? fullLog.actionIndex : 0;
    const actionConfig =
      integrationConfig?.actions?.[actionIndex] ||
      integrationConfig?.actions?.find((a: any) => a?.kind === 'COMMUNICATION') ||
      null;
    const communicationConfig = actionConfig?.communicationConfig || null;
    const smtpConfig = communicationConfig?.smtp || null;
    // For ROUTED_EMAIL the sender profile is resolved at delivery time and stored in metadata
    const senderRoutingMeta = (fullLog as any).metadata?.senderRouting || null;
    const resolvedSenderProfile = senderRoutingMeta?.senderProfile || null;
    const payloadForProvider = (fullLog.requestPayload || {}) as Record<string, any>;
    const requestBodyForProvider = (fullLog.request?.body || {}) as Record<string, any>;
    const providerDetails = {
      channel: fullLog.requestHeaders?.channel || fullLog.request?.headers?.channel || null,
      provider: fullLog.requestHeaders?.provider || fullLog.request?.headers?.provider || null,
      target: fullLog.targetUrl || fullLog.request?.url || null,
      method: fullLog.httpMethod || fullLog.request?.method || null,
      smtp: smtpConfig
        ? {
            host: smtpConfig.host || null,
            port: smtpConfig.port || null,
            username: smtpConfig.username || null,
            password: maskSecret(smtpConfig.password),
            fromEmail: smtpConfig.fromEmail || null,
          }
        : resolvedSenderProfile
          ? {
              // ROUTED_EMAIL: show resolved sender profile info
              profile: resolvedSenderProfile.name || resolvedSenderProfile.key || null,
              fromEmail: resolvedSenderProfile.fromEmail || null,
              provider: resolvedSenderProfile.provider || null,
              routingDecision: senderRoutingMeta.routingDecision || null,
            }
          : null,
      message: {
        to: payloadForProvider.to || requestBodyForProvider.to || null,
        // from: prefer actual payload value, fall back to resolved sender profile
        from:
          payloadForProvider.from ||
          requestBodyForProvider.from ||
          resolvedSenderProfile?.fromEmail ||
          smtpConfig?.fromEmail ||
          null,
        subject: payloadForProvider.subject || requestBodyForProvider.subject || null,
      },
    };
    const hasResponseBody =
      fullLog.responseBody !== null && fullLog.responseBody !== undefined && fullLog.responseBody !== '';
    // With no body to show, say why instead of printing "No response body": the reason is the error, and for a script job its output.
    const formattedResponseBody = hasResponseBody
      ? formatForCodeBlock(fullLog.responseBody)
      : [
          isScriptJobLog ? 'This job did not return a result.' : 'No response body was recorded.',
          fullLog.errorMessage ? `Reason: ${fullLog.errorMessage}` : '',
          hasScriptLogs ? "The job's step-by-step output, with the cause, is in the Script Output tab." : '',
        ]
          .filter(Boolean)
          .join('\n\n');
    const isHl7Log = isHl7LogLike({
      httpMethod: fullLog.httpMethod,
      metadata: (fullLog as any).metadata,
      requestPayload: fullLog.requestPayload,
      responseBody: fullLog.responseBody,
    });

    return (
      <div className="console-padding-0">
        {summary}
        <LoadingState pending={Boolean(isLoading)}>
          <Card
            variant="outlined"
            className="logs-detail-card"
            styles={{
              body: {
                padding: spacing[2],
                display: 'flex',
                flexDirection: 'column',
                gap: spacing[2],
              },
            }}
          >
            {/* Why it failed, first. The payload and cURL below are
                            reference material — the operator opened this row to
                            find out what went wrong, and previously had to scroll
                            past hundreds of lines of body to reach it. */}
            {(fullLog.errorMessage || fullLog.status === 'FAILED' || fullLog.status === 'ABANDONED') && (
              <div className={`logs-error-summary${isSkippedLog ? ' logs-error-summary--warning' : ''}`}>
                <div className="console-flex-baseline-wrap">
                  <Text
                    weight="semibold"
                    size="lg"
                    className={isSkippedLog ? 'console-text-warning' : 'console-text-error'}
                  >
                    {isSkippedLog
                      ? 'Delivery skipped'
                      : fullLog.status === 'ABANDONED'
                        ? 'Delivery abandoned'
                        : 'Delivery failed'}
                    {!isSkippedLog && outcomeLabel(fullLog) ? ` · ${outcomeLabel(fullLog)}` : !isSkippedLog && fullLog.responseStatus ? ` · HTTP ${fullLog.responseStatus}` : ''}
                  </Text>
                  {fullLog.status === 'ABANDONED' && (
                    <Text type="supporting" size="sm" color="secondary">
                      retries exhausted — no further attempts will be made
                    </Text>
                  )}
                </div>

                <Text
                  as="div"
                  type="code"
                  className={`${isSkippedLog ? 'console-text-warning' : 'console-text-error'} console-code-wrap`}
                >
                  {fullLog.errorMessage || 'No failure message was recorded.'}
                </Text>

                <div className="logs-error-metadata">
                  {fullLog.targetUrl && (
                    <span className="console-font-mono">
                      {fullLog.httpMethod || 'POST'} {fullLog.targetUrl}
                    </span>
                  )}
                  {typeof fullLog.responseTimeMs === 'number' && <span>{fullLog.responseTimeMs} ms</span>}
                  {(() => {
                    // attemptCount is what the Attempts column shows and
                    // what the engine counts against maxRetries;
                    // retryAttempts only holds the stored retry records,
                    // which read as "1 attempt" on an abandoned delivery.
                    const attempts =
                      typeof (fullLog as any).attemptCount === 'number'
                        ? (fullLog as any).attemptCount
                        : Array.isArray(fullLog.retryAttempts)
                          ? fullLog.retryAttempts.length
                          : null;
                    if (!attempts) return null;
                    return (
                      <span>
                        {attempts} attempt{attempts === 1 ? '' : 's'}
                      </span>
                    );
                  })()}
                </div>
              </div>
            )}

            <DeliveryFollowUpPanel followUp={fullLog.followUp} />

            {(fullLog.integrationConfigId ||
              (matchedInspectorRevision && fullLog.integrationConfigId) ||
              (showSourceEvent && fullLog.messageId)) && (
              <nav aria-label="Related records" className="logs-object-links">
                {fullLog.integrationConfigId && (
                  <Link
                    to={objectLink({
                      type: 'integration',
                      id: String(fullLog.integrationConfigId),
                      direction: fullLog.direction,
                    })}
                    className="logs-object-link"
                  >
                    {fullLog.integrationName || 'Integration'}
                  </Link>
                )}
                {matchedInspectorRevision && fullLog.integrationConfigId && (
                  <Link
                    to={objectLink({
                      type: 'revision',
                      integrationId: String(fullLog.integrationConfigId),
                      revision: matchedInspectorRevision.revision,
                      direction: fullLog.direction,
                    })}
                    className="logs-object-link"
                  >
                    Revision {matchedInspectorRevision.revision}
                  </Link>
                )}
                {showSourceEvent && fullLog.messageId && (
                  <Link
                    to={objectLink({
                      type: 'event',
                      eventId: String(fullLog.messageId),
                      eventType: fullLog.eventType || undefined,
                    })}
                    className="logs-object-link"
                  >
                    Source event
                  </Link>
                )}
              </nav>
            )}

            {isLiveRun && <LiveRunNotice startedAt={fullLog.createdAt} lines={scriptLogs.length} />}

              <RetainedTabs
                key={String(fullLog.id)}
                ariaLabel="Delivery details"
                idPrefix={`delivery-${String(fullLog.id)}`}
                value={workspacePrefs.inspector.section}
                onChange={(section) => saveWorkspaceInspector({ section })}
                initialKey={
                  isSkippedLog && showSourceEvent
                    ? 'source-event'
                    : isHl7Log
                      ? 'hl7'
                      : ['FAILED', 'ABANDONED'].includes(fullLog.status) &&
                          (fullLog as any).traceId && !(isInboundLog && (fullLog as any).executionTrace?.length)
                        ? 'timeline'
                      : isCommunicationLog
                        ? 'provider'
                        : showScriptTab
                          ? 'script-logs'
                          : ['FAILED', 'ABANDONED'].includes(fullLog.status)
                            ? 'response'
                            : 'request'
                }
                items={
                  [
                    ...(showScriptTab || isSkippedLog
                      ? []
                      : [
                          { key: 'request', label: REQUEST_TITLES[requestKind(fullLog as any)].tab, value: formatForCodeBlock(fullLog.requestPayload ?? fullLog.request?.body), copy: 'Copy request body', viewer: 'Request body' },
                          { key: 'response', label: 'Response', value: formattedResponseBody, copy: 'Copy response body', viewer: 'Response body' },
                        ].map((tab) => ({
                          key: tab.key,
                          label: tab.label,
                          children: (
                            <div className="console-position-relative logs-code-viewer-host">
                              <Button
                                size="small"
                                icon={<GatewayIcon name="CopyOutlined" />}
                                aria-label={tab.copy}
                                onClick={() => copyToClipboard(tab.value)}
                                className="logs-code-copy-actions"
                              />
                              <LogCodeViewer value={tab.value} language="json" label={tab.viewer} />
                            </div>
                          ),
                        }))),
                    // The event that triggered this delivery, so the
                    // operator needn't hunt for it in Event Audit.
                    ...(showSourceEvent
                      ? [
                          {
                            key: 'source-event',
                            label: 'Source event',
                            children: (
                              <SourceEventPanel
                                messageId={fullLog.messageId as string}
                                fallbackPayload={fullLog.originalPayload}
                              />
                            ),
                          },
                        ]
                      : []),
                    ...(showScriptTab
                      ? [
                          {
                            key: 'script-logs',
                            label: isLiveRun ? 'Script Output · live' : 'Script Output',
                            children: (
                              <div className="console-position-relative">
                                <Button
                                  size="small"
                                  icon={<GatewayIcon name="CopyOutlined" />}
                                  aria-label="Copy script output"
                                  onClick={() =>
                                    copyToClipboard(
                                      scriptLogs
                                        .map(
                                          (l: any) =>
                                            `[${formatTime(l.ts)}] ${String(l.level).toUpperCase()} ${l.message}`
                                        )
                                        .join('\n')
                                    )
                                  }
                                  className="console-overlay-copy-action-left"
                                />
                                <div
                                  ref={(el) => {
                                    // Follow the newest line while the job runs.
                                    if (el && isLiveRun) el.scrollTop = el.scrollHeight;
                                  }}
                                  className="console-script-output"
                                >
                                  {scriptLogs.length === 0 && (
                                    <span className="console-text-muted">Waiting for the first line of output…</span>
                                  )}
                                  {scriptLogs.map((entry: any, i: number) => (
                                    <div key={i} className="console-script-output__line">
                                      <span className="console-script-output__time">
                                        {formatTime(entry.ts)}
                                      </span>
                                      <span
                                        className="console-script-output__level"
                                        data-level={String(entry.level).toLowerCase()}
                                      >
                                        {String(entry.level).toUpperCase()}
                                      </span>
                                      <span className="console-script-output__message">{entry.message}</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ),
                          },
                        ]
                      : []),
                    ...(isHl7Log
                      ? [
                          {
                            key: 'hl7',
                            label: 'HL7',
                            children: (
                              <Hl7LogPanel
                                compact
                                httpMethod={fullLog.httpMethod}
                                metadata={(fullLog as any).metadata}
                                status={fullLog.status}
                                errorMessage={fullLog.errorMessage}
                                responseStatus={fullLog.responseStatus}
                                responseTimeMs={fullLog.responseTimeMs}
                                targetUrl={fullLog.targetUrl}
                                createdAt={fullLog.createdAt}
                                originalPayload={(fullLog as any).originalPayload}
                                requestPayload={fullLog.requestPayload}
                                responseBody={fullLog.responseBody}
                                canReplay={Boolean(canRetryDetail && !verify && policy.data?.verdict === 'safe')}
                                onReplayPayload={canOperate ? (options) => sendCorrection(fullLog, options) : undefined}
                              />
                            ),
                          },
                        ]
                      : []),
                    ...(isCommunicationLog
                      ? [
                          {
                            key: 'provider',
                            label: 'Provider',
                            children: (
                              <div className="console-position-relative">
                                <Button
                                  size="small"
                                  icon={<GatewayIcon name="CopyOutlined" />}
                                  aria-label="Copy provider details"
                                  onClick={() => copyToClipboard(formatForCodeBlock(providerDetails))}
                                  className="console-overlay-copy-action-left"
                                />
                                <pre tabIndex={0} className="clamped-code-block console-code-preview">
                                  {formatForCodeBlock(providerDetails)}
                                </pre>
                              </div>
                            ),
                          },
                        ]
                      : isScriptJobLog || isSkippedLog
                        ? []
                        : [
                            {
                              key: 'curl',
                              label: outboundCurlCommand ? 'Inbound cURL' : 'cURL',
                              children: (
                                <div className="console-position-relative logs-code-viewer-host">
                                  {outboundCurlCommand && (
                                    <div className="console-code-preview__caption">Caller → Gateway</div>
                                  )}
                                  <div
                                    className={
                                      outboundCurlCommand
                                        ? 'logs-code-copy-actions logs-code-copy-actions--offset console-flex-gap-1'
                                        : 'logs-code-copy-actions console-flex-gap-1'
                                    }
                                  >
                                    <Button
                                      size="small"
                                      icon={<GatewayIcon name="CopyOutlined" />}
                                      aria-label="Copy inbound cURL"
                                      disabled={!curlCommand}
                                      onClick={() => copyToClipboard(curlCommand || '')}
                                    />
                                    {isSuperAdmin() && (
                                      <Tooltip
                                        title={
                                          revealCredentials
                                            ? 'Hide credentials'
                                            : 'Show real credentials so the command runs as-is. Do not paste the result into a ticket.'
                                        }
                                      >
                                        <Button
                                          size="small"
                                          icon={
                                            revealCredentials ? (
                                              <GatewayIcon name="EyeInvisibleOutlined" />
                                            ) : (
                                              <GatewayIcon name="EyeOutlined" />
                                            )
                                          }
                                          aria-label={
                                            revealCredentials ? 'Hide credentials in cURL' : 'Show credentials in cURL'
                                          }
                                          aria-pressed={revealCredentials}
                                          danger={revealCredentials}
                                          onClick={toggleRevealCredentials}
                                        />
                                      </Tooltip>
                                    )}
                                  </div>
                                  <LogCodeViewer value={curlCommand} language="shell" label="cURL command" />
                                </div>
                              ),
                            },
                            ...(outboundCurlCommand
                              ? [
                                  {
                                    key: 'outbound-curl',
                                    label: 'Outbound cURL',
                                    children: (
                                      <div className="console-position-relative logs-code-viewer-host">
                                        <div className="console-margin-bottom-2 console-text-secondary console-type-caption">
                                          Gateway → External API
                                        </div>
                                        <Button
                                          size="small"
                                          icon={<GatewayIcon name="CopyOutlined" />}
                                          aria-label="Copy outbound cURL"
                                          onClick={() => copyToClipboard(outboundCurlCommand)}
                                          className="logs-code-copy-actions logs-code-copy-actions--offset"
                                        />
                                        <LogCodeViewer
                                          value={outboundCurlCommand}
                                          language="shell"
                                          label="Outbound cURL command"
                                        />
                                      </div>
                                    ),
                                  },
                                ]
                              : []),
                          ]),
                    ...(callerInfo
                      ? [
                          {
                            key: 'caller',
                            label: 'Caller',
                            children: <CallerCard info={callerInfo} onFilterIp={showCallsFromIp} />,
                          },
                        ]
                      : []),
                    ...((fullLog as any).executionTrace?.length
                      ? [
                          {
                            key: 'trace',
                            label: 'Trace',
                            children: <TraceWaterfall spans={(fullLog as any).executionTrace as ExecutionSpan[]} />,
                          },
                        ]
                      : []),
                    // Every other delivery has its Response tab first.
                    ...(showScriptTab || isSkippedLog
                      ? [
                        {
                          key: 'response',
                          label: 'Response',
                          children: (
                            <div className="console-position-relative logs-code-viewer-host">
                              <Button
                                size="small"
                                icon={<GatewayIcon name="CopyOutlined" />}
                                aria-label="Copy response body"
                                disabled={!formattedResponseBody}
                                onClick={() => copyToClipboard(formattedResponseBody)}
                                className="logs-code-copy-actions"
                              />
                              <LogCodeViewer value={formattedResponseBody} language="json" label="Response body" />
                            </div>
                          ),
                        },
                        ]
                      : []),
                    // The gateway records an execution trace per
                    // delivery and never showed it. Only offered when
                    // the record actually carries a traceId. Inbound calls that
                    // have the Trace tab already see these same stages there, with
                    // bodies and retries, so the Timeline would only repeat it.
                    // One tab per pipeline stage that ran, titled with the stage's own name.
                    ...(stageTabs.length > 0 && fullLog.integrationConfigId && !isInboundLog && !isScriptJobLog
                      ? [
                          {
                            key: 'diagram',
                            label: 'Diagram',
                            children: (
                              <DeliveryFlow
                                integrationId={String(fullLog.integrationConfigId)}
                                logId={String(fullLog.id)}
                              />
                            ),
                          },
                        ]
                      : []),
                    ...stageTabs,
                    // What the integration's follow-up script asked the provider after the send, and what came back.
                    ...(fullLog.followUp
                      ? [
                          {
                            key: 'follow-up',
                            label: 'Follow-up',
                            children: <FollowUpChecks followUp={fullLog.followUp} />,
                          },
                        ]
                      : []),
                    ...((fullLog as any).traceId && !(isInboundLog && (fullLog as any).executionTrace?.length)
                      ? [
                          {
                            key: 'timeline',
                            label: 'Timeline',
                            children: (
                              <DeliveryTraceTimeline
                                traceId={(fullLog as any).traceId}
                                stageRuns={stageDetails[record.id]?.runs}
                              />
                            ),
                          },
                        ]
                      : []),
                  ] as RetainedTabItem[]
                }
              />
          </Card>
        </LoadingState>
      </div>
    );
  };

  const detailTitle = inspectedFullLog && (
    <section className="logs-drawer-title">
      <Text weight="semibold" className="logs-drawer-title-name">{inspectedFullLog.integrationName || 'Delivery'}</Text>
      {inspectedFullLog.status && <StatusBadge status={inspectedFullLog.status} />}
    </section>
  );
  const originalEvent = inspectedFullLog?.originalPayload;
  const verify = Boolean(policy.data?.requires?.includes('partner_check') || inspectedFullLog?.partnerOutcome === 'unknown' || inspectedFullLog?.outcomeUnknown);
  const canCheckReplay = Boolean(policy.data?.verdict === 'check_first' && policy.data?.requires?.includes('partner_check'));
  const canRetryDetail = inspectedFullLog && replayCandidate(inspectedFullLog) && !isScriptJobLogLike(inspectedFullLog)
    && canOperate && (canCheckReplay ? !checkLocked(inspectedFullLog.id) : !locked(inspectedFullLog.id))
    && !policy.isFetching && !policy.isError && policy.data?.eligible
    && policy.data.verdict !== 'blocked';
  const detailFullPageUrl = detailRecord && !isPortalSession
    ? objectLink(
        {
          type: 'delivery',
          id: detailRecord.id,
          integrationId: integrationFilter ?? (detailRecord.integrationConfigId || undefined),
          attempt: urlAttempt ?? null,
          mode: 'full',
        },
        { preserveFilters: true }
      )
    : undefined;
  const detailActions = detailRecord && (
    <Space className="logs-inspector-actions" size={spacingToNumber(spacing[1])} wrap>
      {detailIndex >= 0 && (
        <>
          <Text size="sm" color="secondary">{detailIndex + 1} of {filtered.length}</Text>
          <Button size="small" icon={<GatewayIcon name="LeftOutlined" />} aria-label="Previous delivery"
            disabled={detailIndex === 0} onClick={() => stepDetail(-1)} />
          <Button size="small" icon={<GatewayIcon name="RightOutlined" />} aria-label="Next delivery"
            disabled={detailIndex >= filtered.length - 1} onClick={() => stepDetail(1)} />
        </>
      )}
      {canRetryDetail && !verify && policy.data?.verdict === 'safe' && inspectedFullLog?.direction === 'OUTBOUND' && originalEvent && typeof originalEvent === 'object' ? (
        <Button size="small" onClick={() => setCorrection({ record: detailRecord, payload: originalEvent })}>
          Edit payload
        </Button>
      ) : null}
      {canRetryDetail && (
        <Button size="small" icon={<GatewayIcon name="ReloadOutlined" />}
          loading={retryingLogs[detailRecord.id]}
          onClick={() => setReplayAsk({ record: inspectedFullLog!, force: false, verify })}>
          {verify ? 'Check status, then replay' : 'Retry'}
        </Button>
      )}
    </Space>
  );

  const monitoring = !showColumns || isNarrow || (splitInspector && Boolean(detailRecord));
  const compactRows = !isNarrow && splitInspector && Boolean(detailRecord);
  const alignedRows = monitoring && !isNarrow && !compactRows;
  const renderMonitoringRow = (record: DeliveryLog) => {
    const subject = record.integrationName || record.eventType || 'Delivery';
    const count = record.attemptCount ?? 0;
    const notice = noticeFor(record.id);
    const retry = canOperate && replayCandidate(record) && !isScriptJobLogLike(record) && record.id !== detailRecord?.id;
    const review = locked(record.id) || record.partnerOutcome === 'unknown' || Boolean(record.outcomeUnknown);
    const tone = record.status === 'SUCCESS' || record.partnerOutcome === 'accepted'
      ? 'success'
      : record.partnerOutcome === 'unknown' || matchesStatus(record, 'PENDING_OR_RETRYING')
        ? 'warning'
        : matchesStatus(record, 'FAILED')
          ? 'error'
          : 'neutral';
    return <MonitoringRow
      aligned={alignedRows}
      compact={compactRows}
      time={compactRows && record.eventType && record.eventType !== subject
        ? `${record.eventType} · ${formatTime(record.createdAt)}`
        : formatDateTimeWithSeconds(record.createdAt)}
      subject={subject}
      subjectContent={<>
        <Action label={subject} variant="ghost" size="sm" className="logs-open-delivery"
          aria-current={record.id === detailRecord?.id ? 'true' : undefined}
          onClick={() => void openDeliveryDetail(record)} />
        {!compactRows && record.eventType && record.eventType !== subject && workspacePrefs.columns.visibility?.eventType !== false &&
          <Text as="div" display="block" type="code" color="secondary">{record.eventType}</Text>}
        {record.triggerType === 'TEST' && <Text>Test</Text>}
      </>}
      destination={record.actionName || 'Default destination'}
      layer={record.gatewayOutcome === 'sent' || (!record.gatewayOutcome && record.status === 'SUCCESS') ? 'Partner' : 'Gateway'}
      state={outcomeLabel(record) || getStatusLabel(record.status)}
      tone={tone}
      attempts={count}
      attemptsContent={count > 0 ? <Link to={objectLink({ type: 'attempt', deliveryId: record.id, attempt: count },
        { preserveFilters: true })} aria-label={`Attempt ${count}`} data-log-anchor={record.id}
        onClick={event => { openerRef.current = event.currentTarget; }}>{count}</Link> : undefined}
      elapsedMs={record.responseTimeMs}
      actions={notice && record.id !== detailRecord?.id ? <Text role="status">{notice}</Text>
        : isScriptJobLogLike(record) ? <Text>Script job</Text>
        : retry ? <fieldset disabled={retryingLogs[record.id]} className="delivery-row-action">
          <Action size="sm" variant="ghost" label={review ? 'Review' : 'Retry'} isDisabled={retryingLogs[record.id]}
            onClick={() => review ? void openDeliveryDetail(record) : confirmRetry(record)} />
        </fieldset> : undefined}
    />;
  };

  return (
    <PageTemplate
      className="delivery-logs-workspace"
      title={flowFilter === 'SCHEDULED' ? 'Scheduled job runs' : 'All deliveries'}
      description={
        <>
          {logsCountLabel({
            filteredCount: filtered.length,
            paginationTotal: pagination?.total,
            statusFilter,
            allStatusesTotal: stats?.total,
          })}
          {(logsResponse?.unit || stats?.unit) && ` · Counting ${unitLabel(logsResponse?.unit || stats?.unit).toLowerCase()}`}
          {logsUpdatedAt > 0 && ` · Updated ${formatDateTimeWithSeconds(new Date(logsUpdatedAt).toISOString())}`}
        </>
      }
      actions={!exportLogs() ? undefined : (
        <Dropdown
          disabled={exportLoading}
          menu={{
            items: [
              {
                key: 'export-header',
                type: 'group',
                label: 'Export Format',
              },
              {
                key: 'csv-all',
                label: 'All deliveries (CSV)',
                icon: <GatewayIcon name="DownloadOutlined" />,
                onClick: () => handleExport('all', 'csv'),
                disabled: exportLoading,
              },
              {
                key: 'json-all',
                label: 'All deliveries (JSON)',
                icon: <GatewayIcon name="DownloadOutlined" />,
                onClick: () => handleExport('all', 'json'),
                disabled: exportLoading,
              },
              { type: 'divider' },
              {
                key: 'csv-filtered',
                label: 'Filtered results (CSV)',
                icon: <GatewayIcon name="DownloadOutlined" />,
                onClick: () => handleExport('filtered', 'csv'),
                disabled: exportLoading,
              },
              {
                key: 'json-filtered',
                label: 'Filtered results (JSON)',
                icon: <GatewayIcon name="DownloadOutlined" />,
                onClick: () => handleExport('filtered', 'json'),
                disabled: exportLoading,
              },
            ],
          }}
        >
          <Button icon={<GatewayIcon name="DownloadOutlined" />} disabled={exportLoading} size="small">
            {exportLabel}
          </Button>
        </Dropdown>
      )}
    >
      {(isInitialLogsLoading || stats) && (
        <div className="logs-summary-strip">
          {isInitialLogsLoading ? (
            <StatePanel glyph="connecting" tone="busy" title="Loading deliveries" size="compact" />
          ) : stats ? (
            <>
              <StatPillRow
                activeFilter={statusFilter}
                onFilterChange={setStatusFilter}
                items={[
                  {
                    title: 'Total',
                    value: stats.total,
                    icon: <GatewayIcon name="DatabaseOutlined" />,
                    tone: cssVar.text.secondary,
                    filterValue: null,
                    trend: stats.trend?.map((point) => point.total),
                  },
                  {
                    title: 'Delivered',
                    value: stats.success,
                    icon: <GatewayIcon name="CheckCircleOutlined" />,
                    tone: cssVar.legacy.success[600],
                    filterValue: 'SUCCESS',
                    trend: stats.trend?.map((point) => point.success),
                  },
                  {
                    title: 'Failed',
                    value: stats.failed,
                    icon: <GatewayIcon name="CloseCircleOutlined" />,
                    tone: stats.failed > 0 ? cssVar.error.text : cssVar.text.secondary,
                    filterValue: 'FAILED',
                    trend: stats.trend?.map((point) => point.failed),
                  },
                  {
                    title: 'Skipped',
                    value: stats.skipped,
                    icon: <GatewayIcon name="MinusCircleOutlined" />,
                    tone: cssVar.legacy.warning[700],
                    filterValue: 'SKIPPED',
                    trend: stats.trend?.map((point) => point.skipped),
                  },
                  {
                    title: 'Pending',
                    value: stats.pending,
                    icon: <GatewayIcon name="ClockCircleOutlined" />,
                    tone: stats.pending > 0 ? cssVar.warning.text : cssVar.text.secondary,
                    filterValue: 'PENDING_OR_RETRYING',
                    trend: stats.trend?.map((point) => point.pending),
                  },
                ]}
              />
              <Text type="supporting" color="secondary" display="block">
                {stats.trend ? 'Counts are shown across the selected delivery window.' : 'Totals include all delivery dates, so no trend is shown.'}
              </Text>
              {integrationFilter && <DeliveryFollowUpSummary stats={followUpStats} />}
            </>
          ) : null}
        </div>
      )}
      {canOperate && retryDLQ() && (
        <BulkRecoveryPanel key={`${user?.id}.${orgId}`} orgId={orgId} userId={user?.id ? String(user.id) : undefined}
          request={recoveryRequest} onClose={() => setRecoveryRequest(null)}
          onFinished={() => { void refetchLogs(); void refetchStats(); }} />
      )}
      {/* Bulk Action Bar */}
      {selectedRowKeys.length > 0 && (
        <>
          <div role="status" aria-live="polite" aria-atomic="true" className="console-visually-hidden">
            {selectedRowKeys.length} log
            {selectedRowKeys.length !== 1 ? 's' : ''} selected. Bulk actions available.
          </div>
          <div className="logs-selection-strip">
            <div className="logs-selection-content">
              <div>
                <Text weight="semibold" className="console-margin-right-2 console-text-primary">
                  {selectedRowKeys.length} selected on this page
                </Text>
                <Button size="small" type="text" onClick={() => setSelectedRowKeys([])}>
                  Clear selection
                </Button>
              </div>
              <Space size={spacingToNumber(spacing[2])} wrap>
                {canRetrySelection && (
                  <Button size="small" icon={<GatewayIcon name="RedoOutlined" />} onClick={handleBulkRetry}>
                    Retry
                  </Button>
                )}
                {canRetrySelection && (
                  <Dropdown
                    trigger={['click']}
                    menu={{
                      items: [
                        ...(retryDLQ() ? [{
                          key: 'background',
                          label: 'Retry slowly in the background',
                          onClick: () => setRecoveryRequest(selectedRowKeys.map(String)),
                        }] : []),
                        { key: 'force', label: 'Force retry', danger: true, onClick: handleBulkForceRetry },
                      ],
                    }}
                  >
                    <Button size="small">More ways to retry</Button>
                  </Dropdown>
                )}
                {exportLogs() && <Dropdown
                  trigger={['click']}
                  disabled={exportLoading}
                  menu={{
                    items: [
                      {
                        key: 'csv-selected',
                        label: 'Export selected (CSV)',
                        icon: <GatewayIcon name="DownloadOutlined" />,
                        onClick: () => handleExport('selected', 'csv'),
                        disabled: exportLoading,
                      },
                      {
                        key: 'json-selected',
                        label: 'Export selected (JSON)',
                        icon: <GatewayIcon name="DownloadOutlined" />,
                        onClick: () => handleExport('selected', 'json'),
                        disabled: exportLoading,
                      },
                    ],
                  }}
                >
                  <Button size="small" icon={<GatewayIcon name="DownloadOutlined" />} disabled={exportLoading}>
                    Export
                  </Button>
                </Dropdown>}
                {!isPortalSession && deleteLogs() && (
                  <Button size="small" danger icon={<GatewayIcon name="DeleteOutlined" />} onClick={handleBulkDelete}>
                    Delete
                  </Button>
                )}
              </Space>
            </div>
          </div>
        </>
      )}
      {/* Always visible so users can apply the first filter. */}
      <section className="logs-query-toolbar" aria-label="Delivery filters">
        <SearchInput value={searchInput} onChange={updateSearch} label="Search deliveries"
          placeholder="Search deliveries" width="100%" />
        <Select
          aria-label="Delivery status"
          placeholder="Status"
          className="console-filter-field-narrow"
          allowClear
          size="small"
          value={statusFilter === 'PENDING_OR_RETRYING' ? undefined : statusFilter}
          onChange={(value) => setStatusFilter(value)}
          options={['PENDING', 'QUEUED', 'SUCCESS', 'FAILED', 'RETRYING', 'SKIPPED', 'ABANDONED'].map((status) => ({
            value: status,
            // FAILED intentionally spans abandoned deliveries server-side; the
            // label says so rather than letting the result look wrong.
            label:
              status === 'FAILED'
                ? 'Failed'
                : status === 'QUEUED'
                  ? 'Pending (queued)'
                  : getStatusLabel(status),
          }))}
        />
        <RangePicker
          className="logs-date-range"
          size="small"
          allowClear
          presets={DATE_RANGE_PRESETS}
          value={dateRange ? [dayjs(dateRange[0]), dayjs(dateRange[1])] : null}
          // Auto-refresh is paused while this picker is open. Re-rendering the
          // row underneath someone who is mid-selection is how a half-entered
          // range gets thrown away.
          onOpenChange={setDatePickerOpen}
          onChange={(dates) => {
            if (dates?.[0] && dates?.[1]) {
              setDateRangeWithUrl([dates[0].startOf('day').toISOString(), dates[1].endOf('day').toISOString()]);
            } else if (dates === null) {
              // Only reset when user explicitly clears (null), not during intermediate selection ([Dayjs, null])
              setDateRangeWithUrl(null);
            }
          }}
        />
        <SavedViewsMenu
          views={savedViewsData?.views ?? []}
          canShare={savedViewsData?.canShare === true}
          onApply={applySavedView}
          onSave={saveCurrentView}
          onDelete={removeSavedView}
        />
        <Button size="small" icon={<GatewayIcon name="FilterOutlined" />}
          aria-expanded={showMoreFilters} aria-controls="logs-secondary-filters"
          onClick={() => setShowMoreFilters((prev) => !prev)}>
          Filters
        </Button>
        {!isNarrow && !(splitInspector && detailRecord) && (
          <>
          <Action size="sm" variant="ghost" label={showColumns ? 'Fewer columns' : 'More columns'}
            onClick={() => setShowColumns(value => !value)} />
          <ColumnPreferencesButton
            columns={LOG_COLUMN_OPTIONS}
            preferences={workspacePrefs.columns}
            pinnedKeys={PINNED_LOG_COLUMNS}
            onToggleVisibility={setColumnVisibility}
            onChangeOrder={setColumnOrder}
            onReset={() => saveWorkspaceColumns({ visibility: {}, order: [], widths: {} })}
          />
          </>
        )}
        <Tooltip title={manualRefreshPending ? 'Refreshing' : 'Refresh deliveries'}>
          <Button size="small" aria-label="Refresh deliveries"
            icon={<GatewayIcon name="ReloadOutlined" spin={manualRefreshPending} />}
            disabled={manualRefreshPending} onClick={handleManualRefresh} />
        </Tooltip>
      </section>
      {showMoreFilters && (
        <section id="logs-secondary-filters" className="console-filter-toolbar" aria-label="Additional filters">
        <Select
          placeholder="Integration"
          className="console-filter-field"
          allowClear
          size="small"
          value={integrationFilter}
          onChange={(value) => setIntegrationFilter(value)}
          options={integrations.map((wh) => ({ value: wh.id, label: wh.name }))}
        />
        <Select
          aria-label="Provider filter"
          placeholder="Provider"
          className="logs-provider-filter"
          allowClear
          showSearch
          optionFilterProp="label"
          size="small"
          value={providerFilter}
          onChange={(value) => setProviderFilter(value)}
          options={providerOptions}
        />
        <Select
          placeholder="Flow"
          className="console-filter-field-narrow"
          allowClear
          size="small"
          value={flowFilter}
          onChange={(value) => setFlowFilter(value)}
          options={[
            { value: 'OUTBOUND', label: 'Outbound' },
            { value: 'INBOUND', label: 'Inbound' },
            { value: 'SCHEDULED', label: 'Scheduled' },
            { value: 'COMMUNICATION', label: 'Communication' },
          ]}
        />
          <Select
            placeholder="Event Type"
            className="console-filter-field"
            allowClear
            size="small"
            value={eventTypeFilter}
            onChange={(value) => setEventTypeFilter(value)}
            options={eventTypes.map((type) => ({ value: type, label: type }))}
          />
          <Input
            placeholder="Error category"
            className="console-filter-field"
            allowClear
            size="small"
            value={errorCategoryFilter}
            onChange={(event) => setErrorCategoryFilter(event.target.value || undefined)}
          />
          <Input
            placeholder="Client IP"
            className="console-filter-field-narrow"
            allowClear
            size="small"
            value={clientIpFilter}
            onChange={(event) => setClientIpFilter(event.target.value.trim() || undefined)}
          />
          <Select
            placeholder="Day of week"
            className="console-filter-field-narrow"
            allowClear
            size="small"
            value={dayOfWeekFilter}
            onChange={(value) => setDayOfWeekFilter(value)}
            options={DAY_OF_WEEK_OPTIONS.map((day) => ({
              value: day,
              label: day,
            }))}
          />
          <Select
            placeholder="Hour"
            className="logs-hour-filter"
            allowClear
            size="small"
            value={hourFilter}
            onChange={(value) => setHourFilter(value)}
            options={Array.from({ length: 24 }, (_, hour) => ({
              value: String(hour),
              label: `${String(hour).padStart(2, '0')}:00`,
            }))}
          />
        </section>
      )}
      {visibleFilterChips.length > 0 && (
        <div className="logs-active-filters">
          <Text type="label" size="sm" color="secondary">
            Active filters
          </Text>
          <Space wrap size={spacingToNumber(spacing[1])}>
            {visibleFilterChips.map((chip) => (
              <Button
                key={chip.key}
                type="text"
                size="small"
                onClick={chip.onClear}
                title={`Clear filter: ${chip.label}`}
                aria-label={`Clear filter: ${chip.label}`}
              >
                {chip.label} <GatewayIcon name="CloseOutlined" aria-hidden="true" />
              </Button>
            ))}
            <Button
              type="text"
              size="small"
              onClick={() => {
                clearExportFilter('status');
                clearExportFilter('flow');
                clearExportFilter('integration');
                clearExportFilter('provider');
                clearExportFilter('eventType');
                clearExportFilter('errorCategory');
                clearExportFilter('clientIp');
                clearExportFilter('hour');
                clearExportFilter('dayOfWeek');
                clearExportFilter('date');
                clearExportFilter('search');
              }}
              title="Clear all filters"
              aria-label="Clear all filters"
            >
              Clear all
            </Button>
          </Space>
        </div>
      )}
      {operationReceipts.length > 0 && (
        <div className="operation-receipt-list console-margin-bottom-3">
          {operationReceipts.filter(item => item !== (detailRecord && receiptFor(detailRecord.id))).map((receipt) => (
            <OperationReceipt
              key={receipt.operationId}
              receipt={receipt}
              checking={Boolean(checkingReceiptIds[receipt.operationId])}
              onCheckStatus={() => void checkReceipt(receipt)}
              onDismiss={stopsReplay(receipt) ? undefined : () => dismissReceipt(receipt.operationId)}
            />
          ))}
        </div>
      )}
      {logsError && logsResponse && <PartialState detail={`The latest deliveries could not be loaded. ${logsErrorReason instanceof Error ? logsErrorReason.message : ''}`.trim()} />}
      <section className="logs-results-layout" data-split={splitInspector && Boolean(detailRecord)}
        style={{ '--logs-inspector-width': `${inspectorWidth}%` } as React.CSSProperties}>
      <div className="logs-table-wrapper">
        <div className={`logs-table-surface${monitoring ? ' logs-monitoring' : ''}`}>
          {logsError && !logsResponse ? (
            <StatePanel title="Could not load deliveries" description={logsErrorReason instanceof Error ? logsErrorReason.message : undefined} actions={
              <Button onClick={handleManualRefresh}>Try again</Button>
            } />
          ) : !isInitialLogsLoading && filtered.length === 0 ? (
            <div className="logs-empty-surface">
              <StatePanel
                title={isNarrowedToSingleDay ? 'No deliveries on this date' : 'No matching deliveries'}
                actions={
                  <>
                    <Button type="primary" onClick={() => setDateRangeWithUrl(getRangeForLastDays(7))}>
                      Search last 7 days
                    </Button>
                    <Button onClick={() => setDateRangeWithUrl(getRangeForLastDays(30))}>Last 30 days</Button>
                    <Button
                      onClick={() => {
                        setStatusFilter(undefined);
                        setIntegrationFilter(undefined);
                        setProviderFilter(undefined);
                        setClientIpFilter(undefined);
                        setEventTypeFilter(undefined);
                        setFlowFilter(undefined);
                        setErrorCategoryFilter(undefined);
                        setHourFilter(undefined);
                        setDayOfWeekFilter(undefined);
                        updateSearch('');
                        setDateRangeWithUrl(getTodayDateRange());
                      }}
                    >
                      Clear filters
                    </Button>
                  </>
                }
              />
            </div>
          ) : (
            <ModernTable<DeliveryLog>
              dataSource={filtered}
              renderSummary={monitoring ? renderMonitoringRow : undefined}
              summaryHeader={alignedRows || compactRows ? <MonitoringHeader compact={compactRows} /> : undefined}
              showHeader={!monitoring || alignedRows || compactRows}
              rowKey="id"
              rowSelection={user?.role === 'VIEWER' ? undefined : rowSelection}
              size="small"
              enableResize={true}
              onColumnResize={setColumnWidth}
              stickyHeader={true}
              loading={isInitialLogsLoading}
              pagination={{
                ...getPaginationConfig(pagination?.total || 0),
                showTotal: (total, range) =>
                  `${range[0]}-${range[1]} of ${total.toLocaleString()} ${logsResponse?.unit ? unitLabel(logsResponse.unit).toLowerCase() : 'deliveries'}`,
                showQuickJumper: pagination && pagination.totalPages > 10,
              }}
              onRow={(record) => ({
                'data-inspected': record.id === detailRecord?.id,
                'data-delivery-status': record.status,
                onClick: (event) => {
                  // Leave the checkbox, links and action buttons alone.
                  const target = event.target as HTMLElement;
                  if (target.closest('button, a, input, label')) return;
                  void openDeliveryDetail(record);
                },
                style: { cursor: 'pointer' },
              })}
              columns={(() => {
                const baseColumns = ([
                  {
                    title: 'Time',
                  dataIndex: 'createdAt',
                  key: 'createdAt',
                  className: 'logs-cell-time',
                  width: 160,
                  sorter: (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
                  defaultSortOrder: 'descend',
                  render: (date: string) => (
                    <Text type="supporting" size={isNarrow ? 'sm' : 'base'} color="secondary">
                      {isNarrow ? dayjs(date).format('MMM D, HH:mm:ss') : formatDateTimeWithSeconds(date)}
                    </Text>
                  ),
                },
                {
                  title: 'Integration',
                  dataIndex: 'integrationName',
                  key: 'integrationName',
                  className: 'logs-cell-integration',
                  width: 180,
                  ellipsis: true,
                  sorter: (a, b) => (a.integrationName || '').localeCompare(b.integrationName || ''),
                  render: (name: string | null, record: DeliveryLog) => {
                    const resolved =
                      name || integrations.find((i: any) => i.id === record.integrationConfigId)?.name || null;
                    return resolved ? (
                      <>
                        <Button type="link" className="logs-open-delivery"
                          onClick={() => void openDeliveryDetail(record)}>{resolved}</Button>
                        {/* A console test send: kept for the record, not counted as a real failure. */}
                        {record.triggerType === 'TEST' && <MetaTag size="small" variant="neutral">Test</MetaTag>}
                      </>
                    ) : (
                      <Text size="base" color="secondary">
                        Unknown Integration
                      </Text>
                    );
                  },
                },
                {
                  title: 'Flow',
                  dataIndex: 'direction',
                  key: 'direction',
                  width: 96,
                  // Direction is repetitive in filtered logs, so keep it on
                  // wider screens and preserve room for status and diagnostics.
                  responsive: ['xxl'],
                  render: (_: string, record: DeliveryLog) => {
                    const direction = record.direction || 'OUTBOUND';
                    const trigger = record.triggerType || 'EVENT';
                    const label = direction === 'SCHEDULED' || trigger === 'SCHEDULE' ? 'SCHEDULED' : direction;

                    return (
                      <MetaTag variant="flow" size="small">
                        {label}
                      </MetaTag>
                    );
                  },
                },
                {
                  title: 'Event',
                  dataIndex: 'eventType',
                  key: 'eventType',
                  width: 180,
                  ellipsis: true,
                  sorter: (a, b) => (a.eventType || '').localeCompare(b.eventType || ''),
                  render: (event: string | null) =>
                    event ? (
                      <Text type="code" maxLines={1} hasTruncateTooltip>{event}</Text>
                    ) : (
                      <Text type="supporting" color="secondary">
                        —
                      </Text>
                    ),
                },
                {
                  title: 'Status',
                  dataIndex: 'status',
                  key: 'status',
                  className: 'logs-cell-status',
                  width: 124,
                  sorter: (a, b) => a.status.localeCompare(b.status),
                  render: (status: string, record: any) => (
                    // ABANDONED under a "Failed" filter looks like a contradiction.
                    // It is not: the backend treats FAILED as {$in: [FAILED, ABANDONED]}
                    // and the summary counts both, because abandoned *is* failed —
                    // failed with its retries used up. Say so on hover.
                    <Tooltip
                      title={
                        status === 'ABANDONED'
                          ? 'Failed, and its retries are exhausted — no further attempts will be made. Counted under Failed.'
                          : status === 'FAILED'
                            ? 'Failed without a retry being scheduled.'
                            : undefined
                      }
                    >
                      <section>
                        <StatusBadge status={status as any} size="default" />
                        <FollowUpTag followUp={record?.followUp} />
                        <StageSummaryTags summary={record?.stageSummary} />
                      </section>
                    </Tooltip>
                  ),
                },
                {
                  title: 'Category',
                  dataIndex: 'errorCategory',
                  key: 'errorCategory',
                  width: 160,
                  responsive: ['xxl'],
                  ellipsis: true,
                  render: (category?: string | null) =>
                    category ? (
                      <MetaTag variant="category" size="small">
                        {category}
                      </MetaTag>
                    ) : (
                      <Text type="supporting" color="secondary">
                        —
                      </Text>
                    ),
                },
                {
                  title: 'HTTP Status',
                  dataIndex: 'responseStatus',
                  key: 'responseStatus',
                  align: 'right',
                  width: 78,
                  sorter: (a, b) => (a.responseStatus || 0) - (b.responseStatus || 0),
                  render: (status: number | null) => (
                    <code className={status != null && status >= 400 ? 'console-text-error' : undefined}>
                      {status ?? '—'}
                    </code>
                  ),
                },
                {
                  title: 'Latency',
                  dataIndex: 'responseTimeMs',
                  key: 'responseTimeMs',
                  align: 'right',
                  width: 88,
                  sorter: (a, b) => a.responseTimeMs - b.responseTimeMs,
                  render: (val: number) => {
                    return <Text type="code">{val} ms</Text>;
                  },
                },
                {
                  title: 'Attempts',
                  dataIndex: 'attemptCount',
                  key: 'attemptCount',
                  align: 'right',
                  width: 76,
                  sorter: (a, b) => a.attemptCount - b.attemptCount,
                  resizable: false,
                  render: (val: number, record) => (
                    <Space size={spacingToNumber(spacing[1])} className="console-flex-end-full">
                      <GatewayIcon name="HistoryOutlined" className="console-text-secondary" />
                      <Link
                        to={objectLink(
                          {
                            type: 'attempt',
                            deliveryId: record.id,
                            attempt: val || 1,
                            integrationId: integrationFilter ?? (record.integrationConfigId || undefined),
                            mode: 'inspector',
                          },
                          { preserveFilters: true }
                        )}
                        data-log-anchor={record.id}
                        aria-label={`Attempt ${val}`}
                        className="logs-attempt-link"
                        onClick={(event) => {
                          openerRef.current = event.currentTarget;
                          lastAnchoredLogIdRef.current = record.id;
                          lastAnchorKindRef.current = 'attempt';
                        }}
                      >
                        {val}
                      </Link>
                      {record.status === 'RETRYING' && (
                        <GatewayIcon name="ReloadOutlined" spin className="console-text-warning" />
                      )}
                    </Space>
                  ),
                },
                {
                  title: 'Actions',
                  key: 'actions',
                  className: 'logs-cell-actions',
                  width: 112,
                  align: 'center',
                  resizable: false,
                  // Keep actions in normal table flow: a fixed clone can cover
                  // status and delivery diagnostics in the compact console shell.
                  render: (_: unknown, record: DeliveryLog) => {
                    const isScriptJob = isScriptJobLogLike(record);
                    // ABANDONED is failed with its automatic retries used up, so it
                    // is the status most likely to need a human retry — yet it was
                    // excluded here, which is why this column read "—" on every row
                    // of a Failed-filtered view. The replay endpoint accepts both
                    // (routes/logs.js: replayableStatuses), and the replay tab in the
                    // expanded row already offered both.
                    const canRetry = canOperate && replayCandidate(record) && !isScriptJob && !locked(record.id) &&
                      record.partnerOutcome !== 'unknown' && !record.outcomeUnknown && record.id !== detailRecord?.id;
                    const isRetrying = retryingLogs[record.id];

                    if (!canRetry || isPortalSession) {
                      if (isScriptJob && ['FAILED', 'ABANDONED'].includes(record.status)) {
                        return (
                          <Text type="supporting" color="secondary">
                            Script job
                          </Text>
                        );
                      }
                      return (
                        <Text type="supporting" color="secondary">
                          —
                        </Text>
                      );
                    }

                    return (
                      <Space size={spacingToNumber(spacing[1])}>
                        <Button
                          type="text"
                          size="small"
                          icon={<GatewayIcon name="RedoOutlined" spin={isRetrying} />}
                          disabled={!canRetry || isRetrying}
                          onClick={(e) => {
                            e.stopPropagation();
                            confirmRetry(record);
                          }}
                          className={canRetry ? 'console-text-link logs-retry-action' : 'console-text-secondary'}
                        >
                          Retry
                        </Button>
                        <Dropdown
                          trigger={['click']}
                          placement="bottomRight"
                          menu={{
                            items: [
                              {
                                key: 'force-retry',
                                label: 'Force retry',
                                danger: true,
                                disabled: isRetrying,
                              },
                            ],
                            onClick: ({ key }) => {
                              if (key === 'force-retry') confirmForceRetry(record);
                            },
                          }}
                        >
                          <Button
                            type="text"
                            size="small"
                            icon={<GatewayIcon name="MoreOutlined" aria-hidden="true" />}
                            aria-label={`More actions for ${record.integrationName || 'delivery'}`}
                            title="More actions"
                            onClick={(event) => event.stopPropagation()}
                          />
                        </Dropdown>
                      </Space>
                    );
                  },
                },
              ] satisfies NonNullable<ComponentProps<typeof ModernTable<DeliveryLog>>['columns']>);
                if (isNarrow) {
                  return baseColumns.filter((column) =>
                    ['createdAt', 'integrationName', 'status', 'actions'].includes(String(column.key))
                  );
                }
                if (splitInspector && detailRecord) {
                  return baseColumns.filter((column) =>
                    ['createdAt', 'integrationName', 'status'].includes(String(column.key))
                  );
                }
                return applyColumnPreferences(baseColumns, workspacePrefs.columns, {
                  pinnedKeys: PINNED_LOG_COLUMNS,
                });
              })()}
            />
          )}
        </div>
      </div>
      {splitInspector && detailRecord && (
        <ObjectInspector
          ariaLabel="Delivery inspector"
          inspectorRef={inspectorRef}
          title={detailTitle}
          width={inspectorWidth}
          onWidthChange={(nextSize) => {
            setInspectorWidth(nextSize);
            saveWorkspaceInspector({ size: nextSize });
          }}
          fullPageTo={detailFullPageUrl}
          actions={detailActions}
          onClose={closeDetail}
        >
          <div key={detailRecord.id}>{renderDeliveryDetail(detailRecord)}</div>
        </ObjectInspector>
      )}
      </section>

      {!splitInspector && <Drawer
        className="logs-detail-drawer"
        title={detailTitle || 'Delivery'}
        placement="right"
        width={screens.lg ? 640 : '100%'}
        mask={false}
        open={Boolean(detailRecord)}
        onClose={closeDetail}
        afterOpenChange={(open) => { if (!open) openerRef.current?.focus(); }}
        destroyOnClose
        styles={{
          wrapper: { top: `${topNavHeight}px`, height: `calc(100dvh - ${topNavHeight}px)` },
          body: { padding: spacing[3] },
        }}
        extra={
          <Space size={spacingToNumber(spacing[2])}>
            {detailFullPageUrl ? (
              <Link to={detailFullPageUrl} className="object-inspector__full-page">
                Full page
              </Link>
            ) : null}
            {detailActions}
          </Space>
        }
      >
        {detailRecord && renderDeliveryDetail(detailRecord)}
      </Drawer>}
      <ReplayConfirmModal
        key={replayAsk?.record.id ?? 'closed'}
        open={replayAsk !== null}
        verifyPartner={replayAsk?.verify}
        id={replayAsk ? replayAsk.record.id : null}
        title={replayAsk?.verify ? 'Check status, then replay?' : replayAsk?.force ? 'Force retry delivery?' : 'Retry this delivery?'}
        okText={replayAsk?.verify ? 'Check and replay' : replayAsk?.force ? 'Force retry' : 'Retry live'}
        danger={replayAsk?.force}
        description={
          replayAsk?.verify
            ? 'This checks the partner and sends a live request only if the check confirms the message is missing.'
            : replayAsk?.force
            ? FORCE_RETRY_TEXT
            : 'This sends a live request using the current integration configuration.'
        }
        confirmLoading={replayAsk ? Boolean(retryingLogs[replayAsk.record.id]) : false}
        onCancel={() => setReplayAsk(null)}
        onConfirm={async ({ confirmChangedTarget }) => {
          if (!replayAsk) return;
          const { record, force, verify } = replayAsk;
          setReplayAsk(null);
          await handleRetry(record, { force, confirmChangedTarget, verify });
        }}
      />
      {correction && (
        <ReplayPayloadModal open validateFirst initialPayload={correction.payload}
          submitting={retryingLogs[correction.record.id]} onCancel={() => setCorrection(null)}
          onSubmit={async (options) => {
            await sendCorrection(correction.record, options);
            setCorrection(null);
          }} />
      )}
    </PageTemplate>
  );
};
