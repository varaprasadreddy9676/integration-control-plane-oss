import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Grid } from '@astryxdesign/core/Grid';
import { Stack } from '@astryxdesign/core/Stack';
import { Text as AstryxText } from '@astryxdesign/core/Text';
import { Banner } from '@astryxdesign/core/Banner';
import { Tab, TabList } from '@astryxdesign/core';
import { Icon as GatewayIcon } from '../../../components/common/Icon';
import { useQuery } from '@tanstack/react-query';
import { ServiceStatusStrip } from '../ServiceStatusStrip';
import { cssVar } from '../../../design-system/utils';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { Row as ItemRow, RowList } from '../../../design-system/primitives';
import { StatusBadge, type StatusBadgeVariant } from '../../../components/common/StatusBadge';
import { PortalScopeBadge } from '../../../components/portal/PortalScopeBadge';
import { useAuth } from '../../../app/auth-context';
import { useTenant } from '../../../app/tenant-context';
import { useDesignTokens } from '../../../design-system/utils';
import {
  getSystemStatus,
  type SystemStatusAdapter,
  type SystemStatusOrganizationRow,
  type SystemStatusResponse,
  type SystemStatusWorker,
} from '../../../services/api';
import {
  formatAgeLabel,
  formatBytes,
  formatDateTime,
  formatDuration,
  formatPercentage,
  getAdapterStatusPresentation,
  getEventSourceConfigurationPresentation,
  getOverallStatusPresentation,
  getProcessLifecyclePresentation,
  getWorkerStatusPresentation,
} from '../system-status-utils';
import { useSearchParams } from 'react-router-dom';
import { RowTable } from '../../../components/common/RowTable';
import { TitledCard } from '../../../components/common/TitledCard';
import { StatePanel } from '../../../components/common/StatePanel';

/** Text with the few emphasis options this screen uses. */
function Text({ strong, type, code, children }: { strong?: boolean; type?: 'secondary'; code?: boolean; className?: string; children?: ReactNode }) {
  return (
    <AstryxText type={code ? 'code' : undefined} weight={strong ? 'semibold' : undefined} color={type === 'secondary' ? 'secondary' : undefined}>
      {children}
    </AstryxText>
  );
}

type DataColumn<T> = { title: string; key: string; dataIndex?: string | string[]; render?: (value: any, row: T) => ReactNode };

/** Aligned rows for a list of records; columns are given as title, key, an optional field path and an optional renderer. */
function DataTable<T>({ label, columns, dataSource, rowKey }: { label: string; columns: DataColumn<T>[]; dataSource: T[]; rowKey: (row: T) => string }) {
  const read = (row: any, path?: string | string[]) => (path === undefined ? undefined : (Array.isArray(path) ? path : [path]).reduce((value, part) => value?.[part], row));
  return (
    <RowTable<T>
      label={label}
      rows={dataSource}
      rowKey={rowKey}
      columns={columns.map((column) => ({
        key: column.key,
        header: column.title,
        render: (row) => {
          const value = read(row, column.dataIndex);
          const out = column.render ? column.render(value, row) : (value ?? '—');
          return typeof out === 'string' || typeof out === 'number' ? <AstryxText>{out}</AstryxText> : out;
        },
      }))}
    />
  );
}

/** One figure with its label. */
function Stat({ title, value, prefix }: { title: string; value: ReactNode; prefix?: ReactNode }) {
  return (
    <Stack gap={1}>
      <AstryxText type="supporting" color="secondary">{title}</AstryxText>
      <Stack direction="horizontal" gap={2} align="center">
        {prefix}
        <AstryxText type="large" weight="semibold">{value}</AstryxText>
      </Stack>
    </Stack>
  );
}

const Cell = ({ full, children }: { full?: boolean; children: ReactNode }) => <div style={full ? { gridColumn: '1 / -1' } : undefined}>{children}</div>;
const cards = (max: number, minWidth = 320) => ({ minWidth, max });

const TAB_KEYS = ['overview', 'workers', 'event-sources', 'runtime', 'traffic', 'alerts'] as const;
type TabKey = (typeof TAB_KEYS)[number];


function statusTag(label: string, color: string) {
  const variants: Record<string, StatusBadgeVariant> = {
    default: 'neutral',
    blue: 'blue',
    green: 'green',
    orange: 'orange',
    red: 'red',
    warning: 'warning',
  };
  return <StatusBadge label={label} variant={variants[color] || 'neutral'} />;
}

function DataAgeLabel({ timestamp }: { timestamp?: string | null }) {
  return <Text type="secondary">{formatAgeLabel(timestamp)}</Text>;
}

function humanizeKey(value?: string | null) {
  if (!value) return 'Unknown';
  return String(value)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function KeyValueTable({ rows }: { rows: Array<{ label: string; value: React.ReactNode }> }) {
  // Key/value pairs are divided rows inside the panel, not a bordered table
  // nested in a card.
  return (
    <RowList>
      {rows.map((row) => (
        <ItemRow
          key={row.label}
          title={row.label}
          actions={<span className="system-status-kv-value">{row.value}</span>}
        />
      ))}
    </RowList>
  );
}

function WorkerTable({ workers }: { workers: SystemStatusWorker[] }) {
  return (
    <DataTable
      label="Workers"
      rowKey={(worker: SystemStatusWorker) => worker.workerName}
      dataSource={workers}
      columns={[
        {
          title: 'Worker',
          key: 'worker',
          render: (_: unknown, worker: any) => (
            <Stack gap={0}>
              <Text strong>{worker.displayName}</Text>
              <Text type="secondary" className="console-type-caption">
                {worker.workerName}
              </Text>
            </Stack>
          ),
        },
        {
          title: 'Status',
          key: 'status',
          render: (_: unknown, worker: any) => {
            const presentation = getWorkerStatusPresentation(worker);
            return statusTag(presentation.label, presentation.color === 'orange' ? 'warning' : presentation.color);
          },
        },
        {
          title: 'Heartbeat',
          key: 'heartbeat',
          render: (_: unknown, worker: any) => <DataAgeLabel timestamp={worker.lastHeartbeat} />,
        },
        {
          title: 'Last Success',
          key: 'success',
          render: (_: unknown, worker: any) => <DataAgeLabel timestamp={worker.lastSuccessAt} />,
        },
        {
          title: 'Last Error',
          key: 'error',
          render: (_: unknown, worker: any) => worker.lastErrorMessage || '—',
        },
        {
          title: 'Metadata',
          key: 'meta',
          render: (_: unknown, worker: any) => {
            const entries = Object.entries(worker.meta || {});
            if (!entries.length) return '—';
            return (
              <Text type="secondary">
                {entries
                  .slice(0, 4)
                  .map(([key, value]) => `${humanizeKey(key)}: ${String(value)}`)
                  .join(' · ')}
              </Text>
            );
          },
        },
      ]}
    />
  );
}

function EventSourceTable({ adapters }: { adapters: SystemStatusAdapter[] }) {
  const showOrgColumn = adapters.some((adapter) => Number.isFinite(Number(adapter.orgId)));
  return (
    <DataTable
      label="Event sources"
      rowKey={(adapter: SystemStatusAdapter) => `${adapter.orgId}-${adapter.sourceType}-${adapter.name}`}
      dataSource={adapters}
      columns={[
        ...(showOrgColumn
          ? [
              {
                title: 'Org',
                dataIndex: 'orgId',
                key: 'orgId',
                render: (value: number) => value || '—',
              },
            ]
          : []),
        {
          title: 'Source',
          key: 'source',
          render: (_: unknown, adapter: any) => (
            <Stack gap={0}>
              <Text strong>{adapter.sourceType?.toUpperCase() || 'Unknown'}</Text>
              <Text type="secondary" className="console-type-caption">
                {adapter.name}
              </Text>
            </Stack>
          ),
        },
        {
          title: 'Connection',
          key: 'status',
          render: (_: unknown, adapter: any) => {
            const presentation = getAdapterStatusPresentation(adapter);
            return statusTag(presentation.label, presentation.color === 'orange' ? 'warning' : presentation.color);
          },
        },
        {
          title: 'Last Activity',
          key: 'activity',
          render: (_: unknown, adapter: any) => (
            <DataAgeLabel
              timestamp={
                adapter.lastMessageAt || adapter.lastSuccessAt || adapter.lastPollFinishedAt || adapter.lastConnectAt
              }
            />
          ),
        },
        {
          title: 'Probe / Runtime',
          key: 'probe',
          render: (_: unknown, adapter: any) => {
            if (adapter.connectionProbe?.ok) {
              return `Probe OK${adapter.connectionProbe.responseTimeMs ? ` (${adapter.connectionProbe.responseTimeMs} ms)` : ''}`;
            }
            if (adapter.connectionProbe?.error) return adapter.connectionProbe.error;
            if (adapter.lastReconnectReason) return adapter.lastReconnectReason;
            if (adapter.note) return adapter.note;
            return '—';
          },
        },
        {
          title: 'Details',
          key: 'details',
          render: (_: unknown, adapter: any) => {
            const details: string[] = [];
            if (adapter.topic) details.push(`Topic: ${adapter.topic}`);
            if (adapter.groupId) details.push(`Group: ${adapter.groupId}`);
            if (adapter.table) details.push(`Table: ${adapter.table}`);
            if (adapter.reconnectAttempt) details.push(`Retries: ${adapter.reconnectAttempt}`);
            if (adapter.lastBackoffMs) details.push(`Backoff: ${adapter.lastBackoffMs} ms`);
            if (adapter.lastRowsFetched !== undefined) details.push(`Rows: ${adapter.lastRowsFetched}`);
            if (adapter.lastCheckpoint !== null && adapter.lastCheckpoint !== undefined)
              details.push(`Checkpoint: ${String(adapter.lastCheckpoint)}`);
            return details.length ? <Text type="secondary">{details.join(' · ')}</Text> : '—';
          },
        },
      ]}
    />
  );
}

function OrganizationStatusTable({ organizations }: { organizations: SystemStatusOrganizationRow[] }) {
  return (
    <DataTable<SystemStatusOrganizationRow>
      label="Organizations"
      rowKey={(row) => String(row.orgId)}
      dataSource={organizations}
      columns={[
        {
          title: 'Organization',
          key: 'org',
          render: (_: unknown, row: any) => (
            <Stack gap={0}>
              <Text strong>{row.name || `Org ${row.orgId}`}</Text>
              <Text type="secondary" className="console-type-caption">
                {row.code || `Org ${row.orgId}`}
              </Text>
            </Stack>
          ),
        },
        {
          title: 'Status',
          key: 'status',
          render: (_: unknown, row: any) => {
            const presentation = getOverallStatusPresentation(row.status);
            return statusTag(presentation.label, presentation.color === 'orange' ? 'warning' : presentation.color);
          },
        },
        {
          title: 'Deliveries (24h)',
          dataIndex: ['summary', 'deliveries24h'],
          key: 'deliveries24h',
        },
        {
          title: 'Success Rate',
          key: 'successRate24h',
          render: (_: unknown, row: any) => formatPercentage(row.summary?.successRate24h),
        },
        {
          title: 'P95',
          key: 'p95ResponseTimeMs',
          render: (_: unknown, row: any) => formatDuration(row.summary?.p95ResponseTimeMs),
        },
        {
          title: 'Event Source',
          key: 'eventSources',
          render: (_: unknown, row: any) => {
            if (!row.eventSources?.configured) {
              return <Text type="secondary">Not configured</Text>;
            }
            const adapterLabel = row.eventSources?.adapterStatus || row.eventSources?.state || 'configured';
            return statusTag(
              String(adapterLabel).replace(/_/g, ' '),
              adapterLabel === 'connected' ? 'green' : 'warning'
            );
          },
        },
      ]}
    />
  );
}

function SenderProfilesTable({ items }: { items: SystemStatusResponse['senderProfiles']['items'] }) {
  return (
    <DataTable
      label="Sender profiles"
      rowKey={(row: SystemStatusResponse['senderProfiles']['items'][number]) => row.id}
      dataSource={items}
      columns={[
        {
          title: 'Sender',
          key: 'sender',
          render: (_: unknown, row: any) => (
            <Stack gap={0}>
              <Text strong>{row.name}</Text>
              <Text type="secondary" className="console-type-caption">
                {row.fromEmail || '—'}
              </Text>
            </Stack>
          ),
        },
        {
          title: 'Provider',
          dataIndex: 'provider',
          key: 'provider',
          render: (value: string) => value || 'Unknown',
        },
        {
          title: 'Flags',
          key: 'flags',
          render: (_: unknown, row: any) => (
            <Stack direction="horizontal" gap={1} wrap="wrap">
              {row.isDefault && <Text type="secondary">Default</Text>}
              {!row.isActive && statusTag('Inactive', 'red')}
              {row.key && <Text code>{row.key}</Text>}
            </Stack>
          ),
        },
        {
          title: 'Aliases',
          key: 'aliases',
          render: (_: unknown, row: any) => (row.aliases?.length ? <Text type="secondary">{row.aliases.join(' · ')}</Text> : '—'),
        },
      ]}
    />
  );
}

function AlertsList({ data }: { data: SystemStatusResponse }) {
  const alertItems = data.alerts || [];
  const checkEntries = Object.entries(data.checks || {});

  return (
    <Grid columns={cards(2)} gap={4} width="100%">
      <Cell>
        <TitledCard title="Alerts">
          {alertItems.length === 0 ? (
            <StatePanel size="compact" glyph="searching" title="No active alerts" />
          ) : (
            <Stack gap={3}>
              {alertItems.map((alert, index) => (
                <Stack key={`${alert.type}-${index}`} gap={1}>
                  <Stack direction="horizontal" gap={2} align="center">
                    {statusTag(
                      String(alert.severity || 'unknown'),
                      alert.severity === 'critical' ? 'red' : alert.severity === 'warning' ? 'warning' : alert.severity === 'info' ? 'blue' : 'default'
                    )}
                    <Text strong>{alert.type}</Text>
                  </Stack>
                  <AstryxText color="secondary">{alert.message}</AstryxText>
                </Stack>
              ))}
            </Stack>
          )}
        </TitledCard>
      </Cell>
      <Cell>
        <TitledCard title="Checks">
          {checkEntries.length === 0 ? (
            <StatePanel size="compact" glyph="searching" title="No check data" />
          ) : (
            <Stack gap={2}>
              {checkEntries.map(([key, value]) => (
                <Stack key={key} direction="horizontal" gap={2} justify="between" align="center">
                  <Text>{key}</Text>
                  {statusTag(String(value), value === 'warning' ? 'warning' : value === 'healthy' ? 'green' : value === 'error' ? 'red' : 'default')}
                </Stack>
              ))}
            </Stack>
          )}
        </TitledCard>
      </Cell>
    </Grid>
  );
}

function getOverallHealthFactors(data?: SystemStatusResponse | null) {
  if (!data) return [];

  const factors: Array<{ key: string; severity: 'critical' | 'warning' | 'info'; label: string; detail: string }> = [];
  const pushFactor = (key: string, severity: 'critical' | 'warning' | 'info', label: string, detail: string) => {
    if (!factors.some((factor) => factor.key === key)) {
      factors.push({ key, severity, label, detail });
    }
  };

  const criticalAlerts = (data.alerts || []).filter((alert) => String(alert.severity).toLowerCase() === 'critical');
  const warningAlerts = (data.alerts || []).filter((alert) => String(alert.severity).toLowerCase() === 'warning');
  if (criticalAlerts.length > 0) {
    pushFactor(
      'critical-alerts',
      'critical',
      'Critical alerts active',
      `${criticalAlerts.length} critical alert${criticalAlerts.length === 1 ? '' : 's'} currently active.`
    );
  }
  if (warningAlerts.length > 0) {
    pushFactor(
      'warning-alerts',
      'warning',
      'Warning alerts active',
      `${warningAlerts.length} warning alert${warningAlerts.length === 1 ? '' : 's'} currently active.`
    );
  }

  Object.entries(data.checks || {}).forEach(([key, value]) => {
    const normalized = String(value || '').toLowerCase();
    if (normalized === 'critical' || normalized === 'error') {
      pushFactor(
        `check-${key}`,
        'critical',
        `${humanizeKey(key)} check failing`,
        `The ${humanizeKey(key).toLowerCase()} check is reporting ${normalized}.`
      );
    } else if (normalized === 'warning' || normalized === 'degraded') {
      pushFactor(
        `check-${key}`,
        'warning',
        `${humanizeKey(key)} check degraded`,
        `The ${humanizeKey(key).toLowerCase()} check is reporting ${normalized}.`
      );
    }
  });

  if (data.scope === 'global') {
    const criticalOrgs = Number(data.globalSummary?.organizationStatusCounts?.critical || 0);
    const warningOrgs = Number(data.globalSummary?.organizationStatusCounts?.warning || 0);
    if (criticalOrgs > 0) {
      pushFactor(
        'critical-orgs',
        'critical',
        'Critical organizations present',
        `${criticalOrgs} organization${criticalOrgs === 1 ? '' : 's'} currently report critical status.`
      );
    }
    if (warningOrgs > 0) {
      pushFactor(
        'warning-orgs',
        'warning',
        'Degraded organizations present',
        `${warningOrgs} organization${warningOrgs === 1 ? '' : 's'} currently report degraded or warning status.`
      );
    }
  }

  const workerSummary = data.workers?.summary;
  if (Number(workerSummary?.stopped || 0) > 0) {
    pushFactor(
      'stopped-workers',
      'critical',
      'Stopped workers detected',
      `${workerSummary?.stopped} background worker${workerSummary?.stopped === 1 ? '' : 's'} are stopped.`
    );
  }
  if (Number(workerSummary?.stale || 0) > 0) {
    pushFactor(
      'stale-workers',
      'warning',
      'Stale workers detected',
      `${workerSummary?.stale} background worker${workerSummary?.stale === 1 ? '' : 's'} are stale.`
    );
  }

  if (data.logs?.app?.status === 'error' || data.logs?.access?.status === 'error') {
    pushFactor(
      'log-errors',
      'critical',
      'Runtime log collection failing',
      'One or more runtime log files are reporting an error state.'
    );
  } else if (data.logs?.app?.status === 'stale' || data.logs?.access?.status === 'stale') {
    pushFactor('log-stale', 'warning', 'Runtime logs are stale', 'Recent log files are not being updated as expected.');
  }

  if (data.scope !== 'global') {
    if (Number(data.overall?.summary?.failed24h || 0) > 0) {
      pushFactor(
        'failed-deliveries',
        'warning',
        'Recent delivery failures present',
        `${data.overall.summary.failed24h} failed deliver${data.overall.summary.failed24h === 1 ? 'y' : 'ies'} in the last 24 hours.`
      );
    }
    if (Number(data.overall?.summary?.pendingCount || 0) > 0) {
      pushFactor(
        'pending-deliveries',
        'warning',
        'Pending deliveries queued',
        `${data.overall.summary.pendingCount} pending deliver${data.overall.summary.pendingCount === 1 ? 'y remains' : 'ies remain'} in backlog.`
      );
    }
    if (String(data.eventSources?.configuration?.state || '').toLowerCase() === 'error') {
      pushFactor(
        'event-source-config',
        'critical',
        'Event source configuration error',
        'The configured event source is in an error state.'
      );
    }
  }

  if (data.processLifecycle?.abruptRestart?.detected) {
    pushFactor(
      'abrupt-restart',
      'warning',
      'Abrupt previous restart detected',
      'The previous process ended without a clean shutdown record.'
    );
  }

  return factors.slice(0, 6);
}

export function SystemStatusRoute({ mode = 'admin' }: { mode?: 'admin' | 'standalone' }) {
  const { spacing } = useDesignTokens();
  const { user } = useAuth();
  const { orgId, tenant } = useTenant();
  const isStandalone = mode === 'standalone';
  const isPortalSession = !!(user as any)?.isPortalSession;
  const [searchParams, setSearchParams] = useSearchParams();
  const [manualRefreshPending, setManualRefreshPending] = useState(false);
  const activeTab = (searchParams.get('tab') || 'overview') as TabKey;
  const selectedTab = TAB_KEYS.includes(activeTab) ? activeTab : 'overview';
  const [visitedTabs, setVisitedTabs] = useState(() => new Set<TabKey>([selectedTab]));
  const allowedViews = useMemo(() => {
    try {
      const stored = localStorage.getItem('integration_gateway_user');
      return stored ? (JSON.parse(stored)?.allowedViews ?? []) : [];
    } catch {
      return [] as string[];
    }
  }, []);
  const canViewPortalStatus = !isPortalSession || allowedViews.length === 0 || allowedViews.includes('system_status');

  const effectiveOrgId = orgId > 0 ? orgId : Number(searchParams.get('orgId') || 0);
  const isGlobalAdminMode = !isStandalone && !isPortalSession && effectiveOrgId <= 0;

  const { data, isLoading, error, dataUpdatedAt, refetch } = useQuery({
    queryKey: ['systemStatus', isGlobalAdminMode ? 'global' : effectiveOrgId],
    queryFn: () => getSystemStatus(isGlobalAdminMode ? null : effectiveOrgId),
    enabled: canViewPortalStatus && (effectiveOrgId > 0 || isGlobalAdminMode),
    staleTime: 20000,
  });

  const handleManualRefresh = async () => {
    setManualRefreshPending(true);
    try {
      await refetch();
    } finally {
      setManualRefreshPending(false);
    }
  };

  const setTab = (key: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', key);
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    setVisitedTabs((current) => new Set(current).add(selectedTab));
  }, [selectedTab]);

  const lastUpdatedAge = dataUpdatedAt ? Math.floor((Date.now() - dataUpdatedAt) / 1000) : null;

  const overallStatus = useMemo(() => getOverallStatusPresentation(data?.overall?.status), [data?.overall?.status]);
  const lifecycleStatus = useMemo(
    () => getProcessLifecyclePresentation(data?.processLifecycle?.current),
    [data?.processLifecycle?.current]
  );
  const workerSummary = data?.workers?.summary;
  const configurationPresentation = useMemo(
    () => getEventSourceConfigurationPresentation(data?.eventSources?.configuration),
    [data?.eventSources?.configuration]
  );
  const isGlobalScope = data?.scope === 'global';
  const organizations = data?.organizations || [];
  const viewingLabel = isGlobalScope
    ? 'Viewing: All Organizations'
    : effectiveOrgId > 0
      ? `Viewing: ${tenant?.tenantName || `Org ${effectiveOrgId}`}`
      : 'Viewing: Scope Unknown';
  const overallHealthFactors = useMemo(() => getOverallHealthFactors(data), [data]);

  const directionMix = data?.traffic?.directionMixLast60m || {};
  const backlogRows = [
    {
      label: 'Pending Deliveries',
      value: Object.values(data?.backlogs?.pendingDeliveries || {}).reduce((sum, count) => sum + count, 0),
    },
    { label: 'DLQ', value: Object.values(data?.backlogs?.dlq || {}).reduce((sum, count) => sum + count, 0) },
    {
      label: 'Scheduled Integrations',
      value: Object.values(data?.backlogs?.scheduledIntegrations || {}).reduce((sum, count) => sum + count, 0),
    },
  ];

  if (isPortalSession && !canViewPortalStatus) {
    return (
      <PageTemplate title="System status" breadcrumb={[{ label: isStandalone ? 'Status' : 'Administration' }]}>
        <StatePanel
          size="regular"
          title="System Status is unavailable"
          description="Ask your administrator to add the System Status view to this portal profile."
        />
      </PageTemplate>
    );
  }

  const tabItems = [
    {
      key: 'overview',
      label: 'Overview',
      children: (
        <Stack gap={4}>
          {overallHealthFactors.length > 0 && (
            <TitledCard title="Health Drivers">
              <Stack gap={3}>
                {overallHealthFactors.map((factor) => (
                  <Stack key={factor.key} gap={1}>
                    <Stack direction="horizontal" gap={2} align="center">
                      {statusTag(
                        factor.severity === 'critical' ? 'Critical' : factor.severity === 'warning' ? 'Warning' : 'Info',
                        factor.severity === 'critical' ? 'red' : factor.severity === 'warning' ? 'warning' : 'blue'
                      )}
                      <Text strong>{factor.label}</Text>
                    </Stack>
                    <AstryxText color="secondary">{factor.detail}</AstryxText>
                  </Stack>
                ))}
              </Stack>
            </TitledCard>
          )}

          <Grid columns={cards(4, 200)} gap={4} width="100%">
            <Cell>
              <Card padding={3}>
                <Stat
                  title="Overall Health"
                  value={overallStatus.label}
                  prefix={
                    overallStatus.color === 'green' ? (
                      <GatewayIcon name="CheckCircleOutlined" />
                    ) : overallStatus.color === 'red' ? (
                      <GatewayIcon name="ExclamationCircleOutlined" />
                    ) : (
                      <GatewayIcon name="WarningOutlined" />
                    )
                  }
                />
              </Card>
            </Cell>
            <Cell>
              <Card padding={3}>
                <Stat
                  title="Process State"
                  value={lifecycleStatus.label}
                  prefix={
                    lifecycleStatus.color === 'green' ? (
                      <GatewayIcon name="CheckCircleOutlined" />
                    ) : lifecycleStatus.color === 'orange' ? (
                      <GatewayIcon name="WarningOutlined" />
                    ) : (
                      <GatewayIcon name="ClockCircleOutlined" />
                    )
                  }
                />
              </Card>
            </Cell>
            <Cell>
              <Card padding={3}>
                <Stat title="Alerts" value={data?.overall?.alertCount?.total ?? 0} />
              </Card>
            </Cell>
            <Cell>
              <Card padding={3}>
                <Stat
                  title={isGlobalScope ? 'Organizations' : 'Deliveries (24h)'}
                  value={
                    isGlobalScope
                      ? (data?.globalSummary?.organizationCount ?? 0)
                      : (data?.overall?.summary?.deliveries24h ?? 0)
                  }
                />
              </Card>
            </Cell>
          </Grid>

          <Grid columns={cards(3)} gap={4} width="100%">
            <Cell>
              <TitledCard title="Traffic Windows">
                <KeyValueTable
                  rows={[
                    { label: 'Deliveries · 5m', value: data?.traffic?.deliveries?.last5m ?? 0 },
                    { label: 'Deliveries · 15m', value: data?.traffic?.deliveries?.last15m ?? 0 },
                    { label: 'Deliveries · 60m', value: data?.traffic?.deliveries?.last60m ?? 0 },
                    ...(!isGlobalScope
                      ? [
                          {
                            label: 'Success Rate · 24h',
                            value: formatPercentage(data?.overall?.summary?.successRate24h),
                          },
                          { label: 'P95 Response', value: formatDuration(data?.overall?.summary?.p95ResponseTimeMs) },
                        ]
                      : []),
                    { label: 'Inbound Events · 60m', value: data?.traffic?.inboundEvents?.last60m ?? 0 },
                    { label: 'Inbound Events · 24h', value: data?.traffic?.inboundEvents?.last24h ?? 0 },
                    { label: 'Uptime', value: data?.process?.uptime?.formatted || '—' },
                  ]}
                />
              </TitledCard>
            </Cell>
            <Cell>
              <TitledCard title="Backlog Snapshot">
                <KeyValueTable rows={backlogRows.map((row) => ({ label: row.label, value: row.value }))} />
              </TitledCard>
            </Cell>
            <Cell>
              <TitledCard title="Log Freshness">
                <KeyValueTable
                  rows={[
                    {
                      label: 'App Log',
                      value: `${data?.logs?.app?.status || 'unknown'} · ${formatAgeLabel(data?.logs?.app?.modifiedAt)}`,
                    },
                    {
                      label: 'Access Log',
                      value: `${data?.logs?.access?.status || 'unknown'} · ${formatAgeLabel(data?.logs?.access?.modifiedAt)}`,
                    },
                    {
                      label: 'Abrupt Restart',
                      value: data?.processLifecycle?.abruptRestart?.detected
                        ? `Yes · ${formatAgeLabel(data?.processLifecycle?.abruptRestart?.detectedAt)}`
                        : 'No',
                    },
                    {
                      label: isGlobalScope ? 'Configured Event Sources' : 'Event Source Config',
                      value: isGlobalScope
                        ? `${data?.globalSummary?.eventSourceConfiguredCount ?? 0}/${data?.globalSummary?.organizationCount ?? 0}`
                        : configurationPresentation.label,
                    },
                    {
                      label: 'Workers Healthy',
                      value: workerSummary ? `${workerSummary.healthy}/${workerSummary.total}` : '—',
                    },
                    {
                      label: 'Sender Profiles',
                      value: isGlobalScope
                        ? `${data?.senderProfiles?.summary?.total ?? 0} across ${data?.senderProfiles?.summary?.organizationCount ?? 0} orgs`
                        : `${data?.senderProfiles?.summary?.active ?? 0}/${data?.senderProfiles?.summary?.total ?? 0} active`,
                    },
                  ]}
                />
              </TitledCard>
            </Cell>
          </Grid>

          {isGlobalScope && (
            <TitledCard title="Organization Health">
              <KeyValueTable
                rows={[
                  {
                    label: 'Critical organizations',
                    value: data?.globalSummary?.organizationStatusCounts?.critical ?? 0,
                  },
                  {
                    label: 'Warning organizations',
                    value: data?.globalSummary?.organizationStatusCounts?.warning ?? 0,
                  },
                ]}
              />
              <OrganizationStatusTable organizations={organizations} />
            </TitledCard>
          )}
        </Stack>
      ),
    },
    {
      key: 'workers',
      label: 'Workers',
      children: <WorkerTable workers={data?.workers?.items || []} />,
    },
    {
      key: 'event-sources',
      label: 'Event Sources',
      children: (
        <Stack gap={4}>
          <TitledCard title="Configuration">
            <KeyValueTable
              rows={
                isGlobalScope
                  ? [
                      { label: 'View', value: 'Global' },
                      { label: 'Configured Orgs', value: data?.globalSummary?.eventSourceConfiguredCount ?? 0 },
                      { label: 'Not Configured Orgs', value: data?.globalSummary?.eventSourceNotConfiguredCount ?? 0 },
                      { label: 'Running Adapters', value: data?.eventSources?.manager?.adapterCount ?? 0 },
                      { label: 'Manager Sync Error', value: data?.eventSources?.manager?.lastSyncErrorMessage || '—' },
                      {
                        label: 'Sender Profiles',
                        value: `${data?.senderProfiles?.summary?.total ?? 0} across ${data?.senderProfiles?.summary?.organizationCount ?? 0} orgs`,
                      },
                    ]
                  : [
                      { label: 'State', value: configurationPresentation.label },
                      { label: 'Configured', value: data?.eventSources?.configuration?.configured ? 'Yes' : 'No' },
                      { label: 'Source Type', value: data?.eventSources?.configuration?.sourceType || '—' },
                      { label: 'Config Origin', value: data?.eventSources?.configuration?.configOrigin || '—' },
                      {
                        label: 'Configuration Error',
                        value: data?.eventSources?.configuration?.error?.errorMessage || '—',
                      },
                      { label: 'Sender Profiles', value: data?.senderProfiles?.summary?.total ?? 0 },
                      { label: 'Default Sender', value: data?.senderProfiles?.defaultProfile?.fromEmail || '—' },
                    ]
              }
            />
          </TitledCard>
          <TitledCard title="Sender Profiles">
            {isGlobalScope ? (
              <KeyValueTable
                rows={[
                  { label: 'Total Profiles', value: data?.senderProfiles?.summary?.total ?? 0 },
                  { label: 'Active Profiles', value: data?.senderProfiles?.summary?.active ?? 0 },
                  { label: 'Inactive Profiles', value: data?.senderProfiles?.summary?.inactive ?? 0 },
                  { label: 'Default Profiles', value: data?.senderProfiles?.summary?.defaultCount ?? 0 },
                  {
                    label: 'Organizations Using Profiles',
                    value: data?.senderProfiles?.summary?.organizationCount ?? 0,
                  },
                  {
                    label: 'Providers',
                    value: Object.keys(data?.senderProfiles?.summary?.providers || {}).length
                      ? Object.entries(data?.senderProfiles?.summary?.providers || {})
                          .map(([provider, count]) => `${provider}: ${count}`)
                          .join(' · ')
                      : '—',
                  },
                ]}
              />
            ) : (data?.senderProfiles?.items?.length || 0) > 0 ? (
              <SenderProfilesTable items={data?.senderProfiles?.items || []} />
            ) : (
              <StatePanel size="compact" glyph="searching" title="No sender profiles" />
            )}
          </TitledCard>
          {!isGlobalScope &&
          (data?.eventSources?.configuration?.state === 'not_configured' ||
            (data?.eventSources?.orgAdapters?.length || 0) === 0) ? (
            <Text type="secondary">
              No event source is configured for this organization. This is different from a failed adapter.
            </Text>
          ) : (
            <EventSourceTable adapters={data?.eventSources?.orgAdapters || []} />
          )}
        </Stack>
      ),
    },
    {
      key: 'runtime',
      label: 'Runtime',
      children: (
        <Grid columns={cards(2)} gap={4} width="100%">
          <Cell>
            <TitledCard title="Application Runtime">
              <KeyValueTable
                rows={[
                  { label: 'Version', value: data?.process?.appVersion || '—' },
                  { label: 'Node', value: data?.process?.nodeVersion || '—' },
                  { label: 'Environment', value: data?.process?.environment || '—' },
                  { label: 'PID', value: data?.process?.pid ?? '—' },
                  { label: 'Started', value: formatDateTime(data?.process?.startedAt) },
                  { label: 'Lifecycle Status', value: lifecycleStatus.label },
                  { label: 'Lifecycle Updated', value: formatDateTime(data?.processLifecycle?.current?.updatedAt) },
                  { label: 'Drain Reason', value: data?.processLifecycle?.current?.reason || '—' },
                  { label: 'MySQL', value: data?.process?.mysql?.status || '—' },
                ]}
              />
            </TitledCard>
          </Cell>
          <Cell>
            <TitledCard title="Memory & Host">
              <KeyValueTable
                rows={[
                  {
                    label: 'Node Heap Used',
                    value:
                      data?.process?.memory?.stats?.nodeHeapUsedMB !== undefined
                        ? `${data.process.memory.stats.nodeHeapUsedMB} MB`
                        : '—',
                  },
                  {
                    label: 'Node Heap Limit',
                    value:
                      data?.process?.memory?.stats?.nodeHeapLimitMB !== undefined
                        ? `${data.process.memory.stats.nodeHeapLimitMB} MB`
                        : '—',
                  },
                  {
                    label: 'Node Heap Usage',
                    value:
                      data?.process?.memory?.stats?.nodeHeapUsagePercent !== undefined
                        ? formatPercentage(data.process.memory.stats.nodeHeapUsagePercent, 0)
                        : '—',
                  },
                  {
                    label: 'RSS',
                    value:
                      data?.process?.memory?.stats?.processRssMB !== undefined
                        ? `${data.process.memory.stats.processRssMB} MB`
                        : data?.process?.memory?.stats?.rss !== undefined
                          ? `${data.process.memory.stats.rss} MB`
                          : '—',
                  },
                  {
                    label: 'Host Memory Usage',
                    value:
                      data?.process?.memory?.stats?.hostUsagePercent !== undefined
                        ? formatPercentage(data.process.memory.stats.hostUsagePercent, 0)
                        : '—',
                  },
                  { label: 'Host Free Memory', value: formatBytes(data?.process?.host?.freeMemoryBytes) },
                  { label: 'Host Total Memory', value: formatBytes(data?.process?.host?.totalMemoryBytes) },
                  {
                    label: 'Host Load',
                    value: Array.isArray(data?.process?.host?.loadAverage)
                      ? data?.process?.host?.loadAverage?.map((value) => value.toFixed(2)).join(' / ')
                      : '—',
                  },
                  { label: 'Hostname', value: data?.process?.host?.hostname || '—' },
                ]}
              />
            </TitledCard>
          </Cell>
          <Cell full>
            <TitledCard title="Lifecycle Diagnostics">
              <KeyValueTable
                rows={[
                  { label: 'Current Status', value: lifecycleStatus.label },
                  { label: 'Current PID', value: data?.processLifecycle?.current?.pid ?? '—' },
                  { label: 'Current Started', value: formatDateTime(data?.processLifecycle?.current?.startedAt) },
                  { label: 'Current Updated', value: formatDateTime(data?.processLifecycle?.current?.updatedAt) },
                  { label: 'Current Stopped', value: formatDateTime(data?.processLifecycle?.current?.stoppedAt) },
                  { label: 'Current Error', value: data?.processLifecycle?.current?.error?.message || '—' },
                  {
                    label: 'Abrupt Previous Restart',
                    value: data?.processLifecycle?.abruptRestart?.detected ? 'Detected' : 'Not detected',
                  },
                  {
                    label: 'Abrupt Restart Detected At',
                    value: formatDateTime(data?.processLifecycle?.abruptRestart?.detectedAt),
                  },
                  { label: 'Previous PID', value: data?.processLifecycle?.abruptRestart?.previousPid ?? '—' },
                  { label: 'Previous Status', value: data?.processLifecycle?.abruptRestart?.previousStatus || '—' },
                  {
                    label: 'Previous Started',
                    value: formatDateTime(data?.processLifecycle?.abruptRestart?.previousStartedAt),
                  },
                  {
                    label: 'Previous Updated',
                    value: formatDateTime(data?.processLifecycle?.abruptRestart?.previousUpdatedAt),
                  },
                  { label: 'Previous Reason', value: data?.processLifecycle?.abruptRestart?.previousReason || '—' },
                ]}
              />
            </TitledCard>
          </Cell>
          <Cell full>
            <TitledCard title="Log Files">
              <DataTable
                label="Log files"
                rowKey={(row: any) => row.key}
                dataSource={[
                  { key: 'app', label: 'App Log', ...data?.logs?.app },
                  { key: 'access', label: 'Access Log', ...data?.logs?.access },
                ]}
                columns={[
                  { title: 'Log', dataIndex: 'label', key: 'label' },
                  {
                    title: 'Status',
                    key: 'status',
                    render: (_: unknown, row: any) =>
                      statusTag(
                        String(row.status || 'unknown'),
                        row.status === 'fresh'
                          ? 'green'
                          : row.status === 'stale'
                            ? 'warning'
                            : row.status === 'error'
                              ? 'red'
                              : 'default'
                      ),
                  },
                  { title: 'Modified', key: 'modifiedAt', render: (_: unknown, row: any) => formatDateTime(row.modifiedAt) },
                  {
                    title: 'Age',
                    key: 'age',
                    render: (_: unknown, row: any) => (row.modifiedAt ? formatAgeLabel(row.modifiedAt) : '—'),
                  },
                  { title: 'Size', key: 'size', render: (_: unknown, row: any) => formatBytes(row.sizeBytes) },
                  { title: 'File', dataIndex: 'fileName', key: 'fileName', render: (value: string) => value || '—' },
                ]}
              />
            </TitledCard>
          </Cell>
        </Grid>
      ),
    },
    {
      key: 'traffic',
      label: 'Traffic & Backlog',
      children: (
        <Grid columns={cards(2)} gap={4} width="100%">
          <Cell>
            <TitledCard title="Direction Mix (60m)">
              {Object.keys(directionMix).length === 0 ? (
                <StatePanel size="compact" glyph="searching" title="No direction data" />
              ) : (
                <Text type="secondary">
                  {Object.entries(directionMix)
                    .map(([direction, count]) => `${humanizeKey(direction)}: ${count}`)
                    .join(' · ')}
                </Text>
              )}
            </TitledCard>
          </Cell>
          <Cell>
            <TitledCard title="Backlog Breakdown">
              <KeyValueTable
                rows={[
                  { label: 'Pending Deliveries', value: Object.entries(data?.backlogs?.pendingDeliveries || {}).map(([key, value]) => `${humanizeKey(key)}: ${value}`).join(' · ') || '0' },
                  { label: 'DLQ', value: Object.entries(data?.backlogs?.dlq || {}).map(([key, value]) => `${humanizeKey(key)}: ${value}`).join(' · ') || '0' },
                  { label: 'Scheduled Integrations', value: Object.entries(data?.backlogs?.scheduledIntegrations || {}).map(([key, value]) => `${humanizeKey(key)}: ${value}`).join(' · ') || '0' },
                ]}
              />
            </TitledCard>
          </Cell>
          <Cell full>
            <TitledCard title="Scheduled Jobs">
              <Grid columns={cards(3, 200)} gap={4} width="100%">
                <Cell>
                  <Stat title="Total" value={data?.scheduledJobs?.summary?.total ?? 0} />
                </Cell>
                <Cell>
                  <Stat title="Active" value={data?.scheduledJobs?.summary?.active ?? 0} />
                </Cell>
                <Cell>
                  <Stat title="Loaded Tasks" value={data?.scheduledJobs?.worker?.loadedTasks ?? 0} />
                </Cell>
              </Grid>
              <DataTable
                label="Recent scheduled job runs"
                rowKey={(row: any) => `${row.integrationId}-${row.correlationId}`}
                dataSource={data?.scheduledJobs?.recentExecutions || []}
                columns={[
                  { title: 'Job', dataIndex: 'integrationName', key: 'integrationName' },
                  {
                    title: 'Status',
                    key: 'status',
                    render: (_: unknown, row: any) =>
                      statusTag(
                        String(row.status || 'unknown'),
                        row.status === 'success' ? 'green' : row.status === 'failed' ? 'red' : 'default'
                      ),
                  },
                  { title: 'Started', key: 'startedAt', render: (_: unknown, row: any) => formatDateTime(row.startedAt) },
                  { title: 'Duration', key: 'durationMs', render: (_: unknown, row: any) => formatDuration(row.durationMs) },
                  { title: 'Records', dataIndex: 'recordsFetched', key: 'recordsFetched' },
                ]}
              />
            </TitledCard>
          </Cell>
        </Grid>
      ),
    },
    {
      key: 'alerts',
      label: 'Alerts',
      children: <AlertsList data={data as SystemStatusResponse} />,
    },
  ];

  return (
    <div style={{ padding: isStandalone ? spacing[4] : spacing[6] }}>
      <PageTemplate
        as="div"
        breadcrumb={[{ label: isStandalone ? 'Status' : 'Administration' }]}
        title="System diagnostics"
        description={`${viewingLabel} · ${dataUpdatedAt ? `Updated ${lastUpdatedAge}s ago` : 'Live diagnostics'}`}
        titleSuffix={isPortalSession ? <PortalScopeBadge /> : undefined}
        actions={
          <Stack direction="horizontal" gap={2} wrap="wrap">
            <Button label={manualRefreshPending ? 'Refreshing…' : 'Refresh'} variant="secondary" isLoading={manualRefreshPending} onClick={() => void handleManualRefresh()} />
          </Stack>
        }
      >
        <ServiceStatusStrip placement="system-status" role={user?.role} />
        {error && <Banner status="error" title="Failed to load system status" description={(error as Error).message} />}

        {data?.processLifecycle?.current?.status === 'draining' && (
          <Banner
            status="warning"
            title="Application is draining"
            description={
              data?.processLifecycle?.current?.reason
                ? `New traffic should be routed away from this instance. Drain reason: ${data.processLifecycle.current.reason}`
                : 'New traffic should be routed away from this instance while background work winds down.'
            }
            className="console-margin-bottom-4"
          />
        )}

        {data?.processLifecycle?.abruptRestart?.detected && (
          <Banner
            status="warning"
            title="Abrupt previous restart detected"
            description={`The previous process did not record a clean stop. Detected ${formatAgeLabel(data.processLifecycle.abruptRestart.detectedAt)}.`}
            className="console-margin-bottom-4"
          />
        )}

        {isLoading && !data ? (
          <Card padding={3}>
            <AstryxText color="secondary">Loading system status…</AstryxText>
          </Card>
        ) : !data ? (
          <Card padding={3}>
            <StatePanel size="regular" glyph="searching" title="No system status data" />
          </Card>
        ) : (
          <div className="system-status-tabs">
            <TabList
              aria-label="System status sections"
              className="system-status-tab-list"
              hasDivider
              onChange={setTab}
              overflow="visible"
              role="tablist"
              size="md"
              value={selectedTab}
            >
              {tabItems.map((item) => (
                <Tab
                  key={item.key}
                  id={`system-status-${item.key}-tab`}
                  value={item.key}
                  label={item.label}
                  panelId={`system-status-${item.key}-panel`}
                />
              ))}
            </TabList>
            {tabItems.map(
              (item) =>
                visitedTabs.has(item.key as TabKey) && (
                  <div
                    key={item.key}
                    id={`system-status-${item.key}-panel`}
                    role="tabpanel"
                    aria-labelledby={`system-status-${item.key}-tab`}
                    hidden={selectedTab !== item.key}
                    tabIndex={0}
                  >
                    {item.children}
                  </div>
                )
            )}
          </div>
        )}
      </PageTemplate>
    </div>
  );
}

export default SystemStatusRoute;
