import { AUDIT_TRAIL_WARNING, TEST_LABELS } from '../../testing/testLabels';
import { useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog } from '@astryxdesign/core/Dialog';
import { DropdownMenu, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';
import { MultiSelector } from '@astryxdesign/core/MultiSelector';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { MetaTag } from '../../../components/common/MetaTag';
import { LoadingState } from '../../../components/common/ConsoleStates';
import { RowTable } from '../../../components/common/RowTable';
import { StatePanel } from '../../../components/common/StatePanel';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { StatPillRow } from '../../../components/common/StatPillRow';
import { useNotify } from '../../../hooks/useNotify';
import { usePermissions } from '../../../hooks/usePermissions';
import { FEATURES, OPERATIONS } from '../../../utils/permissions';
import { deliverySummary, eventStatusLabel, SKIP_REASONS, skipReasonText } from '../eventWording';
import {
  getEventAudit,
  getEventAuditById,
  getEventAuditStats,
  exportEventAuditToCsv,
  insertTestNotificationQueueEvents,
  getEventTypes,
} from '../../../services/api';
import type { EventAuditRecord } from '../../../mocks/types';
import { formatDate, formatDateTimeWithSeconds, formatNumber } from '../../../utils/format';
import { createExportProgress } from '../../../utils/export-progress';
import { cssVar } from '../../../design-system/utils';
import { EventAuditDrawer } from '../components/EventAuditDrawer';
import { BulkImportModal } from '../components/BulkImportModal';
import { useTenant } from '../../../app/tenant-context';

const statusOptions = ['RECEIVED', 'PROCESSING', 'DELIVERED', 'SKIPPED', 'FAILED', 'STUCK'];
const skipCategoryOptions = [
  'DUPLICATE',
  'NO_WEBHOOK',
  'FILTER_MISMATCH',
  'CIRCUIT_BREAKER',
  'TRANSFORMATION_ERROR',
  'INVALID_PAYLOAD',
  'NO_ENTITY_CONTEXT',
  'PAYLOAD_TOO_LARGE',
  'SOURCE_FILTERED',
  'ACK_FAILURE',
  'INTEGRATION_SKIPPED',
  'WORKER_ERROR',
  'TEST_EVENT',
  'IMPORTED_RECORD_ONLY',
];
const sourceOptions = ['mysql', 'kafka', 'sqs', 'http'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (value: string) => DAY.test(value) && dayjs(value).format('YYYY-MM-DD') === value;
const PAGE_SIZES = ['10', '20', '50', '100'];

const SOURCE_NAMES: Record<string, string> = { mysql: 'MySQL', kafka: 'Kafka', sqs: 'SQS', http: 'HTTP', http_push: 'HTTP' };
const sourceName = (source?: string) => (source ? SOURCE_NAMES[source.toLowerCase()] ?? source : '—');

/** The two typed days as a date range, or null when either is blank or not a day (YYYY-MM-DD). */
export function dayRange(from: string, to: string): [string, string] | null {
  return isDay(from) && isDay(to) ? [from, to] : null;
}

/** Those days as exact times in the reader's time zone, the one the table shows. The last day counts in full. */
export function dayBounds(range: [string, string] | null): { startDate?: string; endDate?: string } {
  if (!range) return {};
  return { startDate: dayjs(range[0]).startOf('day').toISOString(), endDate: dayjs(range[1]).endOf('day').toISOString() };
}

export interface TestEventsForm {
  orgId: number | null;
  orgUnitRid: number | null;
  phone: string;
  mrn: string;
  datetime: string;
  createdAt: string;
  limit: number | null;
  randomizeDates: boolean;
  randomDaysBack: number | null;
  randomDaysForward: number | null;
  eventTypes: string[];
}

/** What must be filled in before live test events are inserted. */
export function validateTestEvents(form: TestEventsForm): { orgId?: string; orgUnitRid?: string } {
  const errors: { orgId?: string; orgUnitRid?: string } = {};
  if (!form.orgUnitRid) errors.orgUnitRid = 'Please enter org unit RID';
  if (!form.orgId) errors.orgId = 'Please enter org ID';
  return errors;
}

/** The request body for inserting test events, leaving blank fields out. */
export function testEventsPayload(form: TestEventsForm) {
  return {
    orgId: Number(form.orgId),
    orgUnitRid: Number(form.orgUnitRid),
    phone: form.phone || undefined,
    mrn: form.mrn || undefined,
    datetime: form.datetime || undefined,
    createdAt: form.createdAt || undefined,
    limit: form.limit ? Number(form.limit) : undefined,
    eventTypes: form.eventTypes.length > 0 ? form.eventTypes : undefined,
    randomizeDates: Boolean(form.randomizeDates),
    randomDaysBack: form.randomDaysBack ? Number(form.randomDaysBack) : undefined,
    randomDaysForward: form.randomDaysForward ? Number(form.randomDaysForward) : undefined,
  };
}

const emptyTestForm = (orgId?: number): TestEventsForm => ({
  orgId: orgId || null,
  orgUnitRid: orgId || null,
  phone: '',
  mrn: '',
  datetime: '',
  createdAt: '',
  limit: null,
  randomizeDates: false,
  randomDaysBack: 7,
  randomDaysForward: 7,
  eventTypes: [],
});

export const EventAuditRoute = () => {
  const colors = cssVar.legacy;
  const notify = useNotify();
  const { orgId } = useTenant();
  const permissions = usePermissions();
  // The same rules as the two routes these call.
  const mayImport = permissions.can(FEATURES.EVENT_CATALOGUE, OPERATIONS.WRITE);
  const mayInsertTests = permissions.testIntegration();

  const [statusFilter, setStatusFilter] = useState<string>();
  const [sourceFilter, setSourceFilter] = useState<string>();
  const [eventTypeFilter, setEventTypeFilter] = useState<string>();
  const [skipCategoryFilter, setSkipCategoryFilter] = useState<string>();
  const [fromDay, setFromDay] = useState('');
  const [toDay, setToDay] = useState('');
  const dateRange = useMemo(() => dayRange(fromDay, toDay), [fromDay, toDay]);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selectedEvent, setSelectedEvent] = useState<EventAuditRecord | null>(null);
  // `?eventId=` deep-links straight into an event (e.g. from a delivery log's
  // "Source event" tab).
  const [searchParams, setSearchParams] = useSearchParams();
  const deepLinkedEventId = searchParams.get('eventId');
  const [selectedEventId, setSelectedEventId] = useState<string | null>(deepLinkedEventId);
  const [drawerOpen, setDrawerOpen] = useState(Boolean(deepLinkedEventId));
  const [exportLoading, setExportLoading] = useState(false);
  const [testModalOpen, setTestModalOpen] = useState(false);
  const [testLoading, setTestLoading] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [testForm, setTestForm] = useState<TestEventsForm>(emptyTestForm());
  const [testErrors, setTestErrors] = useState<{ orgId?: string; orgUnitRid?: string }>({});

  const { startDate, endDate } = useMemo(() => dayBounds(dateRange), [dateRange]);
  // What is typed stays as typed, so a space in the middle survives; only the request is trimmed.
  const searchTerm = search.trim();

  const {
    data: stats,
    isFetching: statsFetching,
    error: statsError,
    refetch: refetchStats,
  } = useQuery({
    // The status filter is left out: these counts are what the status is chosen from.
    queryKey: ['event-audit-stats', sourceFilter, eventTypeFilter, skipCategoryFilter, dateRange, searchTerm],
    queryFn: () =>
      getEventAuditStats({
        hoursBack: 24, // used only when no days are chosen
        source: sourceFilter,
        eventType: eventTypeFilter,
        skipCategory: skipCategoryFilter,
        startDate,
        endDate,
        search: searchTerm || undefined,
      }),
    staleTime: 30_000, // backend already caches for 30s — match it on the client
  });

  const {
    data: listResult,
    isFetching: eventsFetching,
    error: eventsError,
    refetch: refetchEvents,
  } = useQuery({
    queryKey: [
      'event-audit',
      statusFilter,
      sourceFilter,
      eventTypeFilter,
      skipCategoryFilter,
      dateRange,
      searchTerm,
      page,
      pageSize,
    ],
    queryFn: () =>
      getEventAudit({
        status: statusFilter,
        source: sourceFilter,
        eventType: eventTypeFilter,
        skipCategory: skipCategoryFilter,
        startDate,
        endDate,
        search: searchTerm || undefined,
        limit: pageSize,
        page,
      }),
    staleTime: 30_000,
    placeholderData: (prev: any) => prev, // keep previous rows visible while fetching new page
  });

  const events = listResult?.events || [];
  const total = listResult?.total || 0;

  const { data: allEventTypes = [] } = useQuery({
    queryKey: ['event-types'],
    queryFn: getEventTypes,
  });

  const { data: selectedEventDetail } = useQuery({
    queryKey: ['event-audit-detail', selectedEventId],
    queryFn: () => getEventAuditById(selectedEventId as string),
    enabled: Boolean(selectedEventId && drawerOpen),
  });

  const drawerEvent = selectedEventDetail || selectedEvent;

  const eventTypeOptions = useMemo(() => {
    const types = Object.keys(stats?.byEventType || {});
    return types.map((type) => ({ value: type, label: type }));
  }, [stats?.byEventType]);

  const handleExportCsv = async () => {
    setExportLoading(true);
    const { onProgress, finish } = createExportProgress(notify.progress, 'Export CSV');
    try {
      await exportEventAuditToCsv(
        {
          status: statusFilter,
          eventType: eventTypeFilter,
          source: sourceFilter,
          skipCategory: skipCategoryFilter,
          search: searchTerm || undefined,
          startDate,
          endDate,
          timeoutMs: 120000,
        },
        { onProgress }
      );
      finish('Export complete');
    } catch (error) {
      finish(error instanceof Error ? error.message : 'Failed to export event audit', true);
    } finally {
      setExportLoading(false);
    }
  };

  const handleTestSubmit = async () => {
    const found = validateTestEvents(testForm);
    setTestErrors(found);
    if (found.orgId || found.orgUnitRid) return;
    setTestLoading(true);
    try {
      const result = await insertTestNotificationQueueEvents(testEventsPayload(testForm));
      notify.success(`Inserted ${result.inserted} test events.`);
      setTestModalOpen(false);
      setTestForm(emptyTestForm());
      refetchEvents();
      refetchStats();
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Failed to insert test events');
    } finally {
      setTestLoading(false);
    }
  };

  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const resetPage = () => setPage(1);
  const dayStatus = (value: string) => (value && !isDay(value) ? { type: 'error' as const, message: 'Use YYYY-MM-DD' } : undefined);
  const filtered = Boolean(statusFilter || sourceFilter || eventTypeFilter || skipCategoryFilter || dateRange || searchTerm);
  const patchTest = (change: Partial<TestEventsForm>) => {
    setTestForm((prev) => ({ ...prev, ...change }));
    setTestErrors({});
  };
  const statusBadgeVariant = (value: string) =>
    value === 'DELIVERED' ? 'success' : value === 'FAILED' || value === 'STUCK' ? 'error' : value === 'SKIPPED' || value === 'DUPLICATE_SKIPPED' ? 'warning' : value === 'PROCESSING' || value === 'RECEIVED' ? 'info' : 'neutral';

  return (
    <PageTemplate
      title="Event audit"
      description="Every event that came in, and what happened to it."
      compact
      actions={
        <Stack direction="horizontal" gap={2} wrap="wrap">
          <Button label="Refresh" variant="secondary" size="sm" isLoading={eventsFetching || statsFetching} onClick={() => { refetchEvents(); refetchStats(); }} />
          <DropdownMenu button={{ label: 'More', size: 'sm', variant: 'secondary' }}>
            <DropdownMenuItem label="Export as CSV" isDisabled={exportLoading} onClick={() => void handleExportCsv()} />
            {mayImport && <DropdownMenuItem label="Import events" description="Adds them to this audit only. Nothing is sent." onClick={() => setImportModalOpen(true)} />}
            {mayInsertTests && <DropdownMenuItem label="Insert test events" description="Real events: they may be sent to integrations" onClick={() => { setTestForm(emptyTestForm(orgId)); setTestErrors({}); setTestModalOpen(true); }} />}
          </DropdownMenu>
        </Stack>
      }
    >
      {!statsError && <div className="event-audit-stats">
        <StatPillRow
          activeFilter={statusFilter}
          onFilterChange={(value) => {
            setStatusFilter(value);
            resetPage();
          }}
          items={[
            { title: 'All', value: stats?.totalReceived, tone: cssVar.text.secondary, filterValue: null, trend: stats?.trend?.map((point) => point.total) },
            { title: 'Delivered', value: stats?.delivered, tone: colors.success[600], filterValue: 'DELIVERED', trend: stats?.trend?.map((point) => point.delivered) },
            { title: 'Skipped', value: stats?.skipped, tone: colors.warning[700], filterValue: 'SKIPPED', trend: stats?.trend?.map((point) => point.skipped) },
            { title: 'Failed', value: stats?.failed, tone: colors.error[600], filterValue: 'FAILED', trend: stats?.trend?.map((point) => point.failed) },
            { title: 'Stuck', value: stats?.stuck, tone: colors.warning[600], filterValue: 'STUCK', trend: stats?.trend?.map((point) => point.stuck) },
          ]}
        />
        <Text type="supporting" color="secondary" display="block">
          {dateRange
            ? `Counts are for ${formatDate(startDate)} to ${formatDate(endDate)}.`
            : 'Counts are for the last 24 hours. The list below shows all dates until you fill in both days.'}
        </Text>
      </div>}

      <Card className="event-audit-filter-panel" padding={3}>
        <Stack direction="horizontal" gap={2} align="end" wrap="wrap">
          <Selector label="Filter by status" isLabelHidden placeholder="Status" hasClear value={statusFilter ?? null} options={statusOptions.map((status) => ({ value: status, label: eventStatusLabel(status) }))} onChange={(value) => { setStatusFilter(value ?? undefined); resetPage(); }} />
          <Selector label="Filter by source" isLabelHidden placeholder="Source" hasClear value={sourceFilter ?? null} options={sourceOptions.map((source) => ({ value: source, label: sourceName(source) }))} onChange={(value) => { setSourceFilter(value ?? undefined); resetPage(); }} />
          <Selector label="Filter by event type" isLabelHidden placeholder="Event type" hasClear value={eventTypeFilter ?? null} options={eventTypeOptions} onChange={(value) => { setEventTypeFilter(value ?? undefined); resetPage(); }} />
          <Selector label="Filter by skip category" isLabelHidden placeholder="Skip reason" hasClear value={skipCategoryFilter ?? null} options={skipCategoryOptions.map((category) => ({ value: category, label: SKIP_REASONS[category] ?? category }))} onChange={(value) => { setSkipCategoryFilter(value ?? undefined); resetPage(); }} />
          <TextInput label="From day" isLabelHidden placeholder="From YYYY-MM-DD" value={fromDay} status={dayStatus(fromDay)} onChange={(value) => { setFromDay(value); resetPage(); }} />
          <TextInput label="To day" isLabelHidden placeholder="To YYYY-MM-DD" value={toDay} status={dayStatus(toDay)} onChange={(value) => { setToDay(value); resetPage(); }} />
          <TextInput label="Search events" isLabelHidden type="search" placeholder="Search events" hasClear value={search} onChange={(value) => { setSearch(value); resetPage(); }} />
        </Stack>
      </Card>

      <Dialog isOpen={testModalOpen} onOpenChange={(open) => { if (!open && !testLoading) setTestModalOpen(false); }} aria-label="Insert live test events" purpose="form" width={620}>
        <Stack gap={3} padding={4}>
          <Text type="large">Insert live test events</Text>
          <Banner status="warning" title={`${AUDIT_TRAIL_WARNING} This is not a preview or sandbox.`} />
          <NumberInput label="Org Unit RID" isRequired min={1} placeholder="e.g., 353" value={testForm.orgUnitRid} status={testErrors.orgUnitRid ? { type: 'error', message: testErrors.orgUnitRid } : undefined} onChange={(value) => patchTest({ orgUnitRid: value })} />
          <NumberInput label="Org ID" isRequired min={1} placeholder="e.g., 353" value={testForm.orgId} status={testErrors.orgId ? { type: 'error', message: testErrors.orgId } : undefined} onChange={(value) => patchTest({ orgId: value })} />
          <TextInput label="Patient Mobile" isOptional placeholder="e.g., 5550100" value={testForm.phone} onChange={(value) => patchTest({ phone: value })} />
          <TextInput label="Patient MRN" isOptional placeholder="e.g., 25-26/ABC/00001" value={testForm.mrn} onChange={(value) => patchTest({ mrn: value })} />
          <TextInput label="Payload DateTime" isOptional placeholder="e.g., 27/01/2026 02:58 PM" value={testForm.datetime} onChange={(value) => patchTest({ datetime: value })} />
          <TextInput label="DB Created At" isOptional placeholder="e.g., 2026-02-05 15:44:02" value={testForm.createdAt} onChange={(value) => patchTest({ createdAt: value })} />
          <NumberInput label="Limit Events" isOptional min={1} placeholder="Insert first N events" value={testForm.limit} onChange={(value) => patchTest({ limit: value })} />
          <Switch label="Randomize date fields" description="Replaces date-like fields in the payloads within a random range." value={testForm.randomizeDates} onChange={(value) => patchTest({ randomizeDates: value })} />
          {testForm.randomizeDates && (
            <Stack direction="horizontal" gap={3}>
              <NumberInput label="Days Back" min={0} placeholder="e.g., 7" value={testForm.randomDaysBack} onChange={(value) => patchTest({ randomDaysBack: value })} />
              <NumberInput label="Days Forward" min={0} placeholder="e.g., 7" value={testForm.randomDaysForward} onChange={(value) => patchTest({ randomDaysForward: value })} />
            </Stack>
          )}
          <MultiSelector label="Event Types" description="Leave empty to insert all event types." placeholder="Select event types to insert" value={testForm.eventTypes} options={allEventTypes.map((type) => ({ label: type, value: type }))} onChange={(value: string[]) => patchTest({ eventTypes: value })} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" isDisabled={testLoading} onClick={() => setTestModalOpen(false)} />
            <Button label={TEST_LABELS.insertLiveTestEvents} variant="primary" isLoading={testLoading} onClick={() => void handleTestSubmit()} />
          </Stack>
        </Stack>
      </Dialog>

      {(eventsError || statsError) && (
        <Banner
          status="error"
          title="Could not load the events"
          description={eventsError instanceof Error ? eventsError.message : statsError instanceof Error ? statsError.message : 'An unexpected error occurred.'}
          endContent={<Button label="Retry" variant="secondary" size="sm" onClick={() => { refetchEvents(); refetchStats(); }} />}
        />
      )}

      <div className="event-audit-table-wrapper">
        <Card className="event-audit-table-panel" padding={3}>
          {eventsFetching && events.length === 0 ? (
            <LoadingState />
          ) : events.length === 0 && !eventsError ? (
            <StatePanel size="compact" glyph="searching" title={filtered ? 'No events match these filters' : 'No events yet'} description={filtered ? 'Change or clear a filter to see more.' : 'Events appear here as they are received.'} />
          ) : (
            <Stack gap={2}>
              <RowTable<EventAuditRecord>
                label="Event audit"
                rows={events}
                rowKey={(record) => record._id || record.eventId || record.id || ''}
                columns={[
                  { key: 'receivedAt', header: 'Received at', width: '8.5rem', render: (r) => <Text>{r.receivedAt ? formatDateTimeWithSeconds(r.receivedAt) : '—'}</Text> },
                  { key: 'eventType', header: 'Event type', width: 'minmax(0, 2fr)', render: (r) => <Text type="code" maxLines={1} hasTruncateTooltip>{r.eventType || '—'}</Text> },
                  { key: 'status', header: 'Status', width: '6.5rem', render: (r) => <StatusBadge label={eventStatusLabel(r.status)} variant={statusBadgeVariant(r.status || '')} size="small" /> },
                  {
                    key: 'source',
                    header: 'Source',
                    width: '6rem',
                    render: (r) => (
                      <Stack gap={0}>
                        <MetaTag variant="neutral">{sourceName(r.source)}</MetaTag>
                        {r.sourceId && <Text type="code" color="secondary" maxLines={1} hasTruncateTooltip>{r.sourceId}</Text>}
                      </Stack>
                    ),
                  },
                  {
                    key: 'delivery',
                    header: 'Delivery',
                    width: 'minmax(0, 1.5fr)',
                    render: (r) => <Text>{deliverySummary(r)}</Text>,
                  },
                  {
                    key: 'reason',
                    header: 'Why not delivered',
                    width: 'minmax(0, 1.5fr)',
                    render: (r) => <Text type="supporting" color="secondary">{skipReasonText(r) ?? '—'}</Text>,
                  },
                  { key: 'eventId', header: 'Event ID', render: (r) => <Text type="code" maxLines={1} hasTruncateTooltip>{r.eventId || '—'}</Text> },
                  {
                    key: 'actions',
                    header: 'Actions',
                    width: '5rem',
                    render: (r) => (
                      <Button
                        label="View"
                        variant="ghost"
                        size="sm"
                        aria-label={`View ${r.eventId}`}
                        onClick={() => {
                          setSelectedEvent(r);
                          setSelectedEventId(r.eventId);
                          setDrawerOpen(true);
                        }}
                      />
                    ),
                  },
                ]}
              />
              <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap" className="list-pager">
                <Text color="secondary">{`Page ${Math.min(page, lastPage)} of ${lastPage} · ${formatNumber(total)} ${total === 1 ? 'event' : 'events'}`}</Text>
                <Stack direction="horizontal" gap={2} align="end">
                  <Selector label="Rows per page" isLabelHidden value={String(pageSize)} hasClear={false} options={PAGE_SIZES.map((size) => ({ value: size, label: `${size} per page` }))} onChange={(value) => { setPageSize(Number(value ?? 20)); resetPage(); }} />
                  <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
                  <Button label="Next" variant="secondary" size="sm" isDisabled={page >= lastPage} onClick={() => setPage(page + 1)} />
                </Stack>
              </Stack>
            </Stack>
          )}
        </Card>
      </div>

      <EventAuditDrawer
        event={drawerEvent}
        open={drawerOpen}
        onClose={() => {
          setDrawerOpen(false);
          setSelectedEventId(null);
          if (searchParams.has('eventId')) {
            const next = new URLSearchParams(searchParams);
            next.delete('eventId');
            setSearchParams(next, { replace: true });
          }
        }}
      />

      <BulkImportModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onSuccess={() => {
          refetchEvents();
          refetchStats();
        }}
      />
    </PageTemplate>
  );
};
