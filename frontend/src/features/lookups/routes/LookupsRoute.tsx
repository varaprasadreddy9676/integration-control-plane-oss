import { useEffect, useMemo, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog } from '@astryxdesign/core/Dialog';
import { FileInput } from '@astryxdesign/core/FileInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import { buildUrlWithOrgId, useNavigateWithParams } from '../../../utils/navigation';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { MetaTag } from '../../../components/common/MetaTag';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { FilterBar } from '../../../components/common/FilterBar';
import { ListActions, SearchInput } from '../../../components/common/ListControls';
import { StatePanel } from '../../../components/common/StatePanel';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog';
import { LoadingState } from '../../../components/common/ConsoleStates';
import { RowTable } from '../../../components/common/RowTable';
import { useNotify } from '../../../hooks/useNotify';
import {
  getLookups,
  deleteLookup,
  bulkDeleteLookups,
  exportLookups,
  importLookups,
  downloadLookupTemplate,
  getLookupTypes,
  updateLookup,
} from '../../../services/api';
import type { Lookup, LookupImportResult } from '../../../mocks/types';
import { formatDateTime } from '../../../utils/format';
import { createExportProgress } from '../../../utils/export-progress';
import { celebrateActivation } from '../../../design-system/delight';
import { usePermissions } from '../../../hooks/usePermissions';
import { exportDoneMessage } from '../../logs/utils/countUnits';
import { RelativeTime } from '../../../components/common/RelativeTime';

const PAGE_SIZE = 50;
const FIRST_PROBLEMS = 10;

const mappingCount = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'mapping' : 'mappings'}`;

/** The first few rows that were left out, then how many more there are. */
const RowProblems = ({ errors }: { errors: LookupImportResult['errors'] }) => (
  <Stack gap={1}>
    {errors.slice(0, FIRST_PROBLEMS).map((err, idx) => (
      <Text key={idx} type="supporting">
        {err.row !== undefined ? `Row ${err.row}: ` : err.sourceId ? `Source code ${err.sourceId}: ` : ''}{err.error}
      </Text>
    ))}
    {errors.length > FIRST_PROBLEMS && <Text type="supporting" color="secondary">{`...and ${errors.length - FIRST_PROBLEMS} more`}</Text>}
  </Stack>
);

export const LookupsRoute = () => {
  const navigate = useNavigateWithParams();
  const location = useLocation();
  const orgId = Number(new URLSearchParams(location.search).get('orgId') || 0);
  const queryClient = useQueryClient();
  const permissions = usePermissions();
  const readOnly = !permissions.editLookups();
  const mayDelete = permissions.deleteLookups();
  const [typeFilter, setTypeFilter] = useState<string | undefined>();

  const {
    data: lookupsData,
    refetch,
    isLoading,
    isError,
    error,
  } = useQuery({
    // The server sends 1,000 mappings at most. Asking for one type makes it far more likely that all of it fits.
    queryKey: ['lookups', orgId, typeFilter ?? null],
    queryFn: () => getLookups(typeFilter ? { type: typeFilter } : undefined),
    staleTime: 60_000,
  });

  const { data: typesData } = useQuery({
    queryKey: ['lookup-types', orgId],
    queryFn: getLookupTypes,
    staleTime: 5 * 60 * 1000,
  });

  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | undefined>();
  const [hierarchyFilter, setHierarchyFilter] = useState<'parent' | 'entity' | undefined>();
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState<
    | { kind: 'delete'; record: Lookup }
    | { kind: 'toggle'; record: Lookup; checked: boolean; origin?: Element }
    | { kind: 'bulk' }
    | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [importResult, setImportResult] = useState<LookupImportResult | null>(null);
  const [importError, setImportError] = useState<{ message: string; errors: LookupImportResult['errors'] } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importType, setImportType] = useState('');
  const [importFile, setImportFile] = useState<File | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const notify = useNotify();
  const isNarrow = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)').matches === true;

  // Refetch on navigate (sidebar click)
  useEffect(() => {
    refetch();
  }, [location.key]);

  useEffect(() => {
    setSelectedRowKeys([]);
    setPage(1);
  }, [typeFilter, statusFilter, hierarchyFilter, searchQuery]);

  const lookups = lookupsData?.lookups || [];
  const total = Math.max(lookupsData?.total ?? 0, lookups.length);
  const isPartial = total > lookups.length;
  const types = typesData?.types || [];

  const filtered = useMemo(() => {
    return lookups.filter((item) => {
      // Filter by type
      if (typeFilter && item.type !== typeFilter) return false;

      // Filter by status
      if (statusFilter === 'active' && !item.isActive) return false;
      if (statusFilter === 'inactive' && item.isActive) return false;

      // Filter by hierarchy level
      if (hierarchyFilter === 'parent' && item.orgUnitRid != null) return false;
      if (hierarchyFilter === 'entity' && item.orgUnitRid == null) return false;

      // Search across source, target, type
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        const matchesSource = item.source?.id?.toLowerCase().includes(query);
        const matchesTarget = item.target?.id?.toLowerCase().includes(query);
        const matchesType = item.type?.toLowerCase().includes(query);
        const matchesSourceLabel = item.source.label?.toLowerCase().includes(query);
        const matchesTargetLabel = item.target.label?.toLowerCase().includes(query);

        if (!matchesSource && !matchesTarget && !matchesType && !matchesSourceLabel && !matchesTargetLabel)
          return false;
      }

      return true;
    });
  }, [lookups, typeFilter, statusFilter, hierarchyFilter, searchQuery]);

  const runPending = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      if (pending.kind === 'delete') {
        await deleteLookup(pending.record.id);
        notify.success('Mapping deleted');
        queryClient.invalidateQueries({ queryKey: ['lookup-types'] });
      } else if (pending.kind === 'toggle') {
        await updateLookup(pending.record.id, { ...pending.record, isActive: pending.checked });
        if (pending.checked) celebrateActivation(pending.origin);
        notify.success(pending.checked ? 'Mapping activated' : 'Mapping deactivated');
      } else {
        const { deletedCount } = await bulkDeleteLookups(selectedRowKeys);
        const left = selectedRowKeys.length - deletedCount;
        if (left <= 0) notify.success(`${mappingCount(deletedCount)} deleted`);
        else notify.warning(`${mappingCount(deletedCount)} deleted. ${mappingCount(left)} could not be deleted; someone may have removed them already.`);
        setSelectedRowKeys([]);
        queryClient.invalidateQueries({ queryKey: ['lookup-types'] });
      }
      refetch();
    } catch (err) {
      const fallback = pending.kind === 'toggle' ? 'Failed to update mapping' : pending.kind === 'delete' ? 'Failed to delete mapping' : 'Bulk delete failed';
      notify.error(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  // Export
  const handleExport = async () => {
    const { onProgress, finish } = createExportProgress(notify.progress, 'Export XLSX');
    try {
      // The same filters the table above is using, so the file has the rows on the screen.
      const result = await exportLookups(
        {
          type: typeFilter,
          isActive: statusFilter === 'active' ? true : statusFilter === 'inactive' ? false : undefined,
          hierarchy: hierarchyFilter,
          search: searchQuery.trim() || undefined,
        },
        { onProgress }
      );
      finish(exportDoneMessage(result?.written, 'mappings'));
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Export failed';
      finish(errorMessage, true);
    }
  };

  // Import
  const handleImport = async (file: File, type: string) => {
    setIsImporting(true);
    setImportError(null);
    try {
      const result = await importLookups(file, { type });
      setImportOpen(false);
      setImportFile(null);
      setImportResult(result);
      refetch();
      queryClient.invalidateQueries({ queryKey: ['lookup-types'] });
    } catch (error) {
      const details = (error as { details?: { errors?: LookupImportResult['errors']; parseErrors?: LookupImportResult['errors'] } }).details;
      setImportError({
        message: error instanceof Error ? error.message : 'The server did not say why. Try again.',
        errors: details?.parseErrors ?? details?.errors ?? [],
      });
    } finally {
      setIsImporting(false);
    }
  };

  const handleImportClick = () => {
    setImportType(typeFilter || types[0] || '');
    setImportFile(null);
    setImportError(null);
    setImportOpen(true);
  };

  const clearFilters = () => {
    setTypeFilter(undefined);
    setStatusFilter(undefined);
    setHierarchyFilter(undefined);
    setSearchQuery('');
  };

  const hasFilters = typeFilter || statusFilter || hierarchyFilter || searchQuery;
  const activeCount = lookups.filter((item) => item.isActive).length;

  const lastPage = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, lastPage);
  const pageRows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const allShownSelected = pageRows.length > 0 && pageRows.every((row) => selectedRowKeys.includes(row.id));
  const toggleRow = (id: string, checked: boolean) =>
    setSelectedRowKeys((prev) => (checked ? [...prev, id] : prev.filter((key) => key !== id)));

  const codeCell = (code: string | undefined, label: string | undefined) => (
    <div>
      <Text weight="semibold" maxLines={1} hasTruncateTooltip="above">{code || '—'}</Text>
      {label && <Text type="supporting" color="secondary" display="block" maxLines={1} hasTruncateTooltip="above">{label}</Text>}
    </div>
  );

  const columns = [
    ...(mayDelete ? [{
      key: 'select',
      header: 'Select',
      headerContent: (
        <CheckboxInput isLabelHidden
                label={`Select all ${pageRows.length} shown`}
                value={allShownSelected}
                onChange={(checked) => setSelectedRowKeys(checked ? Array.from(new Set([...selectedRowKeys, ...pageRows.map((row) => row.id)])) : selectedRowKeys.filter((key) => !pageRows.some((row) => row.id === key)))}
              />
      ),
      width: '2.5rem',
      render: (row: Lookup) => (
        <CheckboxInput label={`Select mapping ${row.source.id}`} isLabelHidden value={selectedRowKeys.includes(row.id)} onChange={(checked) => toggleRow(row.id, checked)} />
      ),
    }] : []),
    { key: 'type', header: 'Type', render: (row: Lookup) => <MetaTag>{row.type}</MetaTag> },
    { key: 'source', header: 'Source code', render: (row: Lookup) => codeCell(row.source.id, row.source.label) },
    { key: 'target', header: 'Target code', render: (row: Lookup) => codeCell(row.target.id, row.target.label) },
    { key: 'level', header: 'Applies to', width: '6rem', render: (row: Lookup) => <MetaTag>{row.orgUnitRid == null ? 'All units' : 'One unit'}</MetaTag> },
    {
      key: 'status',
      header: 'Status',
      render: (row: Lookup) => (
        <Stack direction="horizontal" gap={2} align="center">
          <StatusBadge status={row.isActive ? 'SUCCESS' : 'SKIPPED'} label={row.isActive ? 'Active' : 'Inactive'} showIcon={false} size="small" />
          <Switch
            label={`${row.isActive ? 'Deactivate' : 'Activate'} mapping ${row.source.id}`}
            isLabelHidden
            value={row.isActive}
            isDisabled={readOnly}
            onChange={(checked) => setPending({ kind: 'toggle', record: row, checked, origin: document.activeElement ?? undefined })}
          />
        </Stack>
      ),
    },
    { key: 'usage', header: 'Usage', width: '5rem', render: (row: Lookup) => <Text>{row.usageCount.toLocaleString()}</Text> },
    {
      key: 'lastUsed',
      header: 'Last used',
      render: (row: Lookup) => (row.lastUsedAt ? <Text><RelativeTime value={row.lastUsedAt} /></Text> : <Text type="supporting" color="secondary">Never</Text>),
    },
    { key: 'created', header: 'Created', render: (row: Lookup) => <Text>{formatDateTime(row.createdAt)}</Text> },
    {
      key: 'actions',
      header: 'Actions',
      width: '10rem',
      render: (row: Lookup) =>
        readOnly ? null : (
          <Stack direction="horizontal" gap={1}>
            <Button label="Edit" variant="secondary" size="sm" aria-label={`Edit mapping ${row.source.id}`} onClick={() => navigate(`/lookups/${row.id}`)} />
            {mayDelete && <Button label="Delete" variant="ghost" size="sm" aria-label={`Delete mapping ${row.source.id}`} onClick={() => setPending({ kind: 'delete', record: row })} />}
          </Stack>
        ),
    },
  ];

  const confirm =
    pending?.kind === 'delete'
      ? { title: 'Delete this mapping?', description: `${pending.record.type}: ${pending.record.source.id} will no longer be changed to ${pending.record.target.id} in messages. This cannot be undone.`, actionLabel: 'Delete', destructive: true }
      : pending?.kind === 'toggle'
        ? { title: pending.checked ? 'Activate this mapping?' : 'Deactivate this mapping?', description: pending.checked ? `${pending.record.type}: ${pending.record.source.id} will be changed to ${pending.record.target.id} in messages from now on.` : `${pending.record.type}: ${pending.record.source.id} will no longer be changed to ${pending.record.target.id} in messages. The mapping is kept and can be activated again.`, actionLabel: pending.checked ? 'Activate' : 'Deactivate', destructive: !pending.checked }
        : pending?.kind === 'bulk'
          ? { title: `Delete ${mappingCount(selectedRowKeys.length)}?`, description: 'These codes will no longer be changed in messages. This cannot be undone.', actionLabel: 'Delete', destructive: true }
          : null;

  return (
    <PageTemplate
      className="lookup-workspace"
      contentClassName="lookup-workspace__content"
      title="Lookup tables"
      description={
        <>
          Manage code mappings between systems. <Link to={buildUrlWithOrgId('/help/lookup-guide')}>View guide</Link>
        </>
      }
      actions={
        <Stack direction="horizontal" gap={2} wrap="wrap">
          {!readOnly && <Button label="Export" variant="secondary" onClick={handleExport} isDisabled={total === 0} />}
          {!readOnly && <Button label="Import" variant="secondary" onClick={handleImportClick} />}
          {!readOnly && <Button label="New mapping" variant="primary" onClick={() => navigate('/lookups/new')} />}
        </Stack>
      }
    >
      <section className="lookup-summary" aria-label="Lookup table summary">
        <div className="lookup-summary-item">
          <span>{typeFilter ? 'Mappings of this type' : 'Total mappings'}</span>
          <strong>{isLoading || isError ? '—' : total.toLocaleString()}</strong>
        </div>
        <div className="lookup-summary-item">
          <span>Showing</span>
          <strong>{isLoading || isError ? '—' : filtered.length.toLocaleString()}</strong>
        </div>
        <div className="lookup-summary-item">
          <span>{isPartial ? `Active in the first ${lookups.length.toLocaleString()}` : 'Active'}</span>
          <strong>{isLoading || isError ? '—' : activeCount.toLocaleString()}</strong>
        </div>
        <div className="lookup-summary-item">
          <span>Mapping types</span>
          <strong>{types.length.toLocaleString()}</strong>
        </div>
      </section>

      <FilterBar rightSlot={<ListActions onReset={clearFilters} onRefresh={() => refetch()} refreshLabel="Refresh lookup tables" />}>
        <SearchInput value={searchQuery} onChange={setSearchQuery} isNarrow={isNarrow} label="Search lookup mappings" placeholder="Search mappings" width={280} />
        <Selector label="Filter by mapping type" isLabelHidden placeholder="All types" hasClear value={typeFilter ?? null} options={types.map((type) => ({ label: type, value: type }))} onChange={(value) => setTypeFilter(value ?? undefined)} />
        <Selector label="Filter by status" isLabelHidden placeholder="Any status" hasClear value={statusFilter ?? null} options={[{ label: 'Active', value: 'active' }, { label: 'Inactive', value: 'inactive' }]} onChange={(value) => setStatusFilter((value as 'active' | 'inactive' | null) ?? undefined)} />
        <Selector label="Filter by who the mapping applies to" isLabelHidden placeholder="All or one unit" hasClear value={hierarchyFilter ?? null} options={[{ label: 'Whole organization', value: 'parent' }, { label: 'One unit', value: 'entity' }]} onChange={(value) => setHierarchyFilter((value as 'parent' | 'entity' | null) ?? undefined)} />
      </FilterBar>

      {isPartial && (
        <Banner
          status="warning"
          title={`First ${lookups.length.toLocaleString()} of ${total.toLocaleString()} mappings`}
          description={`Search and the other filters only look at these ${lookups.length.toLocaleString()}. ${typeFilter ? 'Use Export to get all mappings of this type.' : 'Choose a mapping type to load the mappings of that type, or use Export to get them all.'}`}
        />
      )}

      {hasFilters && !isLoading && !isError && (
        <div className="lookup-filter-status" role="status">
          Showing {filtered.length.toLocaleString()} of {lookups.length.toLocaleString()} mappings
        </div>
      )}

      {selectedRowKeys.length > 0 && (
        <div className="lookup-selection-bar">
          <Text weight="semibold">{selectedRowKeys.length} mappings selected</Text>
          <Stack direction="horizontal" gap={2}>
            <Button label="Delete selected" variant="destructive" onClick={() => setPending({ kind: 'bulk' })} />
            <Button label="Clear selection" variant="ghost" onClick={() => setSelectedRowKeys([])} />
          </Stack>
        </div>
      )}

      <div className="lookup-table-surface">
        {isError ? (
          <StatePanel
            glyph="disrupted"
            tone="critical"
            title="Lookup tables could not be loaded"
            description={error instanceof Error ? error.message : 'The service returned an unexpected error.'}
            actions={<Button label="Try again" variant="secondary" onClick={() => refetch()} />}
          />
        ) : isLoading ? (
          <LoadingState />
        ) : filtered.length === 0 ? (
          !hasFilters ? (
            <StatePanel
              glyph="searching"
              title="No lookup mappings yet"
              description="Create a mapping or import a spreadsheet to get started."
              actions={!readOnly ? <Button label="New mapping" variant="primary" onClick={() => navigate('/lookups/new')} /> : undefined}
            />
          ) : (
            <StatePanel
              glyph="searching"
              title="No mappings match these filters"
              description="Try a different search or clear the active filters."
              actions={<Button label="Clear filters" variant="secondary" onClick={clearFilters} />}
            />
          )
        ) : (
          <Stack gap={2}>
            <RowTable<Lookup> label="Lookup mappings" columns={columns} rows={pageRows} rowKey={(row) => row.id} />
            <Stack direction="horizontal" justify="between" align="center" wrap="wrap" gap={2}>
              <Text type="supporting" color="secondary">
                {(currentPage - 1) * PAGE_SIZE + 1}-{(currentPage - 1) * PAGE_SIZE + pageRows.length} of {filtered.length} mappings
              </Text>
              {lastPage > 1 && (
                <Stack direction="horizontal" gap={2}>
                  <Button label="Previous" variant="secondary" size="sm" isDisabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} />
                  <Button label="Next" variant="secondary" size="sm" isDisabled={currentPage >= lastPage} onClick={() => setPage(currentPage + 1)} />
                </Stack>
              )}
            </Stack>
          </Stack>
        )}
      </div>

      <ConfirmDialog
        isOpen={Boolean(pending)}
        onClose={() => setPending(null)}
        title={confirm?.title ?? ''}
        description={confirm?.description ?? ''}
        actionLabel={confirm?.actionLabel ?? 'Confirm'}
        destructive={confirm?.destructive}
        isBusy={busy}
        onConfirm={runPending}
      />

      <Dialog
        isOpen={importOpen}
        onOpenChange={(open) => {
          if (!open && !isImporting) {
            setImportOpen(false);
            setImportFile(null);
          }
        }}
        aria-label="Import lookup mappings"
        width={560}
      >
        <Stack gap={3} padding={4}>
          <Text type="large">Import lookup mappings</Text>
          <Text type="supporting" color="secondary">
            Choose a mapping type and a CSV or Excel file. A row with a source code that already has a mapping replaces it. The old mapping stays in the list as inactive.
          </Text>
          <TextInput label="Mapping type" isRequired placeholder="Select an existing type or enter a new one" isDisabled={isImporting} value={importType} onChange={setImportType} />
          {types.length > 0 && (
            <Selector label="Existing types" placeholder="Pick an existing type" hasClear isDisabled={isImporting} value={types.includes(importType) ? importType : null} options={types.map((type) => ({ label: type, value: type }))} onChange={(value) => { if (value) setImportType(value); }} />
          )}
          <FileInput label="Mapping file" accept=".xlsx,.xls,.csv" isDisabled={isImporting} value={importFile} onChange={(files) => setImportFile(Array.isArray(files) ? (files[0] ?? null) : files)} description="Accepted formats: .csv, .xls, .xlsx" />
          {importError && (
            <Banner
              status="error"
              title="Nothing was imported"
              description={<Stack gap={2}><Text>{importError.message}</Text><RowProblems errors={importError.errors} /></Stack>}
            />
          )}
          <Stack direction="horizontal" gap={2} justify="end" wrap="wrap">
            <Button label="Download template" variant="secondary" isDisabled={!importType} onClick={() => downloadLookupTemplate(importType)} />
            <Button label="Cancel" variant="secondary" isDisabled={isImporting} onClick={() => setImportOpen(false)} />
            <Button label="Import file" variant="primary" isLoading={isImporting} isDisabled={!importType.trim() || !importFile} onClick={() => importFile && handleImport(importFile, importType.trim())} />
          </Stack>
        </Stack>
      </Dialog>

      <Dialog isOpen={Boolean(importResult)} onOpenChange={(open) => { if (!open) setImportResult(null); }} aria-label="Import result" width={520}>
        <Stack gap={2} padding={4}>
          {importResult && (
            <>
              <Text type="large">
                {importResult.imported + importResult.updated === 0 ? 'Nothing was imported' : importResult.skipped > 0 ? 'Import finished, some rows were left out' : 'Import complete'}
              </Text>
              <Text>Added: {importResult.imported.toLocaleString()}</Text>
              {importResult.updated > 0 && <Text>Replaced: {importResult.updated.toLocaleString()}</Text>}
              {importResult.skipped > 0 && (
                <>
                  <Text weight="semibold">Left out: {importResult.skipped.toLocaleString()}</Text>
                  <RowProblems errors={importResult.errors} />
                </>
              )}
            </>
          )}
          <Stack direction="horizontal" justify="end">
            <Button label="Close" variant="primary" onClick={() => setImportResult(null)} />
          </Stack>
        </Stack>
      </Dialog>
    </PageTemplate>
  );
};
