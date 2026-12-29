import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Grid } from '@astryxdesign/core/Grid';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useState } from 'react';
import { LoadingState } from '../../components/common/ConsoleStates';
import { FilterBar } from '../../components/common/FilterBar';
import { PageTemplate } from '../../components/common/PageTemplate';
import { RowTable } from '../../components/common/RowTable';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { Metric, MetricStrip, Panel } from '../../design-system/primitives';
import {
  getActivityCategories,
  getActivityEvents,
  getUserActivities,
  getUserActivityStats,
  type UserActivity,
  type UserActivityStats,
} from '../../services/api';
import { formatDate, formatDateTimeWithSeconds, formatTime } from '../../utils/format';
import { codeLabel, roleLabel } from '../../utils/labels';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 'YYYY-MM-DD';
const PAGE_SIZES = ['25', '50', '100', '200'].map((value) => ({ label: `${value} per page`, value }));

export const getCategoryVariant = (category: string) => {
  const variants: Record<string, 'neutral' | 'info' | 'success' | 'warning' | 'error'> = {
    authentication: 'success',
    navigation: 'neutral',
    feature_usage: 'info',
    data_operation: 'warning',
    administration: 'info',
    error: 'error',
  };
  return variants[category] || 'neutral';
};

const Item = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <Stack gap={0}>
    <Text type="supporting" color="secondary">{label}</Text>
    {typeof children === 'string' || typeof children === 'number' ? <Text>{children}</Text> : children}
  </Stack>
);

export function UserActivityRoute() {
  const defaultFrom = () => dayjs().subtract(30, 'days').format(DAY);
  const defaultTo = () => dayjs().format(DAY);
  const [fromDay, setFromDay] = useState(defaultFrom);
  const [toDay, setToDay] = useState(defaultTo);
  const [searchInput, setSearchInput] = useState('');
  const [userIdInput, setUserIdInput] = useState('');
  const [selectedEvent, setSelectedEvent] = useState<string | undefined>();
  const [selectedCategory, setSelectedCategory] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [selectedActivity, setSelectedActivity] = useState<UserActivity | null>(null);

  // An unfinished or invalid date keeps the last good range instead of querying nonsense.
  const start = DATE.test(fromDay) ? dayjs(fromDay).startOf('day') : dayjs().subtract(30, 'days').startOf('day');
  const end = DATE.test(toDay) ? dayjs(toDay).endOf('day') : dayjs().endOf('day');
  const searchText = searchInput.trim();
  const selectedUserId = userIdInput.trim() || undefined;
  const customRange = fromDay !== defaultFrom() || toDay !== defaultTo();

  const { data: activitiesData, isLoading, error, refetch } = useQuery({
    queryKey: ['user-activities', start.valueOf(), end.valueOf(), searchText, selectedEvent, selectedCategory, selectedUserId, page, pageSize],
    queryFn: () =>
      getUserActivities({
        startDate: start.toISOString(),
        endDate: end.toISOString(),
        page,
        limit: pageSize,
        ...(searchText && { search: searchText }),
        ...(selectedEvent && { event: selectedEvent }),
        ...(selectedCategory && { category: selectedCategory }),
        ...(selectedUserId && { userId: selectedUserId }),
      }),
    staleTime: 30_000,
  });

  const { data: statsData } = useQuery({
    queryKey: ['user-activity-stats', start.valueOf(), end.valueOf(), selectedUserId],
    queryFn: () => getUserActivityStats({ startDate: start.toISOString(), endDate: end.toISOString(), ...(selectedUserId && { userId: selectedUserId }) }),
  });
  const { data: eventTypesData } = useQuery({ queryKey: ['activity-events'], queryFn: getActivityEvents });
  const { data: categoriesData } = useQuery({ queryKey: ['activity-categories'], queryFn: getActivityCategories });

  const activities: UserActivity[] = activitiesData?.activities || [];
  const total = activitiesData?.pagination?.total || 0;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const stats: UserActivityStats | undefined = statsData;
  const anyFilter = customRange || searchInput || userIdInput || selectedEvent || selectedCategory;

  const touch = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setPage(1);
  };

  const a = selectedActivity;

  return (
    <PageTemplate
      title="User activity"
      description="Audit user actions across the integration gateway"
      actions={<Button label="Refresh" variant="secondary" isLoading={isLoading} onClick={() => void refetch()} />}
    >
      <Stack gap={4}>
        {stats && (
          <section aria-label="Activity summary">
            <MetricStrip className="ds-metrics--four">
              <Metric label="Activities in period" value={stats.totalActivities} />
              <Metric label="Unique users" value={stats.uniqueUsers} />
              <Metric label="Most common event" value={stats.eventsByType[0]?.event ? codeLabel(stats.eventsByType[0].event) : '—'} detail={`${stats.eventsByType[0]?.count || 0} occurrences`} />
              <Metric label="Most common category" value={stats.activitiesByCategory[0]?.category ? codeLabel(stats.activitiesByCategory[0].category) : '—'} detail={`${stats.activitiesByCategory[0]?.count || 0} activities`} />
            </MetricStrip>
          </section>
        )}

        <FilterBar
          rightSlot={
            anyFilter ? (
              <Button
                label="Clear filters"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setFromDay(defaultFrom());
                  setToDay(defaultTo());
                  setSearchInput('');
                  setUserIdInput('');
                  setSelectedEvent(undefined);
                  setSelectedCategory(undefined);
                  setPage(1);
                }}
              />
            ) : null
          }
        >
          <Grid columns={{ minWidth: 170, max: 6 }} gap={3} width="100%">
            <TextInput label="From day" placeholder={DAY} value={fromDay} status={!DATE.test(fromDay) ? { type: 'error', message: 'Use YYYY-MM-DD' } : undefined} onChange={touch(setFromDay)} />
            <TextInput label="To day" placeholder={DAY} value={toDay} status={!DATE.test(toDay) ? { type: 'error', message: 'Use YYYY-MM-DD' } : undefined} onChange={touch(setToDay)} />
            <TextInput label="Search activity" placeholder="Email, event, page, or feature" value={searchInput} onChange={touch(setSearchInput)} />
            <Selector label="Event" placeholder="All events" hasClear value={selectedEvent ?? null} options={(eventTypesData?.events ?? []).map((event) => ({ label: codeLabel(event), value: event }))} onChange={(value) => { setSelectedEvent(value || undefined); setPage(1); }} />
            <Selector label="Category" placeholder="All categories" hasClear value={selectedCategory ?? null} options={(categoriesData?.categories ?? []).map((category) => ({ label: codeLabel(category), value: category }))} onChange={(value) => { setSelectedCategory(value || undefined); setPage(1); }} />
            <TextInput label="User ID" placeholder="Exact user ID" value={userIdInput} onChange={touch(setUserIdInput)} />
          </Grid>
        </FilterBar>

        {error && (
          <Banner
            status="error"
            title="Could not load user activity"
            description={error instanceof Error ? error.message : 'An unexpected error occurred.'}
            endContent={<Button label="Retry" variant="secondary" size="sm" onClick={() => void refetch()} />}
          />
        )}

        <section aria-label="User activity events">
          <Stack direction="horizontal" gap={2}>
            <Text weight="semibold">Activity events</Text>
            <Text color="secondary">{total.toLocaleString()} total</Text>
          </Stack>
          {isLoading ? (
            <LoadingState />
          ) : activities.length === 0 && !error ? (
            <StatePanel glyph="searching" tone="neutral" size="compact" title="No activity matches these filters" description="Change the date range or clear a filter." />
          ) : (
            <RowTable<UserActivity>
              label="User activity events"
              rows={activities}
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
                {
                  key: 'user',
                  header: 'User',
                  render: (row) => (
                    <Stack gap={0}>
                      <Text weight="semibold">{row.userEmail}</Text>
                      <Text color="secondary" className="console-type-caption">{roleLabel(row.userRole)}</Text>
                    </Stack>
                  ),
                },
                {
                  key: 'event',
                  header: 'Event',
                  width: 'minmax(0, 1.3fr)',
                  render: (row) => (
                    <Stack gap={0}>
                      <Text>{codeLabel(row.event)}</Text>
                      <StatusBadge label={codeLabel(row.category)} variant={getCategoryVariant(row.category)} size="small" />
                    </Stack>
                  ),
                },
                {
                  key: 'location',
                  header: 'Page/Feature',
                  width: 'minmax(0, 1.3fr)',
                  render: (row) => (
                    <Stack gap={0}>
                      {row.page && <Text type="code" maxLines={1} hasTruncateTooltip>{row.page}</Text>}
                      {row.feature && <Text color="secondary" className="console-type-caption">{row.feature}</Text>}
                      {!row.page && !row.feature && <Text color="secondary">-</Text>}
                    </Stack>
                  ),
                },
                { key: 'action', header: 'Action', render: (row) => (row.action ? <Text>{row.action}</Text> : <Text color="secondary">-</Text>) },
                // Page views are stored without a flag; only an explicit false is a failure.
                { key: 'status', header: 'Status', width: '6rem', render: (row) => <StatusBadge status={row.success === false ? 'FAILED' : 'SUCCESS'} label={row.success === false ? 'Failed' : 'Success'} size="small" /> },
                { key: 'duration', header: 'Duration', width: '6rem', render: (row) => (row.duration ? <Text hasTabularNumbers>{row.duration}ms</Text> : <Text color="secondary">-</Text>) },
                { key: 'details', header: 'Details', width: '6rem', render: (row) => <Button label="Details" variant="ghost" size="sm" aria-label={`Details for ${row.userEmail || row.event || 'this activity'}`} onClick={() => setSelectedActivity(row)} /> },
              ]}
            />
          )}
          {total > 0 && (
            <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap" paddingBlockStart={3}>
              <Text color="secondary">{`Page ${page} of ${lastPage}`}</Text>
              <Stack direction="horizontal" gap={2} align="center">
                <Selector label="Rows per page" value={String(pageSize)} options={PAGE_SIZES} onChange={(value) => { setPageSize(Number(value)); setPage(1); }} />
                <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
                <Button label="Next" variant="secondary" size="sm" isDisabled={page >= lastPage} onClick={() => setPage(page + 1)} />
              </Stack>
            </Stack>
          )}
        </section>

        <Drawer isOpen={Boolean(a)} onOpenChange={(open) => { if (!open) setSelectedActivity(null); }} label="Activity details">
          {a && (
            <Stack gap={4} padding={4}>
              <Text type="large">Activity details</Text>
              <Panel title="Event information">
                <Stack gap={2}>
                  <Item label="Event">{codeLabel(a.event)}</Item>
                  <Item label="Category"><StatusBadge label={codeLabel(a.category)} variant={getCategoryVariant(a.category)} /></Item>
                  <Item label="Timestamp">{formatDateTimeWithSeconds(a.timestamp)}</Item>
                  <Item label="Status"><StatusBadge status={a.success === false ? 'FAILED' : 'SUCCESS'} label={a.success === false ? 'Failed' : 'Success'} /></Item>
                  {a.errorMessage && <Item label="Error">{a.errorMessage}</Item>}
                </Stack>
              </Panel>
              <Panel title="User information">
                <Stack gap={2}>
                  <Item label="Email">{a.userEmail}</Item>
                  <Item label="Role">{roleLabel(a.userRole)}</Item>
                  <Item label="User ID"><Text type="code" maxLines={1} hasTruncateTooltip>{a.userId}</Text></Item>
                  <Item label="Organization ID"><Text type="code" maxLines={1} hasTruncateTooltip>{String(a.orgId ?? '-')}</Text></Item>
                </Stack>
              </Panel>
              <Panel title="Location and context">
                <Stack gap={2}>
                  <Item label="Page">{a.page ? <Text type="code" maxLines={1} hasTruncateTooltip>{a.page}</Text> : '-'}</Item>
                  <Item label="Feature">{a.feature || '-'}</Item>
                  <Item label="Action">{a.action || '-'}</Item>
                  {a.duration ? <Item label="Duration">{`${a.duration}ms`}</Item> : null}
                  <Item label="Session ID">{a.sessionId ? <Text type="code" maxLines={1} hasTruncateTooltip>{a.sessionId}</Text> : '-'}</Item>
                </Stack>
              </Panel>
              <Panel title="Technical details">
                <Stack gap={2}>
                  <Item label="IP address">{a.ipAddress ? <Text type="code" maxLines={1} hasTruncateTooltip>{a.ipAddress}</Text> : '-'}</Item>
                  <Item label="User agent">{a.userAgent || '-'}</Item>
                </Stack>
              </Panel>
              {a.changes && (
                <Panel title="Changes">
                  <Stack gap={2}>
                    {a.changes.before && (
                      <div>
                        <Text weight="semibold">Before:</Text>
                        <pre className="ui-extracted-ba9e913f21">{JSON.stringify(a.changes.before, null, 2)}</pre>
                      </div>
                    )}
                    {a.changes.after && (
                      <div>
                        <Text weight="semibold">After:</Text>
                        <pre className="ui-extracted-ba9e913f21">{JSON.stringify(a.changes.after, null, 2)}</pre>
                      </div>
                    )}
                  </Stack>
                </Panel>
              )}
              {a.metadata && Object.keys(a.metadata).length > 0 && (
                <Panel title="Metadata">
                  <pre className="console-type-caption">{JSON.stringify(a.metadata, null, 2)}</pre>
                </Panel>
              )}
              {a.target && (
                <Panel title="Target">
                  <pre className="console-type-caption">{JSON.stringify(a.target, null, 2)}</pre>
                </Panel>
              )}
            </Stack>
          )}
        </Drawer>
      </Stack>
    </PageTemplate>
  );
}
