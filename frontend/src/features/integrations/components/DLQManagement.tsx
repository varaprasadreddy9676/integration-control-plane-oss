import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog } from '@astryxdesign/core/Dialog';
import { DropdownMenu, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import {
  listDLQEntries,
  getDLQEntry,
  getDLQStats,
  retryDLQEntry,
  abandonDLQEntry,
  deleteDLQEntry,
  bulkRetryDLQ,
  bulkAbandonDLQ,
  bulkDeleteDLQ,
  DLQEntry,
} from '../../../services/api';
import { cssVar } from '../../../design-system/utils';
import { TraceViewer } from './TraceViewer';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog';
import { FilterBar } from '../../../components/common/FilterBar';
import { RowTable } from '../../../components/common/RowTable';
import { StatPillRow } from '../../../components/common/StatPillRow';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { StatePanel } from '../../../components/common/StatePanel';
import { ListActions } from '../../../components/common/ListControls';
import { useNotify } from '../../../hooks/useNotify';
import { usePermissions } from '../../../hooks/usePermissions';
import { FEATURES, OPERATIONS } from '../../../utils/permissions';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { formatDateTime, formatNumber } from '../../../utils/format';
import { useObjectLink } from '../../../utils/object-links';
import { ReplayConfirmModal } from '../../logs/components/ReplayConfirmModal';
import { DeadLetterDetails } from './DeadLetterDetails';
import { deadLetterState, problemOf } from './deadLetterState';

interface DLQManagementProps {
  integrationConfigId?: string;
}

type DlqStatus = DLQEntry['status'];

const PAGE_SIZES = ['10', '20', '50', '100'];
const STATUSES: Array<{ value: DlqStatus; label: string; tone: string }> = [
  { value: 'pending', label: 'Waiting', tone: cssVar.legacy.warning[600] },
  { value: 'retrying', label: 'Sending now', tone: cssVar.legacy.info[600] },
  { value: 'resolved', label: 'Resolved', tone: cssVar.legacy.success[600] },
  { value: 'abandoned', label: 'Stopped', tone: cssVar.legacy.error[600] },
];
const REASONS = [
  { value: 'TIMEOUT', label: 'No answer in time' },
  { value: 'NETWORK', label: 'Could not reach the partner' },
  { value: 'SERVER_ERROR', label: "Partner's server error" },
  { value: 'AUTH_ERROR', label: 'Sign-in failed' },
  { value: 'CLIENT_ERROR', label: 'Refused by the partner' },
  { value: 'RATE_LIMIT', label: 'Too many requests' },
  { value: 'CIRCUIT_OPEN', label: 'Paused after failures' },
  { value: 'DATA_ERROR', label: 'Data could not be read' },
  { value: 'VALIDATION_ERROR', label: 'Data did not pass a check' },
  { value: 'UNKNOWN', label: 'Other' },
];

const isTerminal = (entry: Pick<DLQEntry, 'status'>) => entry.status === 'resolved' || entry.status === 'abandoned';
const count = (total: number) => `${formatNumber(total)} ${total === 1 ? 'dead letter' : 'dead letters'}`;
/** Names a row for screen readers without its internal id. */
const rowName = (entry: DLQEntry) => `${entry.integrationName || 'deleted integration'}, ${formatDateTime(entry.failedAt)}`;

type BulkAction = 'retry' | 'abandon' | 'delete' | null;

export const DLQManagement = ({ integrationConfigId }: DLQManagementProps) => {
  const { can, retryDLQ, deleteDLQ } = usePermissions();
  // The server asks for dlq:bulk_retry, which only the roles that may change dead letters hold.
  const mayBulkRetry = can(FEATURES.DLQ, OPERATIONS.WRITE);
  const notify = useNotify();
  const navigate = useNavigate();
  const objectLink = useObjectLink();
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [entries, setEntries] = useState<DLQEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<any>(null);
  const [selectedEntry, setSelectedEntry] = useState<DLQEntry | null>(null);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [traceViewerOpen, setTraceViewerOpen] = useState(false);
  const [detailsDrawerOpen, setDetailsDrawerOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [abandonNotes, setAbandonNotes] = useState('');
  const [bulkAction, setBulkAction] = useState<BulkAction>(null);
  const [abandonId, setAbandonId] = useState<string | null>(null);
  const [deleteEntryId, setDeleteEntryId] = useState<string | null>(null);
  const [retryAsk, setRetryAsk] = useState<string | null>(null);

  const [filters, setFilters] = useState({
    status: undefined as DlqStatus | undefined,
    errorCategory: undefined as string | undefined,
    direction: undefined as 'OUTBOUND' | 'INBOUND' | 'SCHEDULED' | undefined,
    limit: 50,
    offset: 0,
  });

  useEffect(() => {
    setSelectedIds([]);
    void loadData();
  }, [integrationConfigId, filters]);

  // The same direction and reason as the list, so each count is what its filter shows.
  const loadStats = () => getDLQStats({ integrationConfigId, direction: filters.direction, errorCategory: filters.errorCategory });

  const loadData = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [entriesRes, statsRes] = await Promise.all([listDLQEntries({ ...filters, integrationConfigId }), loadStats()]);
      setEntries(entriesRes.data);
      setTotal(entriesRes.pagination.total);
      setStats(statsRes);
    } catch (error: any) {
      setLoadError(error?.message || 'The dead letters could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  /** Show the retried rows as queued at once; a status filter would otherwise make them vanish. */
  const markQueued = async (dlqIds: string[]) => {
    const now = new Date().toISOString();
    const queued = (entry: DLQEntry): DLQEntry => ({
      ...entry, status: 'pending', nextRetryAt: now, manualRetryRequestedAt: now, resolvedAt: null, resolvedBy: null, resolutionMethod: null, resolutionNotes: null,
    });
    setEntries((rows) => rows.map((entry) => (dlqIds.includes(entry.dlqId) ? queued(entry) : entry)));
    setSelectedEntry((entry) => (entry && dlqIds.includes(entry.dlqId) ? queued(entry) : entry));
    setStats(await loadStats().catch(() => stats));
  };

  // Every retry asks the server's replay policy first (read only), then sends the choice back.
  const handleRetry = async (dlqId: string, choices: { confirmChangedTarget?: boolean } = {}) => {
    try {
      await retryDLQEntry(dlqId, choices);
      notify.success('Queued: it is sent next');
      await markQueued([dlqId]);
    } catch (error: any) {
      notify.error('Could not retry: ' + error.message);
    }
  };

  const handleAbandon = async (dlqId: string, notes?: string) => {
    try {
      await abandonDLQEntry(dlqId, notes);
      notify.success('Stopped. It is not tried again by itself');
      setAbandonNotes('');
      setDetailsDrawerOpen(false);
      void loadData();
    } catch (error: any) {
      notify.error('Could not stop it: ' + error.message);
    }
  };

  const handleDelete = async (dlqId: string) => {
    try {
      await deleteDLQEntry(dlqId);
      notify.success('Dead letter deleted');
      void loadData();
    } catch (error: any) {
      notify.error('Could not delete it: ' + error.message);
    }
  };

  const handleBulkRetry = async () => {
    setBulkAction(null);
    try {
      const result = await bulkRetryDLQ(selectedIds);
      if (result.success.length > 0) notify.success(`Queued ${count(result.success.length)}: sent next`);
      if (result.failed.length > 0) {
        const why = result.failed[0]?.reasons?.[0] || result.failed[0]?.error;
        notify.warning(`${count(result.failed.length)} not retried${why ? `: ${why}` : ''}`);
      }
      setSelectedIds([]);
      await markQueued(result.success);
    } catch (error: any) {
      notify.error('Could not retry: ' + error.message);
    }
  };

  const runBulk = async () => {
    const action = bulkAction;
    setBulkAction(null);
    try {
      const result = action === 'abandon' ? await bulkAbandonDLQ(selectedIds, abandonNotes) : await bulkDeleteDLQ(selectedIds);
      const verb = action === 'abandon' ? 'Stopped' : 'Deleted';
      notify.success(`${verb} ${count(result?.success?.length ?? 0)}`);
      const failedCount = result?.failed?.length ?? 0;
      if (failedCount > 0) notify.warning(`${count(failedCount)} could not be ${verb.toLowerCase()}`);
      setSelectedIds([]);
      setAbandonNotes('');
      void loadData();
    } catch (error: any) {
      notify.error(`Could not ${action === 'abandon' ? 'stop' : 'delete'} them: ` + error.message);
    }
  };

  const copy = async (value: string, what: string) => {
    if (await copyTextToClipboard(value)) notify.success(`${what} copied`);
    else notify.error('Could not copy');
  };

  const viewDetails = async (row: DLQEntry) => {
    try {
      const entry = await getDLQEntry(row.dlqId);
      // Only the list names the integration.
      setSelectedEntry({ ...entry, integrationName: row.integrationName });
      setDetailsDrawerOpen(true);
    } catch (error: any) {
      notify.error('Could not load the details: ' + error.message);
    }
  };

  const canAct = mayBulkRetry || deleteDLQ();
  const selectable = entries.filter((entry) => !isTerminal(entry) && canAct);
  const allSelected = selectable.length > 0 && selectable.every((entry) => selectedIds.includes(entry.dlqId));
  const toggle = (id: string, checked: boolean) => setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((key) => key !== id)));
  const hasActiveFilters = Boolean(filters.status || filters.errorCategory || filters.direction);
  const clearFilters = () => setFilters({ status: undefined, errorCategory: undefined, direction: undefined, limit: 50, offset: 0 });
  const setFilter = (change: Partial<typeof filters>) => setFilters({ ...filters, ...change, offset: 0 });
  const statusCounts: Record<string, number> = stats?.statusBreakdown ?? {};
  const page = Math.floor(filters.offset / filters.limit) + 1;
  const lastPage = Math.max(1, Math.ceil(total / filters.limit));

  return (
    <div className="dlq-management">
      <ReplayConfirmModal
        open={retryAsk !== null}
        kind="dlq"
        id={retryAsk}
        title="Retry this dead letter?"
        okText="Retry"
        description="This sends it for real, with the integration as it is set up now."
        onCancel={() => setRetryAsk(null)}
        onConfirm={async ({ confirmChangedTarget }) => {
          const dlqId = retryAsk;
          setRetryAsk(null);
          if (dlqId) await handleRetry(dlqId, { confirmChangedTarget });
        }}
      />
      {stats && (
        <StatPillRow
          activeFilter={filters.status}
          onFilterChange={(value) => setFilter({ status: value as DlqStatus | undefined })}
          items={[
            { title: 'All', value: Object.values(statusCounts).reduce((sum, value) => sum + value, 0), tone: cssVar.text.secondary, filterValue: null },
            ...STATUSES.map(({ value, label, tone }) => ({ title: label, value: statusCounts[value] ?? 0, tone, filterValue: value })),
          ]}
        />
      )}

      <FilterBar
        rightSlot={
          <>
            {selectedIds.length > 0 && (
              <div className="dlq-bulk-actions" role="group" aria-label={`${count(selectedIds.length)} selected`}>
                {mayBulkRetry && <Button label={`Retry (${selectedIds.length})`} variant="primary" size="sm" onClick={() => setBulkAction('retry')} />}
                {deleteDLQ() && <Button label={`Stop trying (${selectedIds.length})`} variant="secondary" size="sm" onClick={() => setBulkAction('abandon')} />}
                {deleteDLQ() && <Button label={`Delete (${selectedIds.length})`} variant="destructive" size="sm" onClick={() => setBulkAction('delete')} />}
              </div>
            )}
            <ListActions onReset={clearFilters} onRefresh={loadData} refreshLabel="Refresh dead letters" />
          </>
        }
      >
        <Selector label="Direction" isLabelHidden placeholder="All directions" hasClear value={filters.direction ?? null} onChange={(value) => setFilter({ direction: (value ?? undefined) as typeof filters.direction })} options={[{ value: 'OUTBOUND', label: 'Outbound' }, { value: 'INBOUND', label: 'Inbound' }, { value: 'SCHEDULED', label: 'Scheduled' }]} />
        <Selector label="Status" isLabelHidden placeholder="All statuses" hasClear value={filters.status ?? null} onChange={(value) => setFilter({ status: (value ?? undefined) as DlqStatus | undefined })} options={STATUSES.map(({ value, label }) => ({ value, label }))} />
        <Selector label="Reason" isLabelHidden placeholder="All reasons" hasClear value={filters.errorCategory ?? null} onChange={(value) => setFilter({ errorCategory: value ?? undefined })} options={REASONS} />
      </FilterBar>

      <div className="dlq-table-section">
        <div className="dlq-table-heading">
          <Text weight="semibold">Failed deliveries</Text>
          <Text type="supporting" color="secondary">{count(total)}</Text>
        </div>
        {entries.length === 0 && !loading ? (
          <StatePanel
            glyph="searching"
            size="compact"
            title={loadError ? 'The dead letters could not be loaded' : hasActiveFilters ? 'No dead letters match these filters' : 'No dead letters'}
            description={loadError ? 'Nothing was changed. Load the list again.' : hasActiveFilters ? 'Clear a filter to see more.' : 'Deliveries that fail appear here, with the reason and what you can do.'}
            actions={loadError ? <Button label="Try again" variant="secondary" onClick={() => void loadData()} /> : hasActiveFilters ? <Button label="Clear filters" variant="secondary" onClick={clearFilters} /> : undefined}
          />
        ) : (
          <Stack gap={2}>
            <RowTable<DLQEntry>
              label="Dead letters"
              rows={entries}
              rowKey={(entry) => entry.dlqId}
              columns={[
                ...(canAct ? [{ key: 'select', header: 'Select', headerContent: selectable.length > 0 ? <CheckboxInput isLabelHidden label={`Select all ${selectable.length} that are not finished`} value={allSelected} onChange={(checked) => setSelectedIds(checked ? selectable.map((entry) => entry.dlqId) : [])} /> : undefined, width: '2.5rem', render: (entry: DLQEntry) => isTerminal(entry) ? null : <CheckboxInput label={`Select ${rowName(entry)}`} isLabelHidden value={selectedIds.includes(entry.dlqId)} onChange={(checked) => toggle(entry.dlqId, checked)} /> }] : []),
                {
                  key: 'integration',
                  header: 'Integration',
                  width: 'minmax(0, 1.3fr)',
                  render: (entry) => entry.integrationName
                    ? <Link to={objectLink({ type: 'integration', id: String(entry.integrationConfigId), direction: entry.direction })}>{entry.integrationName}</Link>
                    : <Text color="secondary">Deleted integration</Text>,
                },
                { key: 'problem', header: 'What happened', width: 'minmax(0, 1.4fr)', render: (entry) => <Text>{problemOf(entry).text}</Text> },
                { key: 'failedAt', header: 'Failed at', width: '9.5rem', render: (entry) => <Text>{formatDateTime(entry.failedAt)}</Text> },
                {
                  key: 'next',
                  header: 'What next',
                  width: 'minmax(0, 2fr)',
                  render: (entry) => {
                    const state = deadLetterState(entry);
                    return (
                      <Stack gap={1}>
                        <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
                          <StatusBadge label={state.label} variant={state.variant} size="small" />
                          <Text>{state.next}</Text>
                        </Stack>
                        {state.advice && <Text type="supporting" color="secondary">{state.advice}</Text>}
                      </Stack>
                    );
                  },
                },
                {
                  key: 'actions',
                  header: 'Actions',
                  width: '14.5rem',
                  render: (entry) => (
                    <Stack direction="horizontal" gap={1} wrap="wrap" className="dlq-row-actions">
                      <Button label="Details" variant="secondary" size="sm" aria-label={`Details of ${rowName(entry)}`} onClick={() => void viewDetails(entry)} />
                      {retryDLQ() && <Button label="Retry" variant="secondary" size="sm" aria-label={`Retry ${rowName(entry)}`} isDisabled={!deadLetterState(entry).canRetry} onClick={() => setRetryAsk(entry.dlqId)} />}
                      {(deleteDLQ() || entry.executionLogId) && (
                        <DropdownMenu button={{ label: 'More', 'aria-label': `More actions for ${rowName(entry)}`, size: 'sm', variant: 'ghost' }}>
                          {entry.executionLogId && <DropdownMenuItem label="Open the delivery" onClick={() => navigate(objectLink({ type: 'delivery', id: String(entry.executionLogId), mode: 'full' }))} />}
                          {deleteDLQ() && <DropdownMenuItem label="Stop trying" isDisabled={isTerminal(entry)} onClick={() => setAbandonId(entry.dlqId)} />}
                          {deleteDLQ() && <DropdownMenuItem label="Delete" variant="destructive" onClick={() => setDeleteEntryId(entry.dlqId)} />}
                        </DropdownMenu>
                      )}
                    </Stack>
                  ),
                },
              ]}
            />
            <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap" className="list-pager">
              <Text color="secondary">{`Page ${page} of ${lastPage} · ${count(total)}`}</Text>
              <Stack direction="horizontal" gap={2} align="end">
                <Selector label="Rows per page" isLabelHidden value={String(filters.limit)} hasClear={false} options={PAGE_SIZES.map((size) => ({ value: size, label: `${size} per page` }))} onChange={(value) => setFilters({ ...filters, limit: Number(value ?? 50), offset: 0 })} />
                <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => setFilters({ ...filters, offset: (page - 2) * filters.limit })} />
                <Button label="Next" variant="secondary" size="sm" isDisabled={page >= lastPage} onClick={() => setFilters({ ...filters, offset: page * filters.limit })} />
              </Stack>
            </Stack>
          </Stack>
        )}
      </div>

      <Drawer label="Dead letter details" isOpen={detailsDrawerOpen} onOpenChange={setDetailsDrawerOpen} width={700}>
        {selectedEntry && (
          <DeadLetterDetails
            entry={selectedEntry}
            mayRetry={retryDLQ()}
            mayStop={deleteDLQ()}
            onRetry={() => setRetryAsk(selectedEntry.dlqId)}
            onStop={() => setAbandonId(selectedEntry.dlqId)}
            onCopy={(value, what) => void copy(value, what)}
            onViewTrace={() => { setSelectedTraceId(selectedEntry.traceId); setTraceViewerOpen(true); }}
          />
        )}
      </Drawer>

      <ConfirmDialog
        isOpen={abandonId !== null}
        onClose={() => setAbandonId(null)}
        title="Stop trying to send this?"
        description="The gateway will not try it again by itself. It stays in this list as stopped, and you can still retry it later."
        actionLabel="Stop trying"
        onConfirm={async () => {
          const id = abandonId;
          setAbandonId(null);
          if (id) await handleAbandon(id);
        }}
      />

      <ConfirmDialog
        isOpen={deleteEntryId !== null}
        onClose={() => setDeleteEntryId(null)}
        title="Delete this dead letter?"
        description="It is removed for good and can no longer be sent again from here."
        actionLabel="Delete"
        destructive
        onConfirm={async () => {
          const id = deleteEntryId;
          setDeleteEntryId(null);
          if (id) await handleDelete(id);
        }}
      />

      <ConfirmDialog
        isOpen={bulkAction === 'retry'}
        onClose={() => setBulkAction(null)}
        title={`Retry ${count(selectedIds.length)}?`}
        description={`${selectedIds.length === 1 ? 'This sends a real message to the partner' : `This sends up to ${formatNumber(selectedIds.length)} real messages to partners`}, with each integration as it is set up now. The gateway checks each one first and leaves out any that may already have arrived.`}
        actionLabel={`Send ${count(selectedIds.length)}`}
        onConfirm={handleBulkRetry}
      />

      <ConfirmDialog
        isOpen={bulkAction === 'delete'}
        onClose={() => setBulkAction(null)}
        title={`Delete ${count(selectedIds.length)}?`}
        description="They are removed for good and can no longer be sent again from here."
        actionLabel="Delete"
        destructive
        onConfirm={runBulk}
      />

      <Dialog isOpen={bulkAction === 'abandon'} onOpenChange={(open) => { if (!open) setBulkAction(null); }} aria-label="Stop trying to send these" purpose="form" width={480}>
        <Stack gap={3} padding={4}>
          <Text type="large">{`Stop trying to send ${count(selectedIds.length)}?`}</Text>
          <Text>The gateway will not try them again by itself. They stay in this list as stopped, and you can still retry them later.</Text>
          <TextArea label="Why are you stopping?" isOptional value={abandonNotes} onChange={setAbandonNotes} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Keep as is" variant="secondary" onClick={() => setBulkAction(null)} />
            <Button label="Stop trying" variant="primary" onClick={() => void runBulk()} />
          </Stack>
        </Stack>
      </Dialog>

      {selectedTraceId && (
        <TraceViewer
          traceId={selectedTraceId}
          open={traceViewerOpen}
          onClose={() => {
            setTraceViewerOpen(false);
            setSelectedTraceId(null);
          }}
        />
      )}
    </div>
  );
};
