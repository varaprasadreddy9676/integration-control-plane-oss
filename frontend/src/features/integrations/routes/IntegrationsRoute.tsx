import { ACTION_LABELS, DISABLE_WARNING, cancelPreviewLine, capWarning, holdingLabel, keepsLine } from '../utils/holdStatus';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { DropdownMenu, DropdownMenuDivider, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigateWithParams } from '../../../utils/navigation';
import { useAuth } from '../../../app/auth-context';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog';
import { ListActions, SearchInput } from '../../../components/common/ListControls';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { MetaTag } from '../../../components/common/MetaTag';
import { RowTable } from '../../../components/common/RowTable';
import { StatePanel } from '../../../components/common/StatePanel';
import { useNotify } from '../../../hooks/useNotify';
import {
  getIntegrationHealth,
  getIntegrations,
  deleteIntegration,
  testIntegration,
  bulkEnableIntegrations,
  bulkDisableIntegrations,
  bulkDeleteIntegrations,
  disableIntegration,
  enableIntegration,
  holdIntegration,
  sendHeldNow,
  getHeldPreview,
  cancelHeld,
  duplicateIntegration,
  downloadIntegrationExport,
} from '../../../services/api';
import { createExportProgress } from '../../../utils/export-progress';
import { celebrateActivation } from '../../../design-system/delight';
import type { IntegrationConfig } from '../../../mocks/types';
import { IntegrationHealthRow, rowHealth } from './IntegrationHealthRow';

interface IntegrationsRouteProps {
  hideHeader?: boolean;
  isActive?: boolean;
}

const PAGE_SIZES = ['10', '20', '50', '100'];

/** True below 768px. Guarded so it also works where matchMedia is missing. */
function useIsNarrow() {
  const query = '(max-width: 767px)';
  const [narrow, setNarrow] = useState(() => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false));
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const list = window.matchMedia(query);
    const update = () => setNarrow(list.matches);
    update();
    list.addEventListener?.('change', update);
    return () => list.removeEventListener?.('change', update);
  }, []);
  return narrow;
}

interface PendingConfirm {
  title: string;
  description: string;
  actionLabel: string;
  destructive?: boolean;
  run: () => Promise<void>;
}

export const IntegrationsRoute = ({ hideHeader = false, isActive = true }: IntegrationsRouteProps = {}) => {
  const navigate = useNavigateWithParams();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isPortalSession = !!(user as any)?.isPortalSession || user?.role === 'VIEWER';
  const {
    data = [],
    refetch,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['integrations'],
    queryFn: () => getIntegrations(),
    enabled: isActive,
    staleTime: 60_000, // integrations change rarely — don't re-fetch on every mount
  });
  const [eventFilter, setEventFilter] = useState<string | undefined>();
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | undefined>();
  const [scopeFilter, setScopeFilter] = useState<string | undefined>();
  const [providerFilter, setProviderFilter] = useState<string | undefined>();
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [exportLoading, setExportLoading] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const notify = useNotify();
  const isNarrow = useIsNarrow();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Real-time, event-triggered deliveries only. Scheduled/Script Jobs are cron-driven
  // batch work with their own dedicated "Scheduled Jobs" tab on this page — showing them
  // here too duplicates them and renders meaningless Event/Method columns for a job type
  // that has neither.
  const isOutbound = (item: any) => item.direction === 'OUTBOUND';

  const eventOptions = useMemo(() => [...new Set(data.filter(isOutbound).map((item) => item.eventType))], [data]);

  const providerOptions = useMemo(() => {
    const outbound = data.filter(isOutbound);
    return [...new Set(outbound.map((item: any) => item.provider).filter(Boolean))].sort() as string[];
  }, [data]);

  const hasActiveFilters = !!(eventFilter || statusFilter || scopeFilter || providerFilter || searchQuery);
  const outboundData = useMemo(() => data.filter(isOutbound), [data]);

  const resetFilters = () => {
    setEventFilter(undefined);
    setStatusFilter(undefined);
    setScopeFilter(undefined);
    setProviderFilter(undefined);
    setSearchQuery('');
  };

  // Back to the first page whenever a filter changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the filters are the trigger
  useEffect(() => {
    setPage(1);
  }, [eventFilter, statusFilter, scopeFilter, providerFilter, searchQuery, pageSize]);

  // Watchfulness: integrations that are failing, silent or refused by the
  // partner. A count in the header, with the reasons behind it.
  const healthQuery = useQuery({
    queryKey: ['integration-health'],
    queryFn: getIntegrationHealth,
    staleTime: 60_000,
  });
  const healthById = useMemo(
    () => new Map((healthQuery.isSuccess ? healthQuery.data : []).map((row) => [row.integrationId, row])),
    [healthQuery.data, healthQuery.isSuccess]
  );
  const needsAttention = useMemo(() => outboundData.filter((record) => {
    const { tone } = rowHealth(record.isActive, healthById.get(record.id), healthQuery.isSuccess);
    return tone === 'error' || tone === 'warning';
  }), [outboundData, healthById, healthQuery.isSuccess]);

  // Pin positions across background updates, including while a menu is open.
  // Explicit refresh releases the snapshot. Evidence stays live.
  const [positions, setPositions] = useState<Map<string, number>>();
  const ordered = useMemo(() => {
    const problems = new Set(needsAttention.map((record) => record.id));
    const position = (id: string) => positions?.get(id) ?? Number.MAX_SAFE_INTEGER;
    return [...outboundData].sort((a, b) =>
      position(a.id) - position(b.id) ||
      Number(problems.has(b.id)) - Number(problems.has(a.id)) ||
      a.name.localeCompare(b.name)
    );
  }, [outboundData, needsAttention, positions]);

  const filtered = useMemo(() => {
    return ordered.filter((item) => {
      if (eventFilter && item.eventType !== eventFilter) return false;
      if (statusFilter === 'active' && !item.isActive) return false;
      if (statusFilter === 'inactive' && item.isActive) return false;
      if (scopeFilter && item.scope !== scopeFilter) return false;
      if (providerFilter && item.provider !== providerFilter) return false;

      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        const matchesName = item.name.toLowerCase().includes(query);
        const matchesUrl = item.targetUrl?.toLowerCase().includes(query);
        const matchesEventType = item.eventType?.toLowerCase().includes(query);
        const matchesProvider = item.provider?.toLowerCase().includes(query);
        if (!matchesName && !matchesUrl && !matchesEventType && !matchesProvider) return false;
      }

      return true;
    });
  }, [ordered, eventFilter, statusFilter, scopeFilter, providerFilter, searchQuery]);

  const lastPage = Math.max(1, Math.ceil(filtered.length / pageSize));
  const pageRows = useMemo(() => filtered.slice((Math.min(page, lastPage) - 1) * pageSize, Math.min(page, lastPage) * pageSize), [filtered, page, pageSize, lastPage]);
  const selectablePageRows = pageRows.filter((row) => !row.isInherited);
  const allShownSelected = selectablePageRows.length > 0 && selectablePageRows.every((row) => selectedRowKeys.includes(row.id));

  const keepOrder = () => {
    if (!positions && ordered.length) setPositions(new Map(ordered.map((row, index) => [row.id, index])));
  };

  const runConfirmed = async () => {
    if (!confirm) return;
    setConfirmBusy(true);
    try {
      await confirm.run();
    } finally {
      setConfirmBusy(false);
      setConfirm(null);
    }
  };

  const onDelete = (record: IntegrationConfig) => {
    setConfirm({
      title: `Delete ${record.name}?`,
      description: 'This cannot be undone. Downstream systems will stop receiving this event.',
      actionLabel: 'Delete',
      destructive: true,
      run: async () => {
        try {
          await deleteIntegration(record.id);
          notify.success('Integration deleted');
          refetch();
        } catch (error) {
          notify.error(error instanceof Error ? error.message : 'Failed to delete integration');
        }
      },
    });
  };

  const onTest = async (id: string) => {
    notify.info('Sending test event...');
    try {
      await testIntegration(id);
      notify.success('Test event queued');
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Failed to send test event');
    }
  };

  const setIntegrationActive = async (record: IntegrationConfig, checked: boolean) => {
    if (!checked) {
      setConfirm({
        title: `Disable "${record.name}"?`,
        description: `Stops this integration now. ${DISABLE_WARNING}`,
        actionLabel: 'Disable and drop new events',
        destructive: true,
        run: async () => {
          try {
            await disableIntegration(record.id, record.updatedAt);
            notify.success('Integration disabled');
            refetch();
          } catch (error) {
            notify.error(error instanceof Error ? error.message : 'Failed to update integration');
          }
        },
      });
      return;
    }

    try {
      await enableIntegration(record.id, record.updatedAt);
      celebrateActivation();
      notify.success('Integration enabled');
      refetch();
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Failed to update integration');
    }
  };

  const failure = (error: unknown, fallback: string) => notify.error(error instanceof Error ? error.message : fallback);

  const onHold = async (record: IntegrationConfig) => {
    try {
      const result = await holdIntegration(record.id, record.updatedAt);
      notify.success(`${holdingLabel(result.waiting)}. New events are stored, not sent.`);
      refetch();
    } catch (error) {
      failure(error, 'Could not hold new sends');
      refetch();
    }
  };

  const onSendHeld = async (record: IntegrationConfig) => {
    try {
      const preview = await getHeldPreview(record.id);
      setConfirm({
        title: `Send held events for "${record.name}"?`,
        description: `${preview.waiting} held ${preview.waiting === 1 ? 'event' : 'events'} will be sent in the background at 5 a second, oldest first. Then the integration goes back to sending new events normally.`,
        actionLabel: ACTION_LABELS.sendHeld,
        run: async () => {
          try {
            await sendHeldNow(record.id, record.updatedAt);
            notify.success('Sending held events in the background');
            refetch();
          } catch (error) {
            failure(error, 'Could not start sending held events');
            refetch();
          }
        },
      });
    } catch (error) {
      failure(error, 'Could not load the held events');
    }
  };

  const onCancelHeld = async (record: IntegrationConfig) => {
    try {
      const preview = await getHeldPreview(record.id);
      setConfirm({
        title: `Cancel held events for "${record.name}"?`,
        description: [cancelPreviewLine(preview), keepsLine(preview), capWarning(preview)].filter(Boolean).join(' '),
        actionLabel: `Discard ${preview.waiting} held`,
        destructive: true,
        run: async () => {
          try {
            const result = await cancelHeld(record.id, preview.waiting);
            notify.success(`Discarded ${result.cancelled} held events`);
            refetch();
          } catch (error) {
            failure(error, 'Could not cancel the held events');
            refetch();
          }
        },
      });
    } catch (error) {
      failure(error, 'Could not load the held events');
    }
  };

  const onDuplicate = async (record: IntegrationConfig) => {
    try {
      const sameEventTypeIntegrations = data.filter((w) => w.eventType === record.eventType && w.id !== record.id);

      const proceedWithDuplicate = async () => {
        try {
          const newIntegration = await duplicateIntegration(record.id);
          notify.success('Integration duplicated successfully');
          queryClient.invalidateQueries({ queryKey: ['integrations'] });
          navigate(`/integrations/${newIntegration.id}`);
        } catch (error) {
          notify.error('Failed to duplicate integration');
          console.error('Duplicate error:', error);
        }
      };

      if (sameEventTypeIntegrations.length > 0) {
        setConfirm({
          title: 'An integration already uses this event type. Duplicate it anyway?',
          description: `You already have ${sameEventTypeIntegrations.length} integration(s) configured for "${record.eventType}". Are you sure you want to create another one for the same event type?`,
          actionLabel: 'Yes, Duplicate',
          run: proceedWithDuplicate,
        });
      } else {
        await proceedWithDuplicate();
      }
    } catch (error) {
      notify.error('An error occurred while duplicating');
      console.error('Duplicate check error:', error);
    }
  };

  const handleBulkEnable = async () => {
    if (selectedRowKeys.length === 0) {
      notify.warning('Please select integrations to enable');
      return;
    }

    try {
      const result = await bulkEnableIntegrations(selectedRowKeys);
      if (result.updatedCount > 0) celebrateActivation();
      notify.success(result.message || `Enabled ${result.updatedCount} integration(s)`);

      if (result.failedIds && result.failedIds.length > 0) {
        notify.warning(`Failed to enable ${result.failedIds.length} integration(s)`);
      }

      setSelectedRowKeys([]);
      refetch();
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Failed to enable integrations');
    }
  };

  const handleBulkDisable = () => {
    if (selectedRowKeys.length === 0) {
      notify.warning('Please select integrations to disable');
      return;
    }

    setConfirm({
      title: `Disable ${selectedRowKeys.length} integration(s)?`,
      description: 'Selected integrations will stop processing events immediately. This may affect production systems.',
      actionLabel: 'Yes, Disable All',
      destructive: true,
      run: async () => {
        try {
          const result = await bulkDisableIntegrations(selectedRowKeys);
          notify.success(result.message || `Disabled ${result.updatedCount} integration(s)`);

          if (result.failedIds && result.failedIds.length > 0) {
            notify.warning(`Failed to disable ${result.failedIds.length} integration(s)`);
          }

          setSelectedRowKeys([]);
          refetch();
        } catch (error) {
          notify.error(error instanceof Error ? error.message : 'Failed to disable integrations');
        }
      },
    });
  };

  const handleBulkDelete = () => {
    if (selectedRowKeys.length === 0) {
      notify.warning('Please select integrations to delete');
      return;
    }

    setConfirm({
      title: `Delete ${selectedRowKeys.length} integration(s)?`,
      description: 'This action cannot be undone. Downstream systems will stop receiving these events.',
      actionLabel: 'Delete',
      destructive: true,
      run: async () => {
        try {
          const result = await bulkDeleteIntegrations(selectedRowKeys);
          notify.success(result.message || `Deleted ${result.deletedCount} integration(s)`);

          if (result.failedIds && result.failedIds.length > 0) {
            notify.warning(`Failed to delete ${result.failedIds.length} integration(s)`);
          }

          setSelectedRowKeys([]);
          refetch();
        } catch (error) {
          notify.error(error instanceof Error ? error.message : 'Failed to delete integrations');
        }
      },
    });
  };

  const handleExport = async (exportType: 'all' | 'selected' | 'filtered') => {
    if (exportLoading) return;
    try {
      let integrationIds: string[] | undefined;
      let exportCount = 0;

      switch (exportType) {
        case 'all':
          exportCount = data.length;
          break;
        case 'selected':
          if (selectedRowKeys.length === 0) {
            notify.warning('Please select integrations to export');
            return;
          }
          integrationIds = selectedRowKeys.map(String);
          exportCount = integrationIds.length;
          break;
        case 'filtered':
          integrationIds = filtered.map((integration) => integration.id);
          exportCount = integrationIds.length;
          break;
      }

      if (exportCount === 0) {
        notify.warning('No integrations to export');
        return;
      }

      setExportLoading(true);
      const { onProgress, finish } = createExportProgress(notify.progress, 'Export JSON');
      await downloadIntegrationExport({ format: 'json', includeInactive: true, integrationIds }, { onProgress });
      finish(`Exported ${exportCount} integration(s)`);
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Failed to export integrations');
    } finally {
      setExportLoading(false);
    }
  };

  const toggleRow = (id: string, checked: boolean) =>
    setSelectedRowKeys((current) => (checked ? [...new Set([...current, id])] : current.filter((key) => key !== id)));
  const toggleShown = (checked: boolean) =>
    setSelectedRowKeys((current) => {
      const shown = selectablePageRows.map((row) => row.id);
      return checked ? [...new Set([...current, ...shown])] : current.filter((key) => !shown.includes(key));
    });

  const rowActions = (record: IntegrationConfig) => (
    <DropdownMenu button={{ label: 'Actions', 'aria-label': `Open actions for ${record.name}`, size: 'sm', variant: 'ghost' }}>
      {!isPortalSession && <DropdownMenuItem label="Edit" onClick={() => navigate(`/integrations/${record.id}`)} />}
      {!isPortalSession && (
        <DropdownMenuItem
          label={record.isActive ? 'Disable integration' : 'Enable integration'}
          isDisabled={record.isInherited}
          onClick={() => void setIntegrationActive(record, !record.isActive)}
        />
      )}
      {!isPortalSession && <DropdownMenuItem label="Duplicate" isDisabled={record.isInherited} onClick={() => void onDuplicate(record)} />}
      {!isPortalSession && !record.isInherited &&
        (record.holdPaused ? (
          <DropdownMenuItem label={ACTION_LABELS.sendHeld} onClick={() => void onSendHeld(record)} />
        ) : (
          <DropdownMenuItem label={ACTION_LABELS.hold} onClick={() => void onHold(record)} />
        ))}
      {!isPortalSession && !record.isInherited && record.holdPaused && (
        <DropdownMenuItem label={ACTION_LABELS.cancelHeld} variant="destructive" onClick={() => void onCancelHeld(record)} />
      )}
      <DropdownMenuItem label="Send test event" isDisabled={!record.isActive} onClick={() => void onTest(record.id)} />
      {!isPortalSession && <DropdownMenuDivider />}
      {!isPortalSession && <DropdownMenuItem label="Delete" variant="destructive" isDisabled={record.isInherited} onClick={() => onDelete(record)} />}
    </DropdownMenu>
  );

  const filterWidth = isNarrow ? '100%' : undefined;

  return (
    <div>
      {/* Bulk Action Bar */}
      {selectedRowKeys.length > 0 && (
        <div style={{ borderBottom: 'var(--border-subtle)', padding: 'var(--spacing-2) var(--spacing-3)', marginBottom: 'var(--spacing-2)' }}>
          <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap">
            <Text color="accent" weight="semibold">
              {selectedRowKeys.length} selected
            </Text>
            <Stack direction="horizontal" gap={2} wrap="wrap">
              {!isPortalSession && <Button label="Enable" size="sm" variant="secondary" onClick={() => void handleBulkEnable()} />}
              {!isPortalSession && <Button label="Disable" size="sm" variant="secondary" onClick={handleBulkDisable} />}
              <DropdownMenu button={{ label: exportLoading ? 'Exporting…' : 'Export', 'aria-label': 'Export', size: 'sm', variant: 'secondary' }}>
                <DropdownMenuItem label="Export selected" onClick={() => void handleExport('selected')} />
                <DropdownMenuItem label="Export filtered results" onClick={() => void handleExport('filtered')} />
                <DropdownMenuItem label="Export all" onClick={() => void handleExport('all')} />
              </DropdownMenu>
              {!isPortalSession && <Button label="Delete" size="sm" variant="destructive" onClick={handleBulkDelete} />}
            </Stack>
          </Stack>
        </div>
      )}

      {/* Toolbar */}
      <div style={{ padding: 'var(--spacing-2) var(--spacing-3)', borderBottom: 'var(--border-subtle)', marginBottom: 'var(--spacing-2)' }}>
        <Stack direction="horizontal" gap={2} align="end" wrap="wrap">
          {/* Count Tags */}
          <Stack direction="horizontal" gap={2} align="center">
            <MetaTag variant="neutral" size="small">
              {`${outboundData.length} total`}
            </MetaTag>
            <Tooltip content="Rules inherited from a parent org unit, rather than created directly here">
              <span>
                <MetaTag variant="method" size="small">
                  {outboundData.filter((w: any) => w.isInherited).length} inherited
                </MetaTag>
              </span>
            </Tooltip>
            {needsAttention.length > 0 && (
              <Tooltip
                content={needsAttention
                  .slice(0, 4)
                  .map((row) => `${row.name}: ${healthById.get(row.id)?.reason || healthById.get(row.id)?.status}`)
                  .join(' · ')}
              >
                <span>
                  <StatusBadge label={`${needsAttention.length} need attention`} variant="warning" size="small" showIcon={false} />
                </span>
              </Tooltip>
            )}
          </Stack>

          <SearchInput value={searchQuery} onChange={setSearchQuery} isNarrow={isNarrow} label="Search outbound integrations" />

          {/* Filters */}
          <div style={{ width: filterWidth, minWidth: 140 }}>
            <Selector
              label="Filter by event"
              isLabelHidden
              placeholder="Event"
              hasClear
              value={eventFilter ?? null}
              onChange={(value) => setEventFilter(value ?? undefined)}
              options={eventOptions.map((event) => ({ value: event, label: event }))}
            />
          </div>
          <div style={{ width: filterWidth, minWidth: 120 }}>
            <Selector
              label="Filter by status"
              isLabelHidden
              placeholder="Status"
              hasClear
              value={statusFilter ?? null}
              onChange={(value) => setStatusFilter((value ?? undefined) as 'active' | 'inactive' | undefined)}
              options={[
                { value: 'active', label: 'Active' },
                { value: 'inactive', label: 'Inactive' },
              ]}
            />
          </div>
          <div style={{ width: filterWidth, minWidth: 140 }}>
            <Selector
              label="Filter by scope"
              isLabelHidden
              placeholder="Scope"
              hasClear
              value={scopeFilter ?? null}
              onChange={(value) => setScopeFilter(value ?? undefined)}
              options={[
                { value: 'ENTITY_ONLY', label: 'This organization' },
                { value: 'INCLUDE_CHILDREN', label: 'This organization and its branches' },
              ]}
            />
          </div>
          <div style={{ width: filterWidth, minWidth: 140 }}>
            <Selector
              label="Filter by provider"
              isLabelHidden
              placeholder="Provider"
              hasClear
              value={providerFilter ?? null}
              onChange={(value) => setProviderFilter(value ?? undefined)}
              options={providerOptions.map((p) => ({ value: p, label: p }))}
            />
          </div>

          <Text type="supporting" color="secondary">Problems first, then by name</Text>
          <ListActions
            onReset={resetFilters}
            onRefresh={() => {
              setPositions(undefined);
              refetch();
              healthQuery.refetch();
            }}
            refreshLabel="Refresh outbound integrations"
          >
            <Button label="Templates" size="sm" variant="secondary" onClick={() => navigate('/templates')} />
          </ListActions>
        </Stack>
      </div>

      {/* Error state */}
      {error && !isLoading && (
        <div style={{ padding: 'var(--spacing-8) var(--spacing-4)' }}>
          <StatePanel
            glyph="disrupted"
            tone="critical"
            size="compact"
            title="Failed to load integrations"
            description="Check your connection and try again."
            footnote={error instanceof Error ? error.message : 'An unexpected error occurred.'}
            actions={<Button label="Retry" size="sm" variant="secondary" onClick={() => refetch()} />}
          />
        </div>
      )}

      {/* Loading */}
      {isLoading && (
        <div role="status" style={{ padding: 'var(--spacing-4)' }}>
          <Text color="secondary">Loading integrations…</Text>
        </div>
      )}

      {/* Empty states */}
      {!isLoading && !error && outboundData.length === 0 && (
        <StatePanel
          size="regular"
          glyph="searching"
          title="No integrations yet"
          description="Create an integration or start from a template."
          actions={
            !isPortalSession ? (
              <Stack direction="horizontal" gap={2} wrap="wrap">
                <Button label="Create Integration" variant="primary" onClick={() => navigate('/integrations/new')} />
                <Button label="Browse Templates" variant="secondary" onClick={() => navigate('/templates')} />
                <Button label="Start from an Example" variant="secondary" onClick={() => navigate('/examples')} />
              </Stack>
            ) : undefined
          }
        />
      )}

      {!isLoading && outboundData.length > 0 && filtered.length === 0 && hasActiveFilters && (
        <StatePanel
          size="compact"
          glyph="searching"
          title="No matching integrations"
          description="Clear filters to see all rules."
          actions={<Button label="Clear all filters" variant="secondary" onClick={resetFilters} />}
        />
      )}

      {/* List */}
      {!isLoading && filtered.length > 0 && (
        <div onPointerEnter={keepOrder} onPointerDownCapture={keepOrder} onFocusCapture={keepOrder}>
          <Stack gap={2}>
            {selectablePageRows.length > 0 && (
              <div style={{ paddingInline: 'var(--spacing-3)' }}>
                <CheckboxInput label="Select all shown" value={allShownSelected} onChange={toggleShown} />
              </div>
            )}
            <RowTable<IntegrationConfig>
              label="Integrations"
              rows={pageRows}
              rowKey={(record) => record.id}
              columns={[
                {
                  key: 'select',
                  header: '',
                  width: '2.5rem',
                  render: (record) => (
                    <CheckboxInput
                      label={`Select ${record.name}`}
                      isLabelHidden
                      isDisabled={record.isInherited}
                      value={selectedRowKeys.includes(record.id)}
                      onChange={(checked) => toggleRow(record.id, checked)}
                    />
                  ),
                },
                {
                  key: 'integration',
                  header: 'Integration',
                  width: 'minmax(0, 1fr)',
                  render: (record) => (
                    <IntegrationHealthRow
                      record={record}
                      health={healthById.get(record.id)}
                      available={healthQuery.isSuccess}
                      asOf={healthQuery.dataUpdatedAt}
                    />
                  ),
                },
                { key: 'actions', header: '', width: '6.5rem', render: rowActions },
              ]}
            />
            <Stack direction="horizontal" gap={3} align="end" justify="between" wrap="wrap">
              <Text color="secondary">{`Page ${Math.min(page, lastPage)} of ${lastPage} · ${filtered.length} ${filtered.length === 1 ? 'integration' : 'integrations'}`}</Text>
              <Stack direction="horizontal" gap={2} align="end">
                <Selector
                  label="Rows per page"
                  value={String(pageSize)}
                  hasClear={false}
                  options={PAGE_SIZES.map((size) => ({ value: size, label: `${size} per page` }))}
                  onChange={(value) => setPageSize(Number(value ?? 20))}
                />
                <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
                <Button label="Next" variant="secondary" size="sm" isDisabled={page >= lastPage} onClick={() => setPage(page + 1)} />
              </Stack>
            </Stack>
          </Stack>
        </div>
      )}

      <ConfirmDialog
        isOpen={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.title ?? ''}
        description={confirm?.description ?? ''}
        actionLabel={confirm?.actionLabel ?? 'Confirm'}
        destructive={confirm?.destructive}
        isBusy={confirmBusy}
        onConfirm={runConfirmed}
      />
    </div>
  );
};
