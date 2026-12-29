import { useState, useMemo, useEffect, useCallback } from 'react';
import { Input, Modal, Space, message } from "@/components/common/controls";
import type { MenuProps } from "@/components/common/controls";
import { Banner } from '@astryxdesign/core/Banner';
import { Text } from '@astryxdesign/core/Text';
import { Card } from '@astryxdesign/core/Card';
import { Stack } from '@astryxdesign/core/Stack';
import { Icon as GatewayIcon } from "../../components/common/Icon";
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  getAnalyticsOverview,
  acknowledgeOverviewIncident,
  getAnalyticsTimeseries,
  getAnalyticsErrors,
  getAnalyticsPerformance,
  getEventAuditStats,
  getUIConfig,
  getUIConfigOverride,
  sendDashboardEmail,
  getAllIntegrations,
  getAllScheduledJobs,
  getLogs,
  getScheduledJobLogs,
  getDeliveryHealthSummary,
} from '../../services/api';
import { formatDateTimeWithSeconds, formatNumber } from '../../utils/format';
import { useDesignTokens } from '../../design-system/utils';
import { useNavigateWithParams } from '../../utils/navigation';
import { useTenant } from '../../app/tenant-context';
import { getAuthUser } from '../../utils/auth-storage';
import { FEATURES, hasFeatureAccess } from '../../utils/permissions';
import { useDashboardExport } from './hooks/useDashboardExport';
import { aggregateDailyDeliveryTrend } from './chart-data';
import { changeFor, comparisonLabel, comparisonNote, formatChange, type PeriodComparison } from './trend';
import { StatePanel } from '../../components/common/StatePanel';
import {
  DashboardDetailsTabs,
  DashboardDeliveriesTab,
  DashboardErrorsTab,
  DashboardHeader,
  GettingStartedCard,
  DashboardKpiSection,
  DashboardLatencyTab,
  DashboardLogsTab,
  DashboardOverviewTab,
  DashboardToolbar,
  DashboardOutboundTab,
  DashboardInboundTab,
  DashboardScheduledTab,
} from './components';
import { MessageOverview } from './MessageOverview';
import { FirstRunChecklist } from './components/FirstRunChecklist';
import { Button } from '../../components/common/LegacyButton';
import { ServiceStatusStrip } from '../system-status/ServiceStatusStrip';

type DashboardScope = 'ALL' | 'OUTBOUND' | 'INBOUND' | 'SCHEDULED';
type DashboardDetailsTab =
  | 'overview'
  | 'errors'
  | 'latency'
  | 'deliveries'
  | 'logs'
  | 'performance';

const EMPTY_ANALYTICS_OVERVIEW = {
  summary: { total: 0, successful: 0, failed: 0, skipped: 0, retrying: 0, successRate: 0 },
  comparison: undefined as PeriodComparison | undefined,
  performance: { avgResponseTime: 0, p95ResponseTime: 0, totalRequests: 0 },
  eventTypes: {},
  integrationPerformance: [],
};

const EMPTY_TIMESERIES = { data: [] };
const EMPTY_ERRORS = {
  summary: { errorCategories: {}, topErrors: [] },
  topErrors: [],
  integrationBreakdown: [],
};
const EMPTY_PERFORMANCE = {
  metrics: {},
  distribution: { buckets: [] },
};
const EMPTY_EVENT_AUDIT = {
  totalReceived: 0,
  delivered: 0,
  skipped: 0,
  failed: 0,
  stuck: 0,
};

const RANGES = [1, 7, 30, 90];

export const DashboardRoute = () => {
  const navigate = useNavigateWithParams();
  const { orgId } = useTenant();
  const { themeColors, spacing } = useDesignTokens();
  const role = getAuthUser()?.role;
  const canSeeJobs = hasFeatureAccess(role, FEATURES.SCHEDULED_JOBS, 'read');
  const canSeeEvents = hasFeatureAccess(role, FEATURES.EVENTS, 'read');
  const canEmailFigures = hasFeatureAccess(role, FEATURES.ANALYTICS, 'export');
  // The range lives in the address, so a link or a reload opens the same figures. Without one: "Today".
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedDays = Number(searchParams.get('days'));
  const days = RANGES.includes(requestedDays) ? requestedDays : 1;
  const setDays = useCallback(
    (value: number) =>
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.set('days', String(value));
        return next;
      }, { replace: true }),
    [setSearchParams]
  );
  const [direction, setDirection] = useState<DashboardScope>('ALL');
  const [providerSelection, setProviderSelection] = useState<{ orgId: number; value?: string }>({ orgId });
  const providerFilter = providerSelection.orgId === orgId ? providerSelection.value : undefined;
  const [integrationSelection, setIntegrationSelection] = useState<{ orgId: number; value?: string }>({ orgId });
  const integrationId = integrationSelection.orgId === orgId ? integrationSelection.value : undefined;
  const setIntegrationId = useCallback(
    (value: string | undefined) => setIntegrationSelection({ orgId, value }),
    [orgId]
  );
  const [detailsTab, setDetailsTab] = useState<DashboardDetailsTab>('overview');
  const { exportDashboard, isExporting } = useDashboardExport();

  // Drill-downs from this dashboard carry their filters in the query string.
  // The logs route seeds its filters from the URL only at mount, so a
  // navigation also has to say "these are meant to be applied" — otherwise
  // landing on an already-open logs screen changes the address bar and nothing
  // else. See the applyFilters effect in LogsRoute.
  const navigateWithFilters = useCallback(
    (path: string) => {
      const [pathname, queryString = ''] = path.split('?');
      const params = new URLSearchParams(queryString);
      if (providerFilter && !params.has('provider')) params.set('provider', providerFilter);
      const hasPeriod = ['days', 'startDate', 'dateRange'].some((key) => params.has(key));
      if (pathname === '/logs' && !hasPeriod) params.set('days', String(days));
      const query = params.toString();
      navigate(`${pathname}${query ? `?${query}` : ''}`, { state: { applyFilters: Date.now() } });
    },
    [days, navigate, providerFilter]
  );

  // Email modal state
  const [emailModalVisible, setEmailModalVisible] = useState(false);
  const [emailRecipients, setEmailRecipients] = useState('');
  const [sendingEmail, setSendingEmail] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [performanceChartMetric, setPerformanceChartMetric] = useState<'percent' | 'count'>('percent');
  const [performanceChartLayout, setPerformanceChartLayout] = useState<'horizontal' | 'vertical'>('horizontal');
  const [hiddenLegends, setHiddenLegends] = useState<Set<string>>(new Set());


  const {
    data: integrationOptions,
    isLoading: integrationOptionsLoading,
    isError: integrationOptionsError,
    refetch: refetchIntegrationOptions,
  } = useQuery({
    queryKey: ['dashboard-integrations', orgId, canSeeJobs],
    queryFn: async () => {
      const [integrations, scheduledJobs] = await Promise.all([
        getAllIntegrations(orgId),
        // Some roles may see integrations but not scheduled jobs. They get the dashboard without jobs.
        canSeeJobs ? getAllScheduledJobs(orgId) : [],
      ]);

      const outboundInboundOptions = (integrations || []).map((integration: any) => ({
        label: `${integration.direction ? `${integration.direction.toLowerCase()}: ` : ''}${integration.name || integration.type || integration.id || 'Integration'}`,
        name: integration.name || integration.type || integration.id || 'Integration',
        value: String(
          integration.id ||
            integration._id ||
            integration.integrationConfigId ||
            integration.type ||
            ''
        ),
        direction: integration.direction || 'OUTBOUND',
        provider: typeof integration.provider === 'string' ? integration.provider.trim() : undefined,
      }));

      const scheduledOptions = (scheduledJobs || []).map((job: any) => ({
        label: `scheduled: ${job.name || job.type || job._id}`,
        name: job.name || job.type || job._id || 'Scheduled Job',
        value: String(job._id || job.id),
        direction: 'SCHEDULED',
      }));

      // The outbound list also returns inbound and scheduled configs; keep each id once.
      const seen = new Set<string>();
      return [...outboundInboundOptions, ...scheduledOptions].filter((opt) => {
        if (!opt.value || seen.has(opt.value)) return false;
        seen.add(opt.value);
        return true;
      });
    },
    staleTime: 5 * 60 * 1000,
  });

  const providerOptions = useMemo(() => {
    const providers = new Map<string, string>();
    (integrationOptions || []).forEach((option: any) => {
      const value = typeof option?.provider === 'string' ? option.provider.trim() : '';
      if (value && !providers.has(value.toLowerCase())) providers.set(value.toLowerCase(), value);
    });
    return Array.from(providers.values())
      .sort((a, b) => a.localeCompare(b))
      .map((value) => ({ label: value, value }));
  }, [integrationOptions]);

  const filteredIntegrationOptions = useMemo(() => {
    if (!providerFilter) return integrationOptions || [];
    return (integrationOptions || []).filter((option: any) => option.provider === providerFilter);
  }, [integrationOptions, providerFilter]);

  const setProviderFilter = useCallback(
    (value: string | undefined) => {
      setProviderSelection({ orgId, value });
      // An integration belongs to one provider. Clear an old integration selection
      // when the provider changes so the dashboard never shows an accidental
      // intersection of two unrelated filters.
      setIntegrationSelection({ orgId, value: undefined });
    },
    [orgId]
  );

  const integrationDirectionMap = useMemo(() => {
    const map = new Map<string, string>();
    (filteredIntegrationOptions || []).forEach((option: any) => {
      if (option?.value) {
        map.set(String(option.value), option.direction || 'OUTBOUND');
      }
    });
    return map;
  }, [filteredIntegrationOptions]);

  const integrationNameMap = useMemo(() => {
    const map = new Map<string, string>();
    (filteredIntegrationOptions || []).forEach((option: any) => {
      if (option?.value && option?.name) {
        map.set(String(option.value), option.name);
      }
    });
    return map;
  }, [filteredIntegrationOptions]);

  const resolvedScope = useMemo(() => {
    if (direction === 'ALL' && integrationId) {
      return (integrationDirectionMap.get(String(integrationId)) || 'ALL') as typeof direction;
    }
    return direction;
  }, [direction, integrationId, integrationDirectionMap]);

  const configuredScopeCounts = useMemo(() => {
    const counts: Record<Exclude<DashboardScope, 'ALL'>, number> = {
      OUTBOUND: 0,
      INBOUND: 0,
      SCHEDULED: 0,
    };

    (filteredIntegrationOptions || []).forEach((option: any) => {
      const optionDirection = option?.direction as Exclude<DashboardScope, 'ALL'> | undefined;
      if (optionDirection && optionDirection in counts) {
        counts[optionDirection] += 1;
      }
    });

    return counts;
  }, [filteredIntegrationOptions]);

  // Direction belongs to the filter. A tab must never silently change the scope
  // of the numbers above it.
  const effectiveScope = resolvedScope;

  const hasConfiguredEntitiesInScope = useMemo(() => {
    if (effectiveScope === 'ALL') return !providerFilter || filteredIntegrationOptions.length > 0;
    if (integrationId) {
      return integrationDirectionMap.get(String(integrationId)) === effectiveScope;
    }
    return configuredScopeCounts[effectiveScope] > 0;
  }, [configuredScopeCounts, effectiveScope, filteredIntegrationOptions.length, integrationDirectionMap, integrationId, providerFilter]);


  // Send email function
  const handleSendEmail = async () => {
    if (!emailRecipients.trim()) {
      message.error('Please enter at least one email address');
      return;
    }

    // Parse email addresses (comma or newline separated)
    const recipients = emailRecipients
      .split(/[,\n]/)
      .map((email) => email.trim())
      .filter((email) => email.length > 0);

    if (recipients.length === 0) {
      message.error('Please enter valid email addresses');
      return;
    }

    setSendingEmail(true);
    try {
      await sendDashboardEmail({ recipients, days });

      message.success(`Figures emailed to ${recipients.length} ${recipients.length === 1 ? 'address' : 'addresses'}`);
      setEmailModalVisible(false);
      setEmailRecipients('');
    } catch (error) {
      const reason = (error as Error)?.message;
      message.error(`The email was not sent.${reason ? ` ${reason}` : ' Try again.'}`);
      console.error('Send email error:', error);
    } finally {
      setSendingEmail(false);
    }
  };

  // Export menu items
  const exportMenuItems: MenuProps['items'] = [
    ...(canEmailFigures
      ? [
          {
            key: 'send-email',
            label: 'Send via Email',
            icon: <GatewayIcon name="MailOutlined" />,
            onClick: () => setEmailModalVisible(true),
          },
          { type: 'divider' as const },
        ]
      : []),
    {
      key: 'export-png',
      label: 'Export as PNG',
      icon: <GatewayIcon name="FileImageOutlined" />,
      // The export hook has already said what went wrong.
      onClick: () => void exportDashboard('png').catch(() => undefined),
    },
    {
      key: 'export-pdf',
      label: 'Export as PDF',
      icon: <GatewayIcon name="FilePdfOutlined" />,
      onClick: () => void exportDashboard('pdf').catch(() => undefined),
    },
  ];

  const analyticsDirection = effectiveScope === 'ALL' || effectiveScope === 'SCHEDULED' ? undefined : effectiveScope;
  const analyticsTriggerType = effectiveScope === 'SCHEDULED' ? 'SCHEDULED' : undefined;
  const needsHourlyTimeseries =
    detailsTab === 'overview' || (detailsTab === 'performance' && effectiveScope === 'INBOUND');
  const needsErrorAnalytics = detailsTab === 'errors' || detailsTab === 'performance';
  const needsPerformanceAnalytics = detailsTab === 'latency' || detailsTab === 'performance';
  const needsEventAuditStats =
    canSeeEvents && detailsTab === 'deliveries' && effectiveScope !== 'SCHEDULED' && hasConfiguredEntitiesInScope;
  const needsRecentLogs = detailsTab === 'logs';
  const dashboardQueryStaleTime = 30_000;

  const { data: deliveryHealth } = useQuery({
    queryKey: ['dashboard-delivery-health', orgId],
    queryFn: () => getDeliveryHealthSummary(orgId),
    enabled: Number.isInteger(orgId) && orgId > 0,
    staleTime: dashboardQueryStaleTime,
  });

  // Dashboard UI uses calendar-day ranges (local time), but the analytics backend defaults
  // to "last N days" as a rolling window. Passing start/end removes confusion like
  // "Today shows failures" due to late-night runs from the prior calendar day.
  const analyticsDateRange = useMemo(() => {
    const end = new Date();
    end.setHours(23, 59, 59, 999);
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - Math.max(0, days - 1));
    return { startDate: start.toISOString(), endDate: end.toISOString() };
  }, [days]);

  const appendDashboardFilterParams = useCallback(
    (params: URLSearchParams) => {
      if (integrationId) params.set('integrationId', integrationId);
      if (analyticsDirection) params.set('direction', analyticsDirection);
      if (analyticsTriggerType) params.set('triggerType', analyticsTriggerType);
      if (providerFilter) params.set('provider', providerFilter);
    },
    [analyticsDirection, analyticsTriggerType, integrationId, providerFilter]
  );

  // Fetch analytics overview
  const {
    data: analytics,
    isLoading: analyticsLoading,
    isError: analyticsError,
    dataUpdatedAt: analyticsUpdatedAt,
    refetch: refetchAnalytics,
  } = useQuery({
    queryKey: [
      'analytics-overview',
      orgId,
      days,
      analyticsDirection,
      analyticsTriggerType,
      integrationId,
      providerFilter,
      analyticsDateRange.startDate,
      analyticsDateRange.endDate,
    ],
    queryFn: () =>
      getAnalyticsOverview(days, analyticsDirection, analyticsTriggerType, integrationId,
        { ...analyticsDateRange, messages: true }, providerFilter),
    enabled: hasConfiguredEntitiesInScope,
    staleTime: dashboardQueryStaleTime,
  });

  const {
    data: timeseriesDaily,
    isError: timeseriesDailyError,
    dataUpdatedAt: timeseriesDailyUpdatedAt,
    refetch: refetchTimeseriesDaily,
  } = useQuery({
    queryKey: [
      'analytics-timeseries',
      orgId,
      'day',
      days,
      analyticsDirection,
      analyticsTriggerType,
      integrationId,
      providerFilter,
      analyticsDateRange.startDate,
      analyticsDateRange.endDate,
    ],
    queryFn: () =>
      getAnalyticsTimeseries(days, 'day', analyticsDirection, analyticsTriggerType, integrationId, analyticsDateRange, providerFilter),
    enabled: hasConfiguredEntitiesInScope,
    staleTime: dashboardQueryStaleTime,
  });

  const {
    data: timeseriesHourly,
    isError: timeseriesHourlyError,
    dataUpdatedAt: timeseriesHourlyUpdatedAt,
    refetch: refetchTimeseriesHourly,
  } = useQuery({
    queryKey: [
      'analytics-timeseries',
      orgId,
      'hour',
      days,
      analyticsDirection,
      analyticsTriggerType,
      integrationId,
      providerFilter,
      analyticsDateRange.startDate,
      analyticsDateRange.endDate,
    ],
    queryFn: () =>
      getAnalyticsTimeseries(days, 'hour', analyticsDirection, analyticsTriggerType, integrationId, analyticsDateRange, providerFilter),
    enabled: needsHourlyTimeseries && hasConfiguredEntitiesInScope,
    staleTime: dashboardQueryStaleTime,
  });

  // Fetch error analysis
  const {
    data: errorAnalytics,
    isError: errorsError,
    isLoading: errorsLoading,
    dataUpdatedAt: errorUpdatedAt,
    refetch: refetchErrors,
  } = useQuery({
    queryKey: [
      'analytics-errors',
      orgId,
      days,
      analyticsDirection,
      analyticsTriggerType,
      integrationId,
      providerFilter,
      analyticsDateRange.startDate,
      analyticsDateRange.endDate,
    ],
    queryFn: () =>
      getAnalyticsErrors(days, integrationId, analyticsDirection, analyticsTriggerType, analyticsDateRange, providerFilter),
    enabled: needsErrorAnalytics && hasConfiguredEntitiesInScope,
    staleTime: dashboardQueryStaleTime,
  });

  const {
    data: performanceAnalytics,
    isError: performanceError,
    isLoading: performanceLoading,
    dataUpdatedAt: performanceUpdatedAt,
    refetch: refetchPerformance,
  } = useQuery({
    queryKey: [
      'analytics-performance',
      orgId,
      days,
      analyticsDirection,
      analyticsTriggerType,
      integrationId,
      providerFilter,
      analyticsDateRange.startDate,
      analyticsDateRange.endDate,
    ],
    queryFn: () =>
      getAnalyticsPerformance(days, integrationId, analyticsDirection, analyticsTriggerType, analyticsDateRange, providerFilter),
    enabled: needsPerformanceAnalytics && hasConfiguredEntitiesInScope,
    staleTime: dashboardQueryStaleTime,
  });

  const hoursBack = days * 24;
  const {
    data: eventAuditStats,
    isError: eventAuditError,
    isLoading: eventAuditLoading,
    dataUpdatedAt: eventAuditUpdatedAt,
    refetch: refetchEventAuditStats,
  } = useQuery({
    queryKey: ['event-audit-stats', orgId, hoursBack],
    queryFn: () => getEventAuditStats({ hoursBack }),
    enabled: needsEventAuditStats,
    staleTime: dashboardQueryStaleTime,
  });

  // Conditional queries for Scheduled tab
  const { data: scheduledJobs, isError: scheduledJobsError, refetch: refetchScheduledJobs } = useQuery({
    queryKey: ['dashboard-scheduled-jobs', orgId],
    queryFn: () => getAllScheduledJobs(orgId),
    enabled: detailsTab === 'performance' && effectiveScope === 'SCHEDULED' && hasConfiguredEntitiesInScope,
    staleTime: 5 * 60 * 1000,
  });

  const scheduledLogsDateRange = useMemo(() => {
    const now = new Date();
    const startDate = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    return [startDate.toISOString(), now.toISOString()] as [string, string];
  }, [days]);

  const logsDateRange = useMemo(() => {
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - days);
    return [start.toISOString(), end.toISOString()] as [string, string];
  }, [days]);

  const scheduledJobIds = useMemo(() => {
    const jobs = scheduledJobs || [];
    if (!jobs.length) return [];
    if (integrationId) {
      return jobs
        .filter((job: any) => String(job.id || job._id) === String(integrationId))
        .map((job: any) => String(job.id || job._id));
    }
    return jobs.map((job: any) => String(job.id || job._id)).filter(Boolean);
  }, [scheduledJobs, integrationId]);

  const {
    data: scheduledLogsResponse,
    isError: scheduledLogsError,
    dataUpdatedAt: scheduledLogsUpdatedAt,
    refetch: refetchScheduledLogs,
  } = useQuery({
    queryKey: [
      'dashboard-scheduled-job-logs',
      orgId,
      scheduledJobIds,
      scheduledLogsDateRange[0],
      scheduledLogsDateRange[1],
    ],
    queryFn: async () => {
      const logsByJob = await Promise.all(scheduledJobIds.map((jobId) => getScheduledJobLogs(jobId, { limit: 100 })));
      const startMs = new Date(scheduledLogsDateRange[0]).getTime();
      const endMs = new Date(scheduledLogsDateRange[1]).getTime();
      return logsByJob
        .flat()
        .filter((log: any) => {
          const startedAt = new Date(log.startedAt || log.createdAt || 0).getTime();
          return Number.isFinite(startedAt) && startedAt >= startMs && startedAt <= endMs;
        })
        .sort(
          (a: any, b: any) =>
            new Date(b.startedAt || b.createdAt).getTime() - new Date(a.startedAt || a.createdAt).getTime()
        )
        .slice(0, 200);
    },
    enabled: detailsTab === 'performance' && effectiveScope === 'SCHEDULED' && scheduledJobIds.length > 0,
  });

  const scheduledJobLogs = useMemo(() => scheduledLogsResponse || [], [scheduledLogsResponse]);

  const {
    data: recentLogsResponse,
    isError: recentLogsError,
    isLoading: recentLogsLoading,
    dataUpdatedAt: recentLogsUpdatedAt,
    refetch: refetchRecentLogs,
  } = useQuery({
    queryKey: ['dashboard-recent-logs', orgId, days, analyticsDirection, analyticsTriggerType, integrationId, providerFilter],
    queryFn: () =>
      getLogs({
        status: 'FAILED',
        integrationId,
        direction: analyticsDirection,
        triggerType: analyticsTriggerType,
        provider: providerFilter,
        dateRange: logsDateRange,
        limit: 50,
      }),
    enabled: needsRecentLogs && hasConfiguredEntitiesInScope,
    staleTime: dashboardQueryStaleTime,
  });

  const lastRefreshedAt = useMemo(() => {
    const timestamps = [
      analyticsUpdatedAt,
      timeseriesDailyUpdatedAt,
      timeseriesHourlyUpdatedAt,
      errorUpdatedAt,
      performanceUpdatedAt,
      eventAuditUpdatedAt,
      scheduledLogsUpdatedAt,
      recentLogsUpdatedAt,
    ].filter(Boolean) as number[];
    if (timestamps.length === 0) return null;
    return Math.max(...timestamps);
  }, [
    analyticsUpdatedAt,
    timeseriesDailyUpdatedAt,
    timeseriesHourlyUpdatedAt,
    errorUpdatedAt,
    performanceUpdatedAt,
    eventAuditUpdatedAt,
    scheduledLogsUpdatedAt,
    recentLogsUpdatedAt,
  ]);

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      const results = await Promise.all([
        refetchIntegrationOptions(),
        ...(hasConfiguredEntitiesInScope ? [refetchAnalytics(), refetchTimeseriesDaily()] : []),
        ...(needsHourlyTimeseries && hasConfiguredEntitiesInScope ? [refetchTimeseriesHourly()] : []),
        ...(needsErrorAnalytics && hasConfiguredEntitiesInScope ? [refetchErrors()] : []),
        ...(needsPerformanceAnalytics && hasConfiguredEntitiesInScope ? [refetchPerformance()] : []),
        ...(needsEventAuditStats ? [refetchEventAuditStats()] : []),
        ...(needsRecentLogs && hasConfiguredEntitiesInScope ? [refetchRecentLogs()] : []),
        ...(detailsTab === 'performance' && effectiveScope === 'SCHEDULED' && hasConfiguredEntitiesInScope && scheduledJobIds.length > 0
          ? [refetchScheduledLogs()]
          : []),
        ...(scheduledJobsError ? [refetchScheduledJobs()] : []),
      ]);
      // A refetch never throws; each result says whether it worked.
      if (results.some((result) => result.isError)) {
        message.error('Some figures could not be refreshed. What is on screen may be out of date. Try again.');
      } else {
        message.success('Dashboard refreshed');
      }
    } finally {
      setRefreshing(false);
    }
  };

  const timeLabel = days === 1 ? 'Today' : `${days}d`;
  // Tiles need the compact form ("7d"); sentences need the spoken form.
  const rangePhrase = days === 1 ? 'today' : `the last ${days} days`;
  const analyticsData = hasConfiguredEntitiesInScope ? analytics || EMPTY_ANALYTICS_OVERVIEW : EMPTY_ANALYTICS_OVERVIEW;
  const timeseriesDailyData = hasConfiguredEntitiesInScope ? timeseriesDaily || EMPTY_TIMESERIES : EMPTY_TIMESERIES;
  const timeseriesHourlyData = hasConfiguredEntitiesInScope ? timeseriesHourly || EMPTY_TIMESERIES : EMPTY_TIMESERIES;
  const errorAnalyticsData = hasConfiguredEntitiesInScope ? errorAnalytics || EMPTY_ERRORS : EMPTY_ERRORS;
  const performanceAnalyticsData = hasConfiguredEntitiesInScope
    ? performanceAnalytics || EMPTY_PERFORMANCE
    : EMPTY_PERFORMANCE;
  const eventAuditStatsData = hasConfiguredEntitiesInScope ? eventAuditStats || EMPTY_EVENT_AUDIT : EMPTY_EVENT_AUDIT;
  const recentLogsData = hasConfiguredEntitiesInScope ? recentLogsResponse?.data || [] : [];
  const scheduledJobLogsData = hasConfiguredEntitiesInScope ? scheduledJobLogs : [];
  const analyticsLoadingState = hasConfiguredEntitiesInScope ? analyticsLoading : false;
  const errorsLoadingState = hasConfiguredEntitiesInScope ? errorsLoading : false;
  const performanceLoadingState = hasConfiguredEntitiesInScope ? performanceLoading : false;
  const eventAuditLoadingState = hasConfiguredEntitiesInScope ? eventAuditLoading : false;
  const recentLogsLoadingState = hasConfiguredEntitiesInScope ? recentLogsLoading : false;
  const hasSummaryData = (analyticsData.summary?.total ?? 0) > 0;
  const noConfiguredScopeHint =
    effectiveScope === 'SCHEDULED'
      ? 'No scheduled jobs configured'
      : effectiveScope === 'INBOUND'
        ? 'No inbound integrations configured'
        : effectiveScope === 'OUTBOUND'
          ? 'No outbound integrations configured'
          : 'No activity in this period';
  const noDataHint = hasConfiguredEntitiesInScope ? 'No activity in this period' : noConfiguredScopeHint;

  // Five tiles reading "—" is the single most common first impression of this
  // screen, and on its own it does not say whether the window is empty or the
  // platform is idle. Say which, and offer the wider window in one click.
  const showEmptyRangeNotice = hasConfiguredEntitiesInScope && !analyticsLoadingState && !hasSummaryData && days <= 7;

  const normalizedErrorAnalytics = useMemo(() => {
    const summary = errorAnalyticsData?.summary || {};
    return {
      ...errorAnalyticsData,
      summary: {
        ...summary,
        errorCategories: summary.errorCategories || {},
        topErrors: summary.topErrors || errorAnalyticsData?.topErrors || [],
      },
      topErrors: errorAnalyticsData?.topErrors || summary.topErrors || [],
      integrationBreakdown: errorAnalyticsData?.integrationBreakdown || [],
    };
  }, [errorAnalyticsData]);

  // The server compares this window with the equal window before it (issue #21). Without a real
  // previous window there is no trend at all, never one made from halves of the current series.
  const comparison = (analyticsData as { comparison?: PeriodComparison }).comparison;
  const trendFor = (key: keyof PeriodComparison['changes']) => {
    const change = changeFor(comparison, key);
    return change ? { trend: change.value as number, trendText: formatChange(change), trendKind: change.kind } : {};
  };

  const metrics = [
    {
      label: 'Deliveries',
      value: hasSummaryData ? formatNumber(analyticsData?.summary?.total || 0) : '—',
      delta: hasSummaryData
        ? [
            `${analyticsData?.summary?.successful || 0} successful`,
            `${analyticsData?.summary?.failed || 0} failed`,
            `${analyticsData?.summary?.skipped || 0} skipped`,
            // Only surface pending/retrying when non-zero — otherwise every "0 pending, 0
            // retrying" would clutter the common fully-resolved case. When present, this is
            // what makes the breakdown actually sum to the total shown above (e.g. a QUEUED
            // delivery in progress counts toward total but not successful/failed/skipped).
            ...(analyticsData?.summary?.pending ? [`${analyticsData.summary.pending} pending`] : []),
            ...(analyticsData?.summary?.retrying ? [`${analyticsData.summary.retrying} retrying`] : []),
          ].join(', ')
        : noDataHint,
      icon: <GatewayIcon name="ThunderboltOutlined" />,
      tone: themeColors.text.primary,
      ...trendFor('total'),
      onClick: () => {
        const params = new URLSearchParams({ days: days.toString() });
        appendDashboardFilterParams(params);
        navigate(`/logs?${params.toString()}`);
      },
    },
    {
      label: 'Success rate',
      value: hasSummaryData ? `${(analyticsData?.summary?.successRate || 0).toFixed(1)}%` : '—',
      delta: hasSummaryData
        ? `${analyticsData.summary.successful} / ${analyticsData.summary.total} deliveries`
        : noDataHint,
      icon: <GatewayIcon name="CheckCircleOutlined" />,
      tone: themeColors.text.primary,
      ...trendFor('successRate'),
      onClick: () => {
        const params = new URLSearchParams({ status: 'SUCCESS', days: days.toString() });
        appendDashboardFilterParams(params);
        navigate(`/logs?${params.toString()}`);
      },
    },
    {
      label: 'Skipped',
      value: hasSummaryData ? formatNumber(analyticsData?.summary?.skipped || 0) : '—',
      delta: hasSummaryData ? 'Condition-based or policy-based skips' : noDataHint,
      icon: <GatewayIcon name="MinusCircleOutlined" />,
      tone: themeColors.text.primary,
      ...trendFor('skipped'),
      onClick: () => {
        const params = new URLSearchParams({ status: 'SKIPPED', days: days.toString() });
        appendDashboardFilterParams(params);
        navigate(`/logs?${params.toString()}`);
      },
    },
    {
      label: 'Avg latency',
      value: hasSummaryData ? `${analyticsData?.performance?.avgResponseTime || 0} ms` : '—',
      delta: hasSummaryData ? `P95: ${analyticsData?.performance?.p95ResponseTime || 0} ms` : noDataHint,
      icon: <GatewayIcon name="FieldTimeOutlined" />,
      tone: themeColors.text.primary,
      onClick: () => setDetailsTab('latency'),
    },
    {
      label: 'Failed deliveries',
      value: hasSummaryData ? formatNumber(analyticsData?.summary?.failed || 0) : '—',
      delta: hasSummaryData
        ? analyticsData?.summary?.retrying
          ? `${analyticsData.summary.retrying} retrying`
          : 'View error details below'
        : noDataHint,
      icon: <GatewayIcon name="WarningOutlined" />,
      tone: hasSummaryData && analyticsData.summary.failed > 0 ? themeColors.error.text : themeColors.text.primary,
      // Drives the tile's red treatment. A Failed card with zero failures stays
      // neutral, so red keeps meaning something.
      critical: Boolean(hasSummaryData && analyticsData.summary.failed > 0),
      ...trendFor('failed'),
      onClick: () => {
        const params = new URLSearchParams({ status: 'FAILED', days: days.toString() });
        appendDashboardFilterParams(params);
        navigate(`/logs?${params.toString()}`);
      },
    },
  ];

  // Prepare chart data
  const deliveryTrendData = useMemo(() => {
    const series = timeseriesDailyData?.data || [];
    if (!Array.isArray(series) || series.length === 0) return [];
    return aggregateDailyDeliveryTrend(series);
  }, [timeseriesDailyData]);

  // Funnel chart data for event flow
  const funnelData = useMemo(() => {
    const totalReceived = Number(eventAuditStatsData?.totalReceived || 0);
    const delivered = Number(eventAuditStatsData?.delivered || 0);
    const skipped = Number(eventAuditStatsData?.skipped || 0);
    const processed = delivered + skipped;

    if (totalReceived === 0) return [];

    return [
      { name: 'Received', value: totalReceived },
      { name: 'Processed', value: processed },
      { name: 'Delivered', value: delivered },
    ].filter((entry) => entry.value > 0);
  }, [eventAuditStatsData]);

  const integrationPerformance = useMemo(() => {
    return (analyticsData?.integrationPerformance || []).map((integration: any) => {
      const integrationKey = String(
        integration.integrationConfigId || integration.integrationConfigId || integration.id || ''
      );
      const resolvedName =
        integration.integrationName ||
        integration.integrationName ||
        (integrationKey ? integrationNameMap.get(integrationKey) : undefined) ||
        integrationKey ||
        'Unknown';

      return {
        ...integration,
        integrationName: integration.integrationName || resolvedName,
      };
    });
  }, [analyticsData, integrationNameMap]);

  const successFailureByIntegrationData = useMemo(() => {
    if (!integrationPerformance?.length) return [];
    return integrationPerformance
      .map((integration: any) => {
        const displayName =
          integration.integrationName ||
          integration.integrationName ||
          integration.integrationConfigId ||
          'Unknown';
        const successful = integration.successful || 0;
        const failed = integration.failed || 0;
        const skipped = integration.skipped || 0;
        const total = integration.total || successful + failed + skipped;
        const successRate = total > 0 ? (successful / total) * 100 : 0;
        const failureRate = total > 0 ? (failed / total) * 100 : 0;
        const skippedRate = total > 0 ? (skipped / total) * 100 : 0;
        return {
          name: displayName,
          nameShort: displayName,
          successRate: Number(successRate.toFixed(1)),
          failureRate: Number(failureRate.toFixed(1)),
          skippedRate: Number(skippedRate.toFixed(1)),
          successCount: successful,
          failedCount: failed,
          skippedCount: skipped,
          total,
          skipped,
          integrationId: integration.integrationConfigId,
        };
      })
      .map((integration: any) => ({
        ...integration,
      }));
  }, [integrationPerformance]);

  const performanceChartData = useMemo(() => {
    return [...successFailureByIntegrationData].sort((a: any, b: any) => {
      if (performanceChartMetric === 'count') {
        if ((b.failedCount || 0) !== (a.failedCount || 0)) {
          return (b.failedCount || 0) - (a.failedCount || 0);
        }
        return (b.total || 0) - (a.total || 0);
      }
      if (b.failureRate !== a.failureRate) {
        return b.failureRate - a.failureRate;
      }
      return (b.total || 0) - (a.total || 0);
    });
  }, [performanceChartMetric, successFailureByIntegrationData]);

  const hourlyPatternData = useMemo(() => {
    const series = timeseriesHourlyData?.data || [];
    if (!Array.isArray(series) || series.length === 0) return [];

    const buckets = new Map<number, { successful: number; failed: number; skipped: number; total: number }>();
    series.forEach((point: any) => {
      const timestamp = point.timestamp ? new Date(point.timestamp) : null;
      if (!timestamp || Number.isNaN(timestamp.getTime())) return;
      const hour = timestamp.getHours();
      const current = buckets.get(hour) || { successful: 0, failed: 0, skipped: 0, total: 0 };
      buckets.set(hour, {
        successful: current.successful + Number(point.successful || 0),
        failed: current.failed + Number(point.failed || 0),
        skipped: current.skipped + Number(point.skipped || 0),
        total: current.total + Number(point.total || 0),
      });
    });

    return Array.from({ length: 24 }).map((_, hour) => {
      const data = buckets.get(hour) || { successful: 0, failed: 0, skipped: 0, total: 0 };
      const successRate = data.total > 0 ? (data.successful / data.total) * 100 : 0;
      return {
        hour: `${hour}:00`,
        Successful: data.successful,
        Failed: data.failed,
        Skipped: data.skipped,
        'Success Rate': Number(successRate.toFixed(1)),
        Total: data.total,
      };
    });
  }, [timeseriesHourlyData]);

  const latencyDistributionData = useMemo(() => {
    const buckets = performanceAnalyticsData?.distribution?.buckets || [];
    return buckets.map((bucket: any) => ({
      bucket: bucket.label,
      Count: bucket.count || 0,
    }));
  }, [performanceAnalyticsData]);

  const latencySummary = useMemo(() => {
    const metrics = performanceAnalyticsData?.metrics;
    if (!metrics) return null;
    return {
      avg: metrics.avgResponseTime || 0,
      p95: metrics.p95ResponseTime || 0,
      min: metrics.minResponseTime || 0,
      max: metrics.maxResponseTime || 0,
    };
  }, [performanceAnalyticsData]);

  const overviewMetrics = metrics;
  // The performance view only exists for a chosen direction.
  useEffect(() => {
    if (detailsTab === 'performance' && effectiveScope === 'ALL') setDetailsTab('overview');
  }, [detailsTab, effectiveScope]);

  const detailsTabs = [
    { key: 'overview', label: 'Overview' },
    ...(effectiveScope === 'ALL'
      ? []
      : [
          {
            key: 'performance',
            label:
              effectiveScope === 'INBOUND'
                ? 'Inbound performance'
                : effectiveScope === 'SCHEDULED'
                  ? 'Scheduled performance'
                  : 'Outbound performance',
          },
        ]),
    { key: 'errors', label: 'Errors' },
    { key: 'latency', label: 'Latency' },
    { key: 'deliveries', label: 'Deliveries' },
    { key: 'logs', label: 'Recent failures' },
  ];

  const scopeMeta = useMemo(() => {
    if (effectiveScope === 'INBOUND') {
      return {
        label: 'Inbound Integration',
        manageLabel: 'Manage Inbound',
        managePath: '/integrations?tab=inbound',
        createPath: '/inbound-integrations/new',
        performanceSubtitle: 'Per-inbound integration delivery quality and latency',
        eventTypeTitle: 'Event Type Distribution',
        eventTypeSubtitle: 'Top inbound event types over the selected window',
      };
    }
    if (effectiveScope === 'SCHEDULED') {
      return {
        label: 'Scheduled Job',
        manageLabel: 'Manage Scheduled Jobs',
        managePath: '/scheduled-jobs',
        createPath: '/scheduled-jobs/new',
        performanceSubtitle: 'Per-job run quality and latency',
        eventTypeTitle: 'Job Type Distribution',
        eventTypeSubtitle: 'Top scheduled job types over the selected window',
      };
    }
    if (effectiveScope === 'OUTBOUND') {
      return {
        label: 'Outbound integration',
        manageLabel: 'Manage Integrations',
        managePath: '/integrations',
        createPath: '/integrations/new',
        performanceSubtitle: 'Delivery quality and latency for each outbound integration',
        eventTypeTitle: 'Event Type Distribution',
        eventTypeSubtitle: 'Top outbound event types over the selected window',
      };
    }
    return {
      label: 'Integration',
      manageLabel: 'Manage Integrations',
      managePath: '/integrations',
      createPath: '/integrations/new',
      performanceSubtitle: 'Per-integration delivery quality and latency',
      eventTypeTitle: 'Event Type Distribution',
      eventTypeSubtitle: 'Top events over the selected window',
    };
  }, [effectiveScope]);

  // Count what is configured in the current view. The summary's health list
  // only covers integrations with recent activity, so it read "0 rules" for
  // orgs whose integrations were simply quiet.
  const integrationCount =
    effectiveScope === 'ALL' ? filteredIntegrationOptions.length : configuredScopeCounts[effectiveScope] || 0;
  const statusText = `${integrationCount} ${integrationCount === 1 ? 'integration' : 'integrations'} · Updated ${lastRefreshedAt ? formatDateTimeWithSeconds(new Date(lastRefreshedAt).toISOString()) : 'pending'}`;

  const errorCategoryData = useMemo(() => {
    const categories = normalizedErrorAnalytics.summary.errorCategories || {};
    return Object.entries(categories)
      .map(([name, value]) => ({ name, value: Number(value || 0) }))
      .filter((entry) => entry.value > 0);
  }, [normalizedErrorAnalytics]);

  const recentLogs = recentLogsData;

  const getIntegrationPath = (record: any) => {
    const id = record?.integrationConfigId || record?.integrationConfigId || record?.id;
    if (!id) return scopeMeta.managePath;
    const mappedDirection = integrationDirectionMap.get(String(id));
    const recordDirection =
      record?.triggerType === 'SCHEDULED' ? 'SCHEDULED' : record?.direction || mappedDirection || effectiveScope;

    if (recordDirection === 'SCHEDULED') return `/scheduled-jobs/${id}`;
    if (recordDirection === 'INBOUND') return `/inbound-integrations/${id}`;
    return `/integrations/${id}`;
  };

  const handleChartClick = (data: any, context?: { chartType?: string }) => {
    const payload = data?.payload || data;
    // Build filter params based on clicked data
    const params = new URLSearchParams();

    appendDashboardFilterParams(params);

    // Handle different chart types
    if (context?.chartType === 'hourly' && payload?.hour) {
      // Extract hour from format like "14:00"
      const hour = parseInt(payload.hour.split(':')[0]);
      params.set('hour', String(hour));
    }

    if (context?.chartType === 'heatmap' && payload?.x && payload?.y) {
      // Heatmap: x = hour, y = day of week
      params.set('hour', String(payload.x).replace(/h$/i, ''));
      params.set('dayOfWeek', String(payload.y));
    }

    const clickedStatus = resolveDrilldownStatus(data);
    if (clickedStatus) {
      params.set('status', clickedStatus);
    }

    // Pass the dashboard's date range so logs cover the same period as the chart.
    // Without this, LogsRoute defaults to today-only and misses failures from earlier days.
    if (analyticsDateRange.startDate) params.set('startDate', analyticsDateRange.startDate);
    if (analyticsDateRange.endDate) params.set('endDate', analyticsDateRange.endDate);

    navigate(`/logs?${params.toString()}`);
  };

  const handleLegendClick = (dataKey: string) => {
    setHiddenLegends((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(dataKey)) {
        newSet.delete(dataKey);
      } else {
        newSet.add(dataKey);
      }
      return newSet;
    });
  };

  const resolveDrilldownStatus = (data: any): 'SUCCESS' | 'FAILED' | 'SKIPPED' | undefined => {
    const seriesKey = String(
      data?.__clickedDataKey || data?.__clickedSeriesName || data?.dataKey || data?.name || ''
    ).toLowerCase();

    if (seriesKey.includes('fail')) return 'FAILED';
    if (seriesKey.includes('success')) return 'SUCCESS';
    if (seriesKey.includes('skip')) return 'SKIPPED';

    const payload = data?.payload || data;
    if (payload?.failed > 0 || payload?.Failed > 0) return 'FAILED';
    if (payload?.successful > 0 || payload?.Successful > 0) return 'SUCCESS';
    if (payload?.skipped > 0 || payload?.Skipped > 0) return 'SKIPPED';
    return undefined;
  };

  const messageData = detailsTab === 'overview' ? analyticsData.messages : null;
  const legacySummary = detailsTab !== 'overview' || (!messageData && !analyticsLoadingState && !(analyticsError && !analytics));
  const overviewFilters = new URLSearchParams(analyticsDateRange);
  appendDashboardFilterParams(overviewFilters);

  // What the open tab shows, and whether it loaded. A failed load must not look like "no activity".
  const panelLoads: Record<DashboardDetailsTab, Array<{ failed: boolean; data: unknown }>> = {
    overview: legacySummary
      ? [{ failed: timeseriesDailyError, data: timeseriesDaily }, { failed: timeseriesHourlyError, data: timeseriesHourly }]
      : [],
    errors: [{ failed: errorsError, data: errorAnalytics }],
    latency: [{ failed: performanceError, data: performanceAnalytics }],
    deliveries: [{ failed: analyticsError, data: analytics }],
    logs: [{ failed: recentLogsError, data: recentLogsResponse }],
    performance: [
      { failed: analyticsError, data: analytics },
      { failed: performanceError, data: performanceAnalytics },
      ...(effectiveScope === 'INBOUND'
        ? [{ failed: timeseriesHourlyError, data: timeseriesHourly }]
        : [{ failed: errorsError, data: errorAnalytics }, { failed: timeseriesDailyError, data: timeseriesDaily }]),
      ...(effectiveScope === 'SCHEDULED'
        ? [{ failed: scheduledJobsError, data: scheduledJobs }, { failed: scheduledLogsError, data: scheduledLogsResponse }]
        : []),
    ],
  };
  const openLoads = hasConfiguredEntitiesInScope
    ? [{ failed: analyticsError, data: analytics }, ...panelLoads[detailsTab]]
    : [];
  const isPanelMissing = hasConfiguredEntitiesInScope && panelLoads[detailsTab].some((load) => load.failed && !load.data);
  const isStale = openLoads.some((load) => load.failed && load.data);
  const isSummaryMissing = hasConfiguredEntitiesInScope && analyticsError && !analytics;
  const isEventAuditMissing = needsEventAuditStats && eventAuditError && !eventAuditStats;
  const retryLoads = <Button size="small" loading={refreshing} onClick={() => void handleManualRefresh()}>Retry</Button>;

  const dashboardHeader = {
    title: 'Overview',
    subtitle: 'Monitor delivery health and investigate recent activity.',
    manageLabel: scopeMeta.manageLabel,
    onManage: () => navigate(scopeMeta.managePath),
    onViewLogs: () => navigateWithFilters('/logs?' + overviewFilters),
    exportMenuItems,
    isExporting,
  };

  // A brand-new org has nothing to chart; show the setup steps instead.
  if ((integrationOptionsLoading || integrationOptionsError) && !integrationOptions) {
    return (
      <div className="dashboard-shell" data-dashboard-container>
        <DashboardHeader {...dashboardHeader} onRefresh={() => void refetchIntegrationOptions()} refreshing={integrationOptionsLoading}>
          <ServiceStatusStrip role={role} />
          <StatePanel
            glyph={integrationOptionsError ? 'disrupted' : 'connecting'}
            tone={integrationOptionsError ? 'critical' : 'busy'}
            title={integrationOptionsError ? 'Could not load dashboard configuration' : 'Loading dashboard'}
            description={integrationOptionsError ? 'The integration list is unavailable. Your dashboard data has not been changed.' : 'Loading integrations and scheduled jobs for this organization.'}
            actions={integrationOptionsError ? <Button size="small" onClick={() => void refetchIntegrationOptions()}>Retry</Button> : undefined}
            size="regular"
          />
        </DashboardHeader>
      </div>
    );
  }

  if (integrationOptions && integrationOptions.length === 0) {
    return (
      <div className="dashboard-shell" data-dashboard-container>
        <DashboardHeader {...dashboardHeader} onRefresh={handleManualRefresh} refreshing={refreshing}>
          <ServiceStatusStrip role={role} />
          <GettingStartedCard orgId={orgId} onNavigate={navigate} />
        </DashboardHeader>
      </div>
    );
  }

  return (
    <div className="dashboard-shell" data-dashboard-container>
      <DashboardHeader {...dashboardHeader} onRefresh={handleManualRefresh} refreshing={refreshing}>
        {legacySummary && <ServiceStatusStrip role={role} />}
        <FirstRunChecklist />
        <DashboardToolbar
          days={days}
          setDays={setDays}
          direction={direction}
          setDirection={setDirection}
          provider={providerFilter}
          setProvider={setProviderFilter}
          providerOptions={providerOptions}
          integrationId={integrationId}
          setIntegrationId={setIntegrationId}
          integrationOptions={filteredIntegrationOptions}
          statusText={legacySummary ? statusText : ''}
          hasScheduled={canSeeJobs}
        />

      {legacySummary && deliveryHealth && (
        <Card padding={3} variant="muted">
          <Stack as="section" direction="horizontal" wrap="wrap" gap={3} hAlign="between" aria-label="Organization delivery health">
            <Stack gap={0.5}>
              <Text as="p" type="label" weight="semibold">Live delivery health · last 24 hours</Text>
              <Text as="p" type="supporting">Whole organization, always the last 24 hours. The range and filters below do not change it.</Text>
            </Stack>
            <Stack direction="horizontal" wrap="wrap" gap={3}>
              <Text as="p" type="label">
                {deliveryHealth.status ? `${deliveryHealth.status.charAt(0).toUpperCase()}${deliveryHealth.status.slice(1)} · ` : ''}
                {deliveryHealth.metrics?.delivery?.successRate24h ?? 0}% success
              </Text>
              <Text as="p" type="supporting">{deliveryHealth.metrics?.delivery?.failedCount24h ?? 0} failed of {deliveryHealth.metrics?.delivery?.total24h ?? 0} deliveries in 24 hours</Text>
            </Stack>
          </Stack>
        </Card>
      )}

      {!messageData && !analyticsError && showEmptyRangeNotice && (
        <div className="dashboard-empty-range-notice">
          <div className="dashboard-empty-range-notice__body">
            <Text as="p" display="block" weight="semibold">
              {days === 1 ? 'No deliveries today yet' : 'No deliveries in this period'}
            </Text>
            <Text as="p" display="block" type="supporting">
              {/* The health summary above counts a rolling 24 hours, "today" starts at midnight: say so when they differ. */}
              {days === 1 && (deliveryHealth?.metrics?.delivery?.total24h ?? 0) > 0
                ? `Today starts at midnight. The last 24 hours had ${deliveryHealth?.metrics?.delivery?.total24h} deliveries; widen the range to see them.`
                : 'Widen the date range to see recent delivery activity.'}
            </Text>
          </div>
          <Space wrap className="dashboard-empty-range-notice__actions">
              <Button size="small" onClick={() => setDays(7)}>
                Last 7 days
              </Button>
              <Button size="small" onClick={() => setDays(30)}>
                Last 30 days
              </Button>
          </Space>
        </div>
      )}

      {isStale && (
        <Banner
          status="warning"
          title="Some figures could not be updated"
          description="The figures below may be out of date."
          endContent={retryLoads}
        />
      )}
      {isSummaryMissing && (
        <StatePanel
          glyph="disrupted"
          tone="critical"
          size="compact"
          title="Could not load the delivery figures"
          description="Deliveries are not affected. Try again to see the figures."
          actions={retryLoads}
        />
      )}
      {legacySummary && !isSummaryMissing && <DashboardKpiSection
        metrics={overviewMetrics}
        loading={analyticsLoadingState}
        rangePhrase={rangePhrase}
        comparisonLabel={comparisonLabel(comparison)}
        comparisonNote={hasSummaryData ? comparisonNote(comparison) : ''}
      />}

      <DashboardDetailsTabs
        activeKey={detailsTab}
        onChange={(key) => setDetailsTab(key as typeof detailsTab)}
        items={detailsTabs}
        hideLegend={!legacySummary}
        hiddenLegends={hiddenLegends}
        onLegendClick={handleLegendClick}
      />

      <div
        id={`dashboard-panel-${detailsTab}`}
        role="tabpanel"
        aria-labelledby={`dashboard-tab-${detailsTab}`}
        tabIndex={0}
      >
      {messageData && <MessageOverview
        key={orgId + ':' + overviewFilters.toString()}
        data={{
          ...messageData,
          contributors: messageData.contributors.map((row: { id: string; scheduled: boolean }) => ({
            ...row,
            name: integrationNameMap.get(row.id),
            scheduled: row.scheduled || integrationDirectionMap.get(row.id) === 'SCHEDULED',
          })),
        }}
        filters={Object.fromEntries(overviewFilters)}
        navigate={navigateWithFilters}
        acknowledge={async (version) => {
          const receipt = await acknowledgeOverviewIncident(version);
          void refetchAnalytics();
          return receipt;
        }}
      />}
      {detailsTab === 'overview' && analyticsLoadingState && <Text type="supporting">Loading messages…</Text>}
      {isPanelMissing && !isSummaryMissing && (
        <StatePanel
          glyph="disrupted"
          tone="critical"
          size="compact"
          title="Could not load this view"
          description="This does not mean there was no activity. Try again to see it."
          actions={retryLoads}
        />
      )}
      {!isPanelMissing && !isSummaryMissing && detailsTab === 'overview' && legacySummary && (
        <DashboardOverviewTab
          days={days}
          deliveryTrendData={deliveryTrendData}
          hourlyPatternData={hourlyPatternData}
          hiddenLegends={hiddenLegends}
          onLegendClick={handleLegendClick}
          analyticsLoading={analyticsLoadingState}
          noDataHint={noDataHint}
          onTrendChartClick={(data) => handleChartClick(data, { chartType: 'trend' })}
          onHourlyChartClick={(data) => handleChartClick(data, { chartType: 'hourly' })}
        />
      )}

      {!isPanelMissing && detailsTab === 'errors' && (
        <DashboardErrorsTab
          errorsLoading={errorsLoadingState}
          errorCategoryData={errorCategoryData}
          topErrors={normalizedErrorAnalytics.summary.topErrors || []}
          noDataHint={noDataHint}
          hiddenLegends={hiddenLegends}
          onLegendClick={handleLegendClick}
          onViewAllFailures={() => {
            const params = new URLSearchParams({ status: 'FAILED', days: days.toString() });
            appendDashboardFilterParams(params);
            navigate(`/logs?${params.toString()}`);
          }}
          onErrorCategoryClick={(data) => {
            const params = new URLSearchParams({ status: 'FAILED', days: days.toString() });
            appendDashboardFilterParams(params);
            if (data?.name) params.set('errorCategory', data.name);
            navigate(`/logs?${params.toString()}`);
          }}
        />
      )}

      {!isPanelMissing && detailsTab === 'latency' && (
        <DashboardLatencyTab
          performanceLoading={performanceLoadingState}
          latencyDistributionData={latencyDistributionData}
          latencySummary={latencySummary}
          noDataHint={noDataHint}
          hiddenLegends={hiddenLegends}
          onLegendClick={handleLegendClick}
        />
      )}

      {!isPanelMissing && detailsTab === 'deliveries' && isEventAuditMissing && (
        <StatePanel
          glyph="disrupted"
          tone="critical"
          size="compact"
          title="Could not load the event audit figures"
          description="The delivery figures below are complete."
          actions={retryLoads}
        />
      )}

      {!isPanelMissing && detailsTab === 'deliveries' && (
        <DashboardDeliveriesTab
          analyticsLoading={analyticsLoadingState}
          integrationPerformance={integrationPerformance}
          performanceTitle={`${scopeMeta.label} Performance (${days === 1 ? 'Today' : `${days} days`})`}
          performanceSubtitle={scopeMeta.performanceSubtitle}
          performanceEntityLabel={scopeMeta.label}
          manageLabel={scopeMeta.manageLabel}
          onManageAll={() => navigate(scopeMeta.managePath)}
          onCreateNew={() => navigate(scopeMeta.createPath)}
          onViewEventAudit={() => navigate('/events')}
          onNavigate={navigateWithFilters}
          getIntegrationPath={getIntegrationPath}
          noDataHint={noDataHint}
          timeLabel={timeLabel}
          performanceChartData={performanceChartData}
          performanceChartMetric={performanceChartMetric}
          setPerformanceChartMetric={setPerformanceChartMetric}
          performanceChartLayout={performanceChartLayout}
          setPerformanceChartLayout={setPerformanceChartLayout}
          showEventAudit={canSeeEvents && effectiveScope !== 'SCHEDULED' && !isEventAuditMissing}
          eventAuditLoading={eventAuditLoadingState}
          eventAuditStats={eventAuditStatsData || null}
          funnelData={funnelData}
          errorBreakdown={normalizedErrorAnalytics.integrationBreakdown || []}
          hiddenLegends={hiddenLegends}
          onLegendClick={handleLegendClick}
          onPerformanceChartClick={(data) => {
            const params = new URLSearchParams({ days: days.toString() });
            appendDashboardFilterParams(params);
            if (data?.integrationId) {
              params.set('integrationId', data.integrationId);
            }
            const clickedStatus = resolveDrilldownStatus(data);
            if (clickedStatus) params.set('status', clickedStatus);
            navigate(`/logs?${params.toString()}`);
          }}
        />
      )}

      {!isPanelMissing && detailsTab === 'logs' && (
        <DashboardLogsTab
          logsLoading={recentLogsLoadingState}
          logs={recentLogs}
          noDataHint={noDataHint}
          onViewAll={() => {
            const params = new URLSearchParams({ status: 'FAILED', days: days.toString() });
            appendDashboardFilterParams(params);
            navigate(`/logs?${params.toString()}`);
          }}
        />
      )}

      {!isPanelMissing && detailsTab === 'performance' && effectiveScope === 'OUTBOUND' && (
        <DashboardOutboundTab
          days={days}
          timeLabel={timeLabel}
          analyticsLoading={analyticsLoadingState}
          performanceLoading={performanceLoadingState}
          errorsLoading={errorsLoadingState}
          analytics={analyticsData}
          performanceAnalytics={performanceAnalyticsData}
          errorAnalytics={normalizedErrorAnalytics}
          timeseriesDaily={timeseriesDailyData}
          integrationPerformance={integrationPerformance}
          onNavigate={navigateWithFilters}
          getIntegrationPath={getIntegrationPath}
          noDataHint={noDataHint}
          hiddenLegends={hiddenLegends}
          onLegendClick={handleLegendClick}
        />
      )}

      {!isPanelMissing && detailsTab === 'performance' && effectiveScope === 'INBOUND' && (
        <DashboardInboundTab
          showKpis={false}
          days={days}
          timeLabel={timeLabel}
          analyticsLoading={analyticsLoadingState}
          analytics={analyticsData}
          timeseriesHourly={timeseriesHourlyData}
          performanceAnalytics={performanceAnalyticsData}
          integrationPerformance={integrationPerformance}
          onNavigate={navigateWithFilters}
          getIntegrationPath={getIntegrationPath}
          noDataHint={noDataHint}
          hiddenLegends={hiddenLegends}
          onLegendClick={handleLegendClick}
        />
      )}

      {!isPanelMissing && detailsTab === 'performance' && effectiveScope === 'SCHEDULED' && (
        <DashboardScheduledTab
          showKpis={false}
          days={days}
          timeLabel={timeLabel}
          analyticsLoading={analyticsLoadingState}
          errorsLoading={errorsLoadingState}
          analytics={analyticsData}
          timeseriesDaily={timeseriesDailyData}
          performanceAnalytics={performanceAnalyticsData}
          errorAnalytics={normalizedErrorAnalytics}
          integrationPerformance={integrationPerformance}
          scheduledJobs={hasConfiguredEntitiesInScope ? scheduledJobs || [] : []}
          scheduledJobLogs={scheduledJobLogsData}
          onNavigate={navigateWithFilters}
          getIntegrationPath={getIntegrationPath}
          noDataHint={noDataHint}
          hiddenLegends={hiddenLegends}
          onLegendClick={handleLegendClick}
        />
      )}
      </div>

      {/* Email Modal */}
      <Modal
        title="Send Dashboard via Email"
        open={emailModalVisible}
        onOk={handleSendEmail}
        onCancel={() => {
          setEmailModalVisible(false);
          setEmailRecipients('');
        }}
        confirmLoading={sendingEmail}
        okText="Send Email"
        width={600}
      >
        <Space direction="vertical" className="console-width-full" size="large">
          <div>
            <Text weight="semibold">Recipient Email Addresses</Text>
            <Text type="supporting" color="secondary" display="block" className="console-margin-bottom-2">
              Enter one or more email addresses (comma or newline separated)
            </Text>
            <Input.TextArea
              aria-label="Recipient email addresses"
              placeholder="user1@example.com, user2@example.com"
              value={emailRecipients}
              onChange={(e) => setEmailRecipients(e.target.value)}
              rows={4}
              disabled={sendingEmail}
            />
          </div>
          <div>
            <Text type="supporting" color="secondary">
              The email holds the delivery figures of the whole organization for the last 24 hours, whatever range and
              filters are set here, and a link that opens this dashboard for {rangePhrase}.
            </Text>
          </div>
        </Space>
      </Modal>
      </DashboardHeader>
    </div>
  );
};
