import { useState, useEffect } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog } from '@astryxdesign/core/Dialog';
import { DropdownMenu, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';
import { Divider } from '@astryxdesign/core/Divider';
import { Drawer } from '@astryxdesign/core/Drawer';
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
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
import { StatusBadge } from '../../../components/common/StatusBadge';
import { StatePanel } from '../../../components/common/StatePanel';
import { ListActions } from '../../../components/common/ListControls';
import { useIsMobile } from '../../../hooks/use-mobile';
import { useNotify } from '../../../hooks/useNotify';
import { usePermissions } from '../../../hooks/usePermissions';
import { ReplayConfirmModal } from '../../logs/components/ReplayConfirmModal';

interface DLQManagementProps {
  integrationConfigId?: string;
}

/** One label column for both lists in the details drawer, so their values line up. */
const DETAIL_LABELS = { position: 'start', width: 'var(--console-label-min-width)' } as const;
const NARROW_DETAIL_LABELS = { position: 'top' } as const;
const PAGE_SIZES = ['10', '20', '50', '100'];
const ERROR_CATEGORIES = ['TIMEOUT', 'NETWORK', 'SERVER_ERROR', 'RATE_LIMIT', 'CLIENT_ERROR', 'AUTH_ERROR', 'DATA_ERROR', 'VALIDATION_ERROR', 'UNKNOWN'];

/** One sentence on how a dead letter ended up where it is. */
export function resolutionSummary(entry: Pick<DLQEntry, 'status' | 'resolutionMethod'>): string {
  if (entry.status === 'resolved') {
    if (entry.resolutionMethod === 'auto_retry') return 'Succeeded after retry';
    if (entry.resolutionMethod === 'manual_retry') return 'Succeeded after manual retry';
    if (entry.resolutionMethod === 'fixed') return 'Resolved after fix';
    return 'Resolved';
  }
  if (entry.status === 'abandoned') {
    if (entry.resolutionMethod === 'max_retries_exceeded') return 'Abandoned after max retries';
    if (entry.resolutionMethod === 'manual_abandon') return 'Abandoned manually';
    if (entry.resolutionMethod === 'manual_retry_failed') return 'Manual retry failed';
    if (entry.resolutionMethod === 'permanent_failure') return 'Refused by the partner';
    if (entry.resolutionMethod === 'outcome_unknown') return 'Answer lost: check with the partner';
    if (entry.resolutionMethod === 'destination_changed') return 'Destination changed: needs review';
    if (entry.resolutionMethod === 'scheduled_message_changed') return 'Scheduled message changed: needs review';
    if (entry.resolutionMethod === 'non_replayable_payload') return 'Cannot be sent again';
    return 'Abandoned';
  }
  if (entry.status === 'retrying') return 'Retry in progress';
  return 'Pending retry';
}

const isTerminal = (entry: Pick<DLQEntry, 'status'>) => entry.status === 'resolved' || entry.status === 'abandoned';
const statusBadge = (status: string) => <StatusBadge status={status === 'resolved' ? 'SUCCESS' : status.toUpperCase()} size="small" />;
const pretty = (value: string) => value.replace(/_/g, ' ');

type BulkAction = 'abandon' | 'delete' | null;

export const DLQManagement = ({ integrationConfigId }: DLQManagementProps) => {
  const { retryDLQ, deleteDLQ } = usePermissions();
  const notify = useNotify();
  const detailLabels = useIsMobile() ? NARROW_DETAIL_LABELS : DETAIL_LABELS;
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
    status: undefined as 'pending' | 'retrying' | 'resolved' | 'abandoned' | undefined,
    errorCategory: undefined as string | undefined,
    direction: 'OUTBOUND' as 'OUTBOUND' | 'INBOUND' | 'SCHEDULED' | undefined,
    limit: 50,
    offset: 0,
  });

  useEffect(() => {
    setSelectedIds([]);
    void loadData();
  }, [integrationConfigId, filters]);

  const loadData = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [entriesRes, statsRes] = await Promise.all([listDLQEntries({ ...filters, integrationConfigId }), getDLQStats({ integrationConfigId })]);
      setEntries(entriesRes.data);
      setTotal(entriesRes.pagination.total);
      setStats(statsRes);
    } catch (error: any) {
      setLoadError(error?.message || 'The dead letter queue could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  // Every retry asks the server's replay policy first (read only), then sends the choice back.
  const handleRetry = async (dlqId: string, choices: { confirmChangedTarget?: boolean } = {}) => {
    try {
      await retryDLQEntry(dlqId, choices);
      notify.success('Queued to send again');
      void loadData();
    } catch (error: any) {
      notify.error('Failed to retry: ' + error.message);
    }
  };

  const handleAbandon = async (dlqId: string, notes?: string) => {
    try {
      await abandonDLQEntry(dlqId, notes);
      notify.success('Entry abandoned successfully');
      setAbandonNotes('');
      setDetailsDrawerOpen(false);
      void loadData();
    } catch (error: any) {
      notify.error('Failed to abandon: ' + error.message);
    }
  };

  const handleDelete = async (dlqId: string) => {
    try {
      await deleteDLQEntry(dlqId);
      notify.success('Entry deleted successfully');
      void loadData();
    } catch (error: any) {
      notify.error('Failed to delete: ' + error.message);
    }
  };

  const handleBulkRetry = async () => {
    try {
      const result = await bulkRetryDLQ(selectedIds);
      notify.success(`Initiated retry for ${result.success.length} entries`);
      if (result.failed.length > 0) {
        const why = result.failed[0]?.reasons?.[0] || result.failed[0]?.error;
        notify.warning(`${result.failed.length} entries were not retried${why ? `: ${why}` : ''}`);
      }
      setSelectedIds([]);
      void loadData();
    } catch (error: any) {
      notify.error('Bulk retry failed: ' + error.message);
    }
  };

  const runBulk = async () => {
    const action = bulkAction;
    setBulkAction(null);
    try {
      const result = action === 'abandon' ? await bulkAbandonDLQ(selectedIds, abandonNotes) : await bulkDeleteDLQ(selectedIds);
      const verb = action === 'abandon' ? 'Abandoned' : 'Deleted';
      notify.success(`${verb} ${result?.success?.length ?? 0} entries`);
      const failedCount = result?.failed?.length ?? 0;
      if (failedCount > 0) notify.warning(`${failedCount} entries failed to ${action}`);
      setSelectedIds([]);
      setAbandonNotes('');
      void loadData();
    } catch (error: any) {
      notify.error(`Bulk ${action} failed: ` + error.message);
    }
  };

  const viewDetails = async (dlqId: string) => {
    try {
      const entry = await getDLQEntry(dlqId);
      setSelectedEntry(entry);
      setDetailsDrawerOpen(true);
    } catch (error: any) {
      notify.error('Failed to load details: ' + error.message);
    }
  };

  const canAct = retryDLQ() || deleteDLQ();
  const selectable = entries.filter((entry) => !isTerminal(entry) && canAct);
  const allSelected = selectable.length > 0 && selectable.every((entry) => selectedIds.includes(entry.dlqId));
  const toggle = (id: string, checked: boolean) => setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((key) => key !== id)));
  const hasActiveFilters = Boolean(filters.status || filters.errorCategory || filters.direction);
  const clearFilters = () => setFilters({ status: undefined, errorCategory: undefined, direction: undefined, limit: 50, offset: 0 });
  const page = Math.floor(filters.offset / filters.limit) + 1;
  const lastPage = Math.max(1, Math.ceil(total / filters.limit));

  const field = (name: string, value: React.ReactNode) => (
    <MetadataListItem label={name}>{typeof value === 'string' ? <Text>{value}</Text> : value}</MetadataListItem>
  );

  return (
    <div className="dlq-management">
      <ReplayConfirmModal
        open={retryAsk !== null}
        kind="dlq"
        id={retryAsk}
        title="Retry this dead letter?"
        okText="Retry now"
        description="This sends a live request using the current integration configuration."
        onCancel={() => setRetryAsk(null)}
        onConfirm={async ({ confirmChangedTarget }) => {
          const dlqId = retryAsk;
          setRetryAsk(null);
          if (dlqId) await handleRetry(dlqId, { confirmChangedTarget });
        }}
      />
      {stats && (
        <div className="dlq-summary-grid" aria-label="Dead letter queue totals">
          {[
            { label: 'Pending', value: stats.statusBreakdown?.pending || 0, status: 'pending' },
            { label: 'Retrying', value: stats.statusBreakdown?.retrying || 0, status: 'retrying' },
            { label: 'Resolved', value: stats.statusBreakdown?.resolved || 0, status: 'resolved' },
            { label: 'Abandoned', value: stats.statusBreakdown?.abandoned || 0, status: 'abandoned' },
          ].map((item) => (
            <div key={item.status} className="dlq-summary-item">
              <span className="dlq-summary-label">{item.label}</span>
              <strong className="dlq-summary-value">{item.value}</strong>
            </div>
          ))}
        </div>
      )}

      <FilterBar
        rightSlot={
          <>
            {selectedIds.length > 0 && (
              <div className="dlq-bulk-actions" aria-label={`${selectedIds.length} entries selected`}>
                {retryDLQ() && <Button label={`Retry (${selectedIds.length})`} variant="primary" size="sm" onClick={() => void handleBulkRetry()} />}
                {deleteDLQ() && <Button label={`Abandon (${selectedIds.length})`} variant="destructive" size="sm" onClick={() => setBulkAction('abandon')} />}
                {deleteDLQ() && <Button label={`Delete (${selectedIds.length})`} variant="destructive" size="sm" onClick={() => setBulkAction('delete')} />}
              </div>
            )}
            <ListActions onReset={clearFilters} onRefresh={loadData} refreshLabel="Refresh dead letter queue" />
          </>
        }
      >
        <Selector label="Direction" isLabelHidden placeholder="All directions" hasClear value={filters.direction ?? null} onChange={(value) => setFilters({ ...filters, direction: (value ?? undefined) as typeof filters.direction, offset: 0 })} options={[{ value: 'OUTBOUND', label: 'Outbound' }, { value: 'INBOUND', label: 'Inbound' }, { value: 'SCHEDULED', label: 'Scheduled' }]} />
        <Selector label="Status" isLabelHidden placeholder="All statuses" hasClear value={filters.status ?? null} onChange={(value) => setFilters({ ...filters, status: (value ?? undefined) as typeof filters.status, offset: 0 })} options={[{ value: 'pending', label: 'Pending' }, { value: 'retrying', label: 'Retrying' }, { value: 'resolved', label: 'Resolved' }, { value: 'abandoned', label: 'Abandoned' }]} />
        <Selector label="Error category" isLabelHidden placeholder="All error categories" hasClear value={filters.errorCategory ?? null} onChange={(value) => setFilters({ ...filters, errorCategory: value ?? undefined, offset: 0 })} options={ERROR_CATEGORIES.map((value) => ({ value, label: pretty(value) }))} />
      </FilterBar>

      <div className="dlq-table-section">
        <div className="dlq-table-heading">
          <Text weight="semibold">Delivery failures</Text>
          <Text type="supporting" color="secondary">{total.toLocaleString()} {total === 1 ? 'entry' : 'entries'}</Text>
        </div>
        {entries.length === 0 && !loading ? (
          <StatePanel
            glyph="searching"
            size="compact"
            title={loadError ? 'Entries are temporarily unavailable' : hasActiveFilters ? 'No entries match these filters' : 'No failed deliveries'}
            description={loadError ? 'Retry the request to restore the delivery queue.' : hasActiveFilters ? 'Clear one or more filters to see other failures.' : 'New failures will appear here for investigation and recovery.'}
            actions={loadError ? <Button label="Retry" variant="secondary" onClick={() => void loadData()} /> : hasActiveFilters ? <Button label="Clear filters" variant="secondary" onClick={clearFilters} /> : undefined}
          />
        ) : (
          <Stack gap={2}>
            <RowTable<DLQEntry>
              label="Dead letter entries"
              rows={entries}
              rowKey={(entry) => entry.dlqId}
              columns={[
                ...(canAct ? [{ key: 'select', header: 'Select', headerContent: selectable.length > 0 ? <CheckboxInput isLabelHidden label={`Select all ${selectable.length} open entries`} value={allSelected} onChange={(checked) => setSelectedIds(checked ? selectable.map((entry) => entry.dlqId) : [])} /> : undefined, width: '2.5rem', render: (entry: DLQEntry) => <CheckboxInput label={`Select ${entry.dlqId}`} isLabelHidden value={selectedIds.includes(entry.dlqId)} isDisabled={isTerminal(entry)} onChange={(checked) => toggle(entry.dlqId, checked)} /> }] : []),
                { key: 'dlqId', header: 'DLQ ID', render: (entry) => <Text type="code" maxLines={1} hasTruncateTooltip>{entry.dlqId}</Text> },
                { key: 'status', header: 'Status', render: (entry) => statusBadge(entry.status) },
                { key: 'direction', header: 'Direction', render: (entry) => <Text color="secondary">{entry.direction === 'OUTBOUND' ? 'Outbound' : entry.direction === 'INBOUND' ? 'Inbound' : 'Scheduled'}</Text> },
                { key: 'category', header: 'Error category', render: (entry) => <Text type="code">{pretty(entry.error.category)}</Text> },
                { key: 'message', header: 'Error message', width: 'minmax(0, 2fr)', render: (entry) => <Text type="supporting" maxLines={2} hasTruncateTooltip>{entry.error.message}</Text> },
                { key: 'retries', header: 'Retries', render: (entry) => <Text>{`${entry.retryCount} / ${entry.maxRetries}`}</Text> },
                {
                  key: 'next',
                  header: 'Next retry',
                  render: (entry) => {
                    if (entry.status !== 'pending') return <Text>-</Text>;
                    if (entry.permanentFailure) return <Text type="supporting" weight="semibold">{entry.parkedReason ? `Needs a person: ${entry.parkedReason}` : 'Needs a person'}</Text>;
                    return <Text type="supporting" color="secondary">{entry.nextRetryAt ? new Date(entry.nextRetryAt).toLocaleString() : '-'}</Text>;
                  },
                },
                { key: 'failedAt', header: 'Failed at', render: (entry) => <Text>{new Date(entry.failedAt).toLocaleString()}</Text> },
                {
                  key: 'actions',
                  header: 'Actions',
                  width: '14rem',
                  render: (entry) => (
                    <Stack direction="horizontal" gap={1} wrap="wrap" className="dlq-row-actions">
                      <Button label="Details" variant="secondary" size="sm" aria-label={`View details for ${entry.dlqId}`} onClick={() => void viewDetails(entry.dlqId)} />
                      {retryDLQ() && <Button label="Retry" variant="secondary" size="sm" aria-label={`Retry ${entry.dlqId}`} isDisabled={entry.status === 'resolved'} onClick={() => setRetryAsk(entry.dlqId)} />}
                      {deleteDLQ() && (
                        <DropdownMenu button={{ label: 'More', 'aria-label': `More actions for ${entry.dlqId}`, size: 'sm', variant: 'ghost' }}>
                          <DropdownMenuItem label="Abandon" isDisabled={isTerminal(entry)} onClick={() => setAbandonId(entry.dlqId)} />
                          <DropdownMenuItem label="Delete" variant="destructive" onClick={() => setDeleteEntryId(entry.dlqId)} />
                        </DropdownMenu>
                      )}
                    </Stack>
                  ),
                },
              ]}
            />
            <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap" className="list-pager">
              <Text color="secondary">{`Showing ${entries.length} of ${total} entries · page ${page} of ${lastPage}`}</Text>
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
          <Stack gap={4} padding={4}>
            <Text type="large">Dead letter details</Text>
            <MetadataList label={detailLabels}>
              {field('Outcome', <Stack direction="horizontal" gap={2} align="center">{statusBadge(selectedEntry.status)}<Text color="secondary">{resolutionSummary(selectedEntry)}</Text></Stack>)}
              {selectedEntry.resolutionMethod && field('Resolution method', <Text type="code">{pretty(selectedEntry.resolutionMethod)}</Text>)}
              {selectedEntry.resolvedAt && field('Resolved at', new Date(selectedEntry.resolvedAt).toLocaleString())}
              {selectedEntry.resolvedBy && field('Resolved by', selectedEntry.resolvedBy)}
              {selectedEntry.resolutionNotes && field('Resolution notes', selectedEntry.resolutionNotes)}
              {field('DLQ ID', <Text type="code">{selectedEntry.dlqId}</Text>)}
              {field(
                'Trace ID',
                <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
                  <Text type="code">{selectedEntry.traceId}</Text>
                  <Button label="View trace" variant="secondary" size="sm" onClick={() => { setSelectedTraceId(selectedEntry.traceId); setTraceViewerOpen(true); }} />
                </Stack>
              )}
              {field('Direction', selectedEntry.direction)}
              {field('Retry count', `${selectedEntry.retryCount} / ${selectedEntry.maxRetries}`)}
              {field('Retry strategy', selectedEntry.retryStrategy)}
              {selectedEntry.nextRetryAt && field('Next retry at', new Date(selectedEntry.nextRetryAt).toLocaleString())}
              {field('Failed at', new Date(selectedEntry.failedAt).toLocaleString())}
            </MetadataList>

            <Divider />

            <Card padding={3}>
              <Stack gap={2}>
                <Text weight="semibold">Error details</Text>
                <MetadataList label={detailLabels}>
                  {field('Category', <Text type="code">{pretty(selectedEntry.error.category)}</Text>)}
                  {field('Code', <Text type="code">{selectedEntry.error.code}</Text>)}
                  {field('Message', selectedEntry.error.message)}
                  {selectedEntry.error.statusCode && field('HTTP status', <Text type="code">{String(selectedEntry.error.statusCode)}</Text>)}
                </MetadataList>
                {selectedEntry.error.stack && (
                  <Stack gap={1}>
                    <Text type="supporting" color="secondary">Stack trace</Text>
                    <pre className="clamped-code-block" style={{ background: cssVar.table.codeBg, color: cssVar.text.primary, padding: 'var(--spacing-2)', borderRadius: 4, fontSize: 'var(--console-type-caption)', maxHeight: 200, overflow: 'auto' }}>
                      {selectedEntry.error.stack}
                    </pre>
                  </Stack>
                )}
              </Stack>
            </Card>

            <Card padding={3}>
              <Stack gap={2}>
                <Text weight="semibold">Original payload</Text>
                <pre className="clamped-code-block" style={{ background: cssVar.table.codeBg, padding: 'var(--spacing-2)', borderRadius: 4, fontSize: 'var(--console-type-caption)', maxHeight: 400, overflow: 'auto' }}>
                  {JSON.stringify(selectedEntry.payload, null, 2)}
                </pre>
              </Stack>
            </Card>

            {!isTerminal(selectedEntry) && (
              <Stack direction="horizontal" gap={2}>
                <Button label="Retry now" variant="primary" onClick={() => setRetryAsk(selectedEntry.dlqId)} />
                <Button label="Abandon" variant="destructive" onClick={() => setAbandonId(selectedEntry.dlqId)} />
              </Stack>
            )}
          </Stack>
        )}
      </Drawer>

      <ConfirmDialog
        isOpen={abandonId !== null}
        onClose={() => setAbandonId(null)}
        title="Abandon this entry?"
        description="This action cannot be undone."
        actionLabel="Abandon"
        destructive
        onConfirm={async () => {
          const id = abandonId;
          setAbandonId(null);
          if (id) await handleAbandon(id);
        }}
      />

      <ConfirmDialog
        isOpen={deleteEntryId !== null}
        onClose={() => setDeleteEntryId(null)}
        title="Delete this entry?"
        description="This action cannot be undone."
        actionLabel="Delete"
        destructive
        onConfirm={async () => {
          const id = deleteEntryId;
          setDeleteEntryId(null);
          if (id) await handleDelete(id);
        }}
      />

      <ConfirmDialog
        isOpen={bulkAction === 'delete'}
        onClose={() => setBulkAction(null)}
        title="Delete multiple entries"
        description={`Are you sure you want to delete ${selectedIds.length} entries? This action cannot be undone.`}
        actionLabel="Delete"
        destructive
        onConfirm={runBulk}
      />

      <Dialog isOpen={bulkAction === 'abandon'} onOpenChange={(open) => { if (!open) setBulkAction(null); }} aria-label="Abandon multiple entries" purpose="form" width={480}>
        <Stack gap={3} padding={4}>
          <Text type="large">Abandon multiple entries</Text>
          <Text>{`Are you sure you want to abandon ${selectedIds.length} entries? This action cannot be undone.`}</Text>
          <TextArea label="Reason for abandonment" isOptional value={abandonNotes} onChange={setAbandonNotes} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Keep as is" variant="secondary" onClick={() => setBulkAction(null)} />
            <Button label="Abandon" variant="destructive" onClick={() => void runBulk()} />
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
