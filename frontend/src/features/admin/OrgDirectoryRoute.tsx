import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Grid } from '@astryxdesign/core/Grid';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../app/auth-context';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { LoadingState } from '../../components/common/ConsoleStates';
import { FilterBar } from '../../components/common/FilterBar';
import { MetaTag } from '../../components/common/MetaTag';
import { PageTemplate } from '../../components/common/PageTemplate';
import { RowTable } from '../../components/common/RowTable';
import { StatePanel } from '../../components/common/StatePanel';
import { useNotify } from '../../hooks/useNotify';
import {
  type AdminOrgSummary,
  type AdminOrgUnit,
  createAdminOrg,
  createAdminOrgUnit,
  deleteAdminOrg,
  deleteAdminOrgUnit,
  listAdminOrgSummaries,
  listAdminOrgUnits,
  updateAdminOrg,
  updateAdminOrgUnit,
} from '../../services/api';
import { EntityDialog } from './org-directory/EntityDialog';
import { EMPTY_ENTITY, type EntityValues, entityFrom, entityPayload, filterOrgs, parseTags } from './org-directory/model';
import { PortalProfilesDrawer } from './org-directory/PortalProfilesDrawer';

const PAGE = 12;

const Tags = ({ tags }: { tags?: string[] | null }) =>
  (tags || []).length === 0 ? (
    <Text>—</Text>
  ) : (
    <Stack direction="horizontal" gap={1} wrap="wrap">
      {(tags || []).map((tag) => (
        <MetaTag key={tag}>{tag}</MetaTag>
      ))}
    </Stack>
  );

const Location = ({ region, timezone }: { region?: string | null; timezone?: string | null }) =>
  !region && !timezone ? (
    <Text>—</Text>
  ) : (
    <Stack gap={0}>
      <Text>{region || '—'}</Text>
      <Text type="supporting" color="secondary" className="console-type-caption">{timezone || '—'}</Text>
    </Stack>
  );

/** The units of one organization, with edit, delete and create. */
function UnitsPanel({
  orgId,
  tagFilter,
  onEdit,
  onCreate,
  onDelete,
  version,
}: {
  orgId: number;
  tagFilter?: string;
  onEdit: (unit: AdminOrgUnit) => void;
  onCreate: () => void;
  onDelete: (unit: AdminOrgUnit) => void;
  version: number;
}) {
  const { data: units = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['adminOrgUnits', orgId],
    queryFn: () => listAdminOrgUnits(orgId),
    staleTime: 10 * 1000,
  });
  // A change made elsewhere on the screen (create, edit, delete) bumps `version`.
  useEffect(() => {
    if (version > 0) void refetch();
  }, [version, refetch]);

  const wanted = parseTags(tagFilter ?? '').map((t) => t.toLowerCase());
  const shown = wanted.length ? units.filter((unit) => wanted.every((tag) => (unit.tags || []).map((t) => String(t).toLowerCase()).includes(tag))) : units;
  const [limit, setLimit] = useState(8);

  return (
    <Stack gap={3}>
      <Stack direction="horizontal" justify="between" align="center">
        <Text type="supporting" color="secondary">Units ({shown.length})</Text>
        <Button label="Create unit" variant="primary" size="sm" onClick={onCreate} />
      </Stack>
      {isLoading ? (
        <LoadingState />
      ) : isError ? (
        <Banner status="error" title="Could not load units" endContent={<Button label="Retry" variant="secondary" size="sm" onClick={() => void refetch()} />} />
      ) : (
        <>
          <RowTable<AdminOrgUnit>
            label={`Units of org ${orgId}`}
            rows={shown.slice(0, limit)}
            rowKey={(row) => `${row.orgId}-${row.rid}`}
            emptyText="No units yet"
            columns={[
              { key: 'rid', header: 'RID', width: '5rem', render: (row) => <Text className="console-font-mono">{row.rid}</Text> },
              { key: 'name', header: 'Name', render: (row) => <Text>{row.name || '—'}</Text> },
              { key: 'code', header: 'Code', render: (row) => <Text>{row.code || '—'}</Text> },
              { key: 'email', header: 'Email', render: (row) => <Text>{row.email || '—'}</Text> },
              { key: 'phone', header: 'Phone', render: (row) => <Text>{row.phone || '—'}</Text> },
              { key: 'tags', header: 'Tags', render: (row) => <Tags tags={row.tags} /> },
              { key: 'location', header: 'Location', render: (row) => <Location region={row.region} timezone={row.timezone} /> },
              {
                key: 'actions',
                header: 'Actions',
                width: '9rem',
                render: (row) => (
                  <Stack direction="horizontal" gap={1}>
                    <Button label="Edit" variant="secondary" size="sm" aria-label={`Edit unit ${row.rid}`} onClick={() => onEdit(row)} />
                    <Button label="Delete" variant="destructive" size="sm" aria-label={`Delete unit ${row.rid}`} onClick={() => onDelete(row)} />
                  </Stack>
                ),
              },
            ]}
          />
          {shown.length > limit && <Button label={`Show more (${shown.length - limit} left)`} variant="ghost" size="sm" onClick={() => setLimit(limit + 8)} />}
        </>
      )}
    </Stack>
  );
}

type OrgDelete = { org: AdminOrgSummary; stage: 'confirm' | 'inUse'; message?: string } | null;

export const OrgDirectoryRoute = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';
  const notify = useNotify();

  const [orgSearch, setOrgSearch] = useState('');
  const [orgTagFilter, setOrgTagFilter] = useState('');
  const [unitTagFilter, setUnitTagFilter] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [unitsVersion, setUnitsVersion] = useState(0);

  const [createOrgOpen, setCreateOrgOpen] = useState(false);
  const [editingOrg, setEditingOrg] = useState<AdminOrgSummary | null>(null);
  const [unitsOrg, setUnitsOrg] = useState<AdminOrgSummary | null>(null);
  const [unitsDialogOpen, setUnitsDialogOpen] = useState(false);
  const [createUnitFor, setCreateUnitFor] = useState<AdminOrgSummary | null>(null);
  const [editingUnit, setEditingUnit] = useState<AdminOrgUnit | null>(null);
  const [deletingUnit, setDeletingUnit] = useState<AdminOrgUnit | null>(null);
  const [orgDelete, setOrgDelete] = useState<OrgDelete>(null);
  const [profilesOrg, setProfilesOrg] = useState<AdminOrgSummary | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);

  // The last tag filters are remembered between visits.
  useEffect(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('orgDirectory.filters') || '{}');
      if (typeof parsed.orgTags === 'string') setOrgTagFilter(parsed.orgTags);
      if (typeof parsed.unitTags === 'string') setUnitTagFilter(parsed.unitTags);
    } catch {
      // Ignore malformed storage
    }
  }, []);
  useEffect(() => {
    localStorage.setItem('orgDirectory.filters', JSON.stringify({ orgTags: orgTagFilter, unitTags: unitTagFilter }));
  }, [orgTagFilter, unitTagFilter]);

  const { data: adminOrgs = [], refetch, isLoading, error } = useQuery({
    queryKey: ['adminOrgsSummary'],
    queryFn: listAdminOrgSummaries,
    enabled: isAdmin,
    staleTime: 30 * 1000,
  });

  const filteredOrgs = useMemo(() => filterOrgs(adminOrgs, orgSearch, orgTagFilter), [adminOrgs, orgSearch, orgTagFilter]);
  const lastPage = Math.max(1, Math.ceil(filteredOrgs.length / PAGE));
  const pageRows = filteredOrgs.slice((Math.min(page, lastPage) - 1) * PAGE, Math.min(page, lastPage) * PAGE);
  const unitTagTokens = parseTags(unitTagFilter);

  const guarded = async (work: () => Promise<void>, failed: string) => {
    try {
      await work();
    } catch (err: any) {
      notify.error(err?.message || failed);
    }
  };

  const toggle = (orgId: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(orgId)) next.delete(orgId);
      else next.add(orgId);
      return next;
    });

  const saveOrg = async (values: EntityValues) => {
    setSaving(true);
    await guarded(async () => {
      if (editingOrg) {
        await updateAdminOrg(editingOrg.orgId, entityPayload(values));
        notify.success(`Updated org ${editingOrg.orgId}`);
        setEditingOrg(null);
      } else {
        const created = await createAdminOrg({ orgId: values.id ?? undefined, ...entityPayload(values) });
        notify.success(`Created org ${created.orgId}`);
        setCreateOrgOpen(false);
      }
      await refetch();
    }, editingOrg ? 'Failed to update org' : 'Failed to create org');
    setSaving(false);
  };

  const saveUnit = async (values: EntityValues) => {
    setSaving(true);
    await guarded(async () => {
      if (editingUnit) {
        await updateAdminOrgUnit(editingUnit.orgId, editingUnit.rid, entityPayload(values));
        notify.success(`Updated unit ${editingUnit.rid}`);
        setEditingUnit(null);
      } else if (createUnitFor && values.id) {
        await createAdminOrgUnit(createUnitFor.orgId, { orgId: createUnitFor.orgId, rid: values.id, ...entityPayload(values) });
        notify.success(`Added unit ${values.id}`);
        setCreateUnitFor(null);
      }
      setUnitsVersion((v) => v + 1);
    }, editingUnit ? 'Failed to update unit' : 'Failed to add unit');
    setSaving(false);
  };

  const removeUnit = async () => {
    if (!deletingUnit) return;
    setBusy(true);
    await guarded(async () => {
      await deleteAdminOrgUnit(deletingUnit.orgId, deletingUnit.rid);
      notify.success(`Deleted unit ${deletingUnit.rid}`);
      setUnitsVersion((v) => v + 1);
    }, 'Failed to delete unit');
    setBusy(false);
    setDeletingUnit(null);
  };

  const removeOrg = async (force: boolean) => {
    if (!orgDelete) return;
    const { org } = orgDelete;
    setBusy(true);
    try {
      const result = await deleteAdminOrg(org.orgId, force ? { force: true } : undefined);
      await refetch();
      notify.success(
        force
          ? `Deleted org ${org.orgId}; deactivated ${result?.usersDeactivated ?? 0} user(s) and disabled ${result?.integrationsDisabled ?? 0} integration(s)`
          : `Deleted org ${org.orgId}`
      );
      setOrgDelete(null);
    } catch (err: any) {
      // Still has users or integrations: show why, and offer to deactivate them so nobody is left in a deleted org.
      if (!force && err?.statusCode === 409) setOrgDelete({ org, stage: 'inUse', message: err.message });
      else {
        notify.error(err?.message || 'Failed to delete organization');
        setOrgDelete(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const filtered = Boolean(orgSearch || orgTagFilter);
  const unitsForm = useMemo(() => EMPTY_ENTITY, []);

  return (
    <PageTemplate
      breadcrumb={[{ label: 'Administration' }]}
      title="Organization directory"
      description="Manage organizations, units, and portal access."
      actions={
        isAdmin ? (
          <Stack direction="horizontal" gap={2} wrap="wrap">
            <Button label="Refresh" variant="secondary" isLoading={isLoading} onClick={() => void refetch()} />
            <Button label="Create organization" variant="primary" onClick={() => setCreateOrgOpen(true)} />
          </Stack>
        ) : null
      }
    >
      {!isAdmin ? (
        <StatePanel title="Admin access required" description="You need an admin account to manage organizations." size="compact" />
      ) : (
        <Stack gap={4}>
          <FilterBar rightSlot={filtered ? <Button label="Clear filters" variant="ghost" size="sm" onClick={() => { setOrgSearch(''); setOrgTagFilter(''); }} /> : null}>
            <Grid columns={{ minWidth: 240, max: 2 }} gap={3} width="100%">
              <TextInput label="Search organizations" placeholder="Name, ID, code, contact, region" value={orgSearch} onChange={(value) => { setOrgSearch(value); setPage(1); }} />
              <TextInput label="Filter organizations by tags" placeholder="Comma-separated tags" value={orgTagFilter} onChange={(value) => { setOrgTagFilter(value); setPage(1); }} />
            </Grid>
          </FilterBar>

          {error && (
            <Banner
              status="error"
              title="Could not load organizations"
              description={error instanceof Error ? error.message : 'An unexpected error occurred.'}
              endContent={<Button label="Retry" variant="secondary" size="sm" onClick={() => void refetch()} />}
            />
          )}

          <section aria-label="Organizations">
            <Stack direction="horizontal" justify="between" align="center" wrap="wrap">
              <Text weight="semibold">Organizations</Text>
              <Text type="supporting" color="secondary">Showing {filteredOrgs.length} of {adminOrgs.length}</Text>
            </Stack>
            {isLoading ? (
              <LoadingState />
            ) : filteredOrgs.length === 0 && !error ? (
              <StatePanel
                glyph="searching"
                tone="neutral"
                size="compact"
                title={adminOrgs.length ? 'No organizations match these filters' : 'No organizations yet'}
                description={adminOrgs.length ? 'Change or clear a filter to see the full directory.' : 'Create an organization to begin managing its units and portal access.'}
              />
            ) : (
              <Stack gap={0}>
                <RowTable<AdminOrgSummary>
                  label="Organizations"
                  rows={pageRows}
                  rowKey={(row) => String(row.orgId)}
                  columns={[
                    { key: 'id', header: 'Org ID', width: '5rem', render: (row) => <Text className="console-font-mono">{row.orgId}</Text> },
                    { key: 'name', header: 'Name', render: (row) => <Text>{row.name || '—'}</Text> },
                    { key: 'code', header: 'Code', width: '6rem', render: (row) => <Text>{row.code || '—'}</Text> },
                    {
                      key: 'contact',
                      header: 'Contact / address',
                      width: 'minmax(0, 1.5fr)',
                      render: (row) => (
                        <Stack gap={0}>
                          <Text>{row.email || 'No email'}</Text>
                          <Text type="supporting" color="secondary">{row.phone || 'No phone'}</Text>
                          {row.address && <Text type="supporting" color="secondary" maxLines={1}>{row.address}</Text>}
                        </Stack>
                      ),
                    },
                    { key: 'tags', header: 'Tags', render: (row) => <Tags tags={row.tags} /> },
                    { key: 'location', header: 'Location', render: (row) => <Location region={row.region} timezone={row.timezone} /> },
                    {
                      key: 'actions',
                      header: 'Actions',
                      width: 'minmax(0, 2fr)',
                      render: (row) => (
                        <Stack direction="horizontal" gap={1} wrap="wrap">
                          <Button label="Edit" variant="secondary" size="sm" aria-label={`Edit org ${row.orgId}`} onClick={() => setEditingOrg(row)} />
                          <Button label={expanded.has(row.orgId) ? 'Hide units' : 'Show units'} variant="secondary" size="sm" aria-label={`${expanded.has(row.orgId) ? 'Hide' : 'Show'} units of org ${row.orgId}`} onClick={() => toggle(row.orgId)} />
                          <Button label="Units" variant="ghost" size="sm" aria-label={`Manage units of org ${row.orgId}`} onClick={() => { setUnitsOrg(row); setUnitsDialogOpen(true); }} />
                          <Button label="Portal profiles" variant="ghost" size="sm" aria-label={`Portal profiles of org ${row.orgId}`} onClick={() => setProfilesOrg(row)} />
                          <Button label="Delete" variant="destructive" size="sm" aria-label={`Delete org ${row.orgId}`} onClick={() => setOrgDelete({ org: row, stage: 'confirm' })} />
                        </Stack>
                      ),
                    },
                  ]}
                />
                {pageRows.filter((row) => expanded.has(row.orgId)).map((row) => (
                  <Card key={row.orgId} padding={3}>
                    <UnitsPanel orgId={row.orgId} version={unitsVersion} onEdit={setEditingUnit} onCreate={() => setCreateUnitFor(row)} onDelete={setDeletingUnit} />
                  </Card>
                ))}
                {filteredOrgs.length > PAGE && (
                  <Stack direction="horizontal" gap={3} align="center" justify="between" paddingBlockStart={3}>
                    <Text color="secondary">{`Page ${Math.min(page, lastPage)} of ${lastPage}`}</Text>
                    <Stack direction="horizontal" gap={2}>
                      <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
                      <Button label="Next" variant="secondary" size="sm" isDisabled={page >= lastPage} onClick={() => setPage(page + 1)} />
                    </Stack>
                  </Stack>
                )}
              </Stack>
            )}
          </section>
        </Stack>
      )}

      <EntityDialog kind="org" mode="create" isOpen={createOrgOpen} title="Create organization" initial={unitsForm} isSaving={saving} onClose={() => setCreateOrgOpen(false)} onSave={saveOrg} />
      <EntityDialog kind="org" mode="edit" isOpen={Boolean(editingOrg)} title={editingOrg ? `Edit org ${editingOrg.orgId}` : 'Edit org'} initial={editingOrg ? entityFrom(editingOrg) : unitsForm} isSaving={saving} onClose={() => setEditingOrg(null)} onSave={saveOrg} />
      <EntityDialog kind="unit" mode="create" isOpen={Boolean(createUnitFor)} title={createUnitFor ? `Create unit for ${createUnitFor.orgId}` : 'Create unit'} initial={unitsForm} isSaving={saving} onClose={() => setCreateUnitFor(null)} onSave={saveUnit} />
      <EntityDialog kind="unit" mode="edit" isOpen={Boolean(editingUnit)} title={editingUnit ? `Edit unit ${editingUnit.rid}` : 'Edit unit'} initial={editingUnit ? entityFrom(editingUnit, editingUnit.rid) : unitsForm} isSaving={saving} onClose={() => setEditingUnit(null)} onSave={saveUnit} />

      <Dialog isOpen={unitsDialogOpen} onOpenChange={(open) => { if (!open) { setUnitsDialogOpen(false); setUnitsOrg(null); } }} aria-label={unitsOrg ? `Org units for ${unitsOrg.orgId}` : 'Org units'} width={920}>
        <Stack gap={3} padding={4}>
          <Text type="large">{unitsOrg ? `Org units for ${unitsOrg.orgId}` : 'Org units'}</Text>
          <Stack direction="horizontal" gap={2} align="end" wrap="wrap">
            <TextInput label="Filter units by tags" placeholder="Comma separated" value={unitTagFilter} onChange={setUnitTagFilter} />
            <Button label="Clear filters" variant="secondary" onClick={() => setUnitTagFilter('')} />
          </Stack>
          {unitTagTokens.length > 0 && (
            <Stack direction="horizontal" gap={1} wrap="wrap">
              {unitTagTokens.map((tag) => (
                <Button key={tag} label={`${tag} ×`} variant="ghost" size="sm" aria-label={`Remove ${tag} filter`} onClick={() => setUnitTagFilter(unitTagTokens.filter((t) => t.toLowerCase() !== tag.toLowerCase()).join(', '))} />
              ))}
            </Stack>
          )}
          {unitsOrg && <UnitsPanel orgId={unitsOrg.orgId} tagFilter={unitTagFilter} version={unitsVersion} onEdit={setEditingUnit} onCreate={() => setCreateUnitFor(unitsOrg)} onDelete={setDeletingUnit} />}
          <Stack direction="horizontal" justify="end">
            <Button label="Close" variant="secondary" onClick={() => { setUnitsDialogOpen(false); setUnitsOrg(null); }} />
          </Stack>
        </Stack>
      </Dialog>

      <PortalProfilesDrawer org={profilesOrg} onClose={() => setProfilesOrg(null)} />

      <ConfirmDialog
        isOpen={Boolean(deletingUnit)}
        onClose={() => setDeletingUnit(null)}
        title="Delete org unit?"
        description={deletingUnit ? `Remove unit ${deletingUnit.rid} from org ${deletingUnit.orgId}.` : ''}
        actionLabel="Delete"
        destructive
        isBusy={busy}
        onConfirm={removeUnit}
      />
      <ConfirmDialog
        isOpen={orgDelete?.stage === 'confirm'}
        onClose={() => setOrgDelete(null)}
        title="Delete organization?"
        description={orgDelete ? `This will remove org ${orgDelete.org.orgId} and all its units.` : ''}
        actionLabel="Delete"
        destructive
        isBusy={busy}
        onConfirm={() => removeOrg(false)}
      />
      <ConfirmDialog
        isOpen={orgDelete?.stage === 'inUse'}
        onClose={() => setOrgDelete(null)}
        title={orgDelete ? `Org ${orgDelete.org.orgId} is still in use` : ''}
        description={orgDelete?.message ?? ''}
        actionLabel="Deactivate and delete"
        destructive
        isBusy={busy}
        onConfirm={() => removeOrg(true)}
      />
    </PageTemplate>
  );
};
