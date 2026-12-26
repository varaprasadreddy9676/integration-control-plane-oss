import { Button } from '@astryxdesign/core/Button';
import { CheckboxList, CheckboxListItem } from '@astryxdesign/core/CheckboxList';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Grid } from '@astryxdesign/core/Grid';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { LoadingState } from '../../components/common/ConsoleStates';
import { FilterBar } from '../../components/common/FilterBar';
import { InlineHint } from '../../components/common/InlineHint';
import { MetaTag } from '../../components/common/MetaTag';
import { PageTemplate } from '../../components/common/PageTemplate';
import { RowTable, type RowTableColumn } from '../../components/common/RowTable';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { Panel, Row as ListRow, RowList } from '../../design-system/primitives';
import { useNotify } from '../../hooks/useNotify';
import { createRole, deleteRole, getRoles, type RoleConfig, updateRole } from '../../services/api';
import { FEATURES, OPERATIONS } from '../../utils/permissions';
import { codeLabel, featureLabel, roleLabel } from '../../utils/labels';

interface PermissionMatrixRow {
  feature: string;
  featureName: string;
  [roleKey: string]: any;
}

const SCOPE_FILTERS = [
  { value: 'all', label: 'All scopes' },
  { value: 'global', label: 'Global' },
  { value: 'organization', label: 'Organization' },
  { value: 'api', label: 'API' },
];
const SCOPES = [
  { value: 'global', label: 'Global - Access all organizations' },
  { value: 'organization', label: "Organization - Scoped to user's org" },
  { value: 'api', label: 'API - Service account access' },
];

/** What a new role needs before it can be created. */
export function validateRole(form: { name: string; description: string; scope: string }) {
  const errors: { name?: string; description?: string; scope?: string } = {};
  if (!form.name.trim()) errors.name = 'Please enter a role name';
  if (!form.description.trim()) errors.description = 'Please enter a description';
  if (!form.scope) errors.scope = 'Please select a scope';
  return errors;
}

/** Built-in roles read the same here as everywhere else; custom roles keep the name they were given. */
const roleName = (role: RoleConfig) => (role.isCustom ? role.name : roleLabel(role.role));

export const RoleManagementRoute = () => {
  const queryClient = useQueryClient();
  const notify = useNotify();
  const [editingRole, setEditingRole] = useState<RoleConfig | null>(null);
  const [permissions, setPermissions] = useState<Record<string, string[]>>({});
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState({ name: '', description: '', scope: 'organization' });
  const [draftErrors, setDraftErrors] = useState<ReturnType<typeof validateRole>>({});
  const [deleting, setDeleting] = useState<RoleConfig | null>(null);
  const [searchText, setSearchText] = useState('');
  const [scopeFilter, setScopeFilter] = useState('all');

  const { data: roles = [], isLoading, isError, refetch } = useQuery({ queryKey: ['roles'], queryFn: getRoles });

  const updateMutation = useMutation({
    mutationFn: ({ role, payload }: { role: string; payload: { name?: string; description?: string; features?: Record<string, string[]> } }) => updateRole(role, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['roles'] });
      setEditingRole(null);
      notify.success('Role permissions updated successfully');
    },
    onError: (error: any) => notify.error(error.message || 'Failed to update role'),
  });

  const createMutation = useMutation({
    mutationFn: createRole,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['roles'] });
      setCreateOpen(false);
      notify.success('Role created successfully');
    },
    onError: (error: any) => notify.error(error.message || 'Failed to create role'),
  });

  const deleteMutation = useMutation({
    mutationFn: deleteRole,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['roles'] });
      notify.success('Role deleted successfully');
    },
    onError: (error: any) => notify.error(error.message || 'Failed to delete role'),
    onSettled: () => setDeleting(null),
  });

  const openCreate = () => {
    setDraft({ name: '', description: '', scope: 'organization' });
    setDraftErrors({});
    setCreateOpen(true);
  };

  const saveCreate = () => {
    const found = validateRole(draft);
    setDraftErrors(found);
    if (Object.keys(found).length) return;
    createMutation.mutate({ name: draft.name.trim(), description: draft.description.trim(), scope: draft.scope as any, features: {} });
  };

  const openEdit = (role: RoleConfig) => {
    const next: Record<string, string[]> = {};
    for (const value of Object.values(FEATURES)) next[value] = role.features[value] || [];
    setPermissions(next);
    setEditingRole(role);
  };

  const saveEdit = () => {
    if (!editingRole) return;
    const features: Record<string, string[]> = {};
    for (const [feature, operations] of Object.entries(permissions)) {
      if (operations.length > 0) features[feature] = operations;
    }
    updateMutation.mutate({ role: editingRole.role, payload: { features } });
  };

  const filteredRoles = useMemo(
    () =>
      roles.filter((role) => {
        const q = searchText.toLowerCase();
        const matchesSearch = !q || roleName(role).toLowerCase().includes(q) || role.role.toLowerCase().includes(q) || role.description.toLowerCase().includes(q);
        return matchesSearch && (scopeFilter === 'all' || role.scope === scopeFilter);
      }),
    [roles, searchText, scopeFilter]
  );

  const matrixData: PermissionMatrixRow[] = useMemo(
    () =>
      Object.values(FEATURES).map((value) => {
        const row: PermissionMatrixRow = { feature: value, featureName: featureLabel(value) };
        for (const role of filteredRoles) row[role.role] = role.features[value] || [];
        return row;
      }),
    [filteredRoles]
  );

  const matrixColumns: RowTableColumn<PermissionMatrixRow>[] = useMemo(
    () => [
      { key: 'feature', header: 'Feature', width: '12rem', render: (row) => <Text weight="semibold">{row.featureName}</Text> },
      ...filteredRoles.map((role) => ({
        key: role.role,
        header: `${roleName(role)}${role.isCustom ? ' (custom)' : ''} · ${role.scope}`,
        width: '9rem',
        render: (row: PermissionMatrixRow) => {
          const operations: string[] = row[role.role] || [];
          const allOps = Object.values(OPERATIONS);
          if (allOps.length > 0 && allOps.every((op) => operations.includes(op))) return <StatusBadge label="Full access" variant="success" size="small" />;
          if (operations.length === 0) return <StatusBadge label="No access" variant="neutral" showIcon={false} size="small" />;
          return (
            <Stack direction="horizontal" gap={1} wrap="wrap" aria-label={operations.map((op) => codeLabel(op)).join(', ')}>
              {operations.map((op) => (
                <MetaTag key={op} variant="method" size="small">
                  {op.charAt(0).toUpperCase()}
                </MetaTag>
              ))}
            </Stack>
          );
        },
      })),
    ],
    [filteredRoles]
  );

  const filtered = Boolean(searchText || scopeFilter !== 'all');

  return (
    <PageTemplate
      title="Roles"
      description="Define roles and assign feature permissions"
      actions={<Button label="Create Role" variant="primary" onClick={openCreate} />}
    >
      <Stack gap={4}>
        <FilterBar rightSlot={filtered ? <Button label="Clear filters" variant="ghost" size="sm" onClick={() => { setSearchText(''); setScopeFilter('all'); }} /> : null}>
          <Grid columns={{ minWidth: 220, max: 2 }} gap={3} width="100%">
            <TextInput label="Search roles" placeholder="Name, description, or role key" value={searchText} onChange={setSearchText} />
            <Selector label="Scope" value={scopeFilter} options={SCOPE_FILTERS} onChange={setScopeFilter} />
          </Grid>
        </FilterBar>

        <section aria-label="Roles">
          <Stack direction="horizontal" justify="between" align="center" wrap="wrap">
            <Text weight="semibold">Roles</Text>
            <Text color="secondary">Showing {filteredRoles.length} of {roles.length}</Text>
          </Stack>
          {isLoading ? (
            <LoadingState />
          ) : isError ? (
            <StatePanel glyph="disrupted" tone="critical" size="compact" title="Could not load roles" description="Nothing was changed." actions={<Button label="Retry" variant="secondary" size="sm" onClick={() => void refetch()} />} />
          ) : filteredRoles.length === 0 ? (
            <StatePanel
              title="No roles found"
              description={filtered ? 'Try adjusting your filters' : 'No roles available. Create a new role to get started.'}
              size="compact"
              actions={!filtered ? <Button label="Create Role" variant="primary" onClick={openCreate} /> : undefined}
            />
          ) : (
            <Panel>
              <RowList label="Roles">
                {filteredRoles.map((role) => (
                  <ListRow
                    key={role.role}
                    title={
                      <>
                        <Text as="span" weight="semibold">{roleName(role)}</Text>
                        {role.isCustom && <MetaTag variant="category" size="small">Custom</MetaTag>}
                        <StatusBadge label={codeLabel(role.scope)} variant={role.scope === 'global' ? 'info' : 'neutral'} size="small" showIcon={false} />
                      </>
                    }
                    actions={
                      <Stack direction="horizontal" gap={2} wrap="wrap">
                        <Button label="Edit permissions" variant="secondary" size="sm" aria-label={`Edit permissions for ${roleName(role)}`} isDisabled={role.role === 'SUPER_ADMIN'} onClick={() => openEdit(role)} />
                        {role.isCustom && <Button label="Delete" variant="destructive" size="sm" aria-label={`Delete ${roleName(role)}`} onClick={() => setDeleting(role)} />}
                      </Stack>
                    }
                  >
                    <Stack gap={1}>
                      <Text color="secondary">{role.description}</Text>
                      <Text color="secondary">{Object.keys(role.features).length} features configured</Text>
                    </Stack>
                  </ListRow>
                ))}
              </RowList>
            </Panel>
          )}
        </section>

        {filteredRoles.length > 0 && (
          <Panel title="Permission matrix">
            <Text type="supporting" color="secondary">Each cell shows which operations a role has for that feature. The first letter of each operation is shown.</Text>
            <RowTable<PermissionMatrixRow> label="Permission matrix" rows={matrixData} rowKey={(row) => row.feature} columns={matrixColumns} />
          </Panel>
        )}
      </Stack>

      <Dialog isOpen={createOpen} onOpenChange={setCreateOpen} aria-label="Create new role" purpose="form" width={480}>
        <Stack gap={3} padding={4}>
          <Text type="large">Create new role</Text>
          <TextInput label="Role name" isRequired placeholder="e.g., Content Editor" value={draft.name} status={draftErrors.name ? { type: 'error', message: draftErrors.name } : undefined} onChange={(value) => { setDraft({ ...draft, name: value }); setDraftErrors({}); }} />
          <TextArea label="Description" isRequired placeholder="Describe what this role can do" value={draft.description} status={draftErrors.description ? { type: 'error', message: draftErrors.description } : undefined} onChange={(value) => { setDraft({ ...draft, description: value }); setDraftErrors({}); }} />
          <Selector label="Scope" value={draft.scope} options={SCOPES} status={draftErrors.scope ? { type: 'error', message: draftErrors.scope } : undefined} onChange={(value) => setDraft({ ...draft, scope: value })} />
          <InlineHint>Permissions can be assigned after creating the role.</InlineHint>
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setCreateOpen(false)} />
            <Button label="Create" variant="primary" isLoading={createMutation.isPending} onClick={saveCreate} />
          </Stack>
        </Stack>
      </Dialog>

      <Dialog isOpen={Boolean(editingRole)} onOpenChange={(open) => { if (!open) setEditingRole(null); }} aria-label="Edit permissions" purpose="form" width={800}>
        <Stack gap={3} padding={4}>
          <Stack direction="horizontal" gap={2} align="center">
            <Text type="large">{`Edit permissions: ${editingRole ? roleName(editingRole) : ''}`}</Text>
            {editingRole?.isCustom && <MetaTag variant="category" size="small">Custom</MetaTag>}
          </Stack>
          <Stack direction="horizontal" gap={4} wrap="wrap">
            <Text color="secondary">Scope: <Text as="span" weight="semibold">{editingRole?.scope && codeLabel(editingRole.scope)}</Text></Text>
          </Stack>
          {editingRole?.description && <Text color="secondary">{editingRole.description}</Text>}
          <Stack gap={3}>
            {Object.values(FEATURES).map((value) => (
              <CheckboxList key={value} label={featureLabel(value)} value={permissions[value] ?? []} onChange={(next) => setPermissions((prev) => ({ ...prev, [value]: next }))}>
                {Object.values(OPERATIONS).map((opValue) => (
                  <CheckboxListItem key={opValue} value={opValue} label={codeLabel(opValue)} />
                ))}
              </CheckboxList>
            ))}
          </Stack>
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setEditingRole(null)} />
            <Button label="Save" variant="primary" isLoading={updateMutation.isPending} onClick={saveEdit} />
          </Stack>
        </Stack>
      </Dialog>

      <ConfirmDialog
        isOpen={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Delete role"
        description={`Delete "${deleting?.name ?? ''}"? This cannot be undone.`}
        actionLabel="Delete"
        destructive
        isBusy={deleteMutation.isPending}
        onConfirm={() => { if (deleting) deleteMutation.mutate(deleting.role); }}
      />
    </PageTemplate>
  );
};
