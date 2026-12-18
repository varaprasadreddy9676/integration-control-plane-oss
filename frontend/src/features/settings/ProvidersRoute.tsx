import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTenant } from '../../app/tenant-context';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { ConfigurationRow } from '../../components/common/ConsoleRows';
import { LoadingState } from '../../components/common/ConsoleStates';
import { FilterBar } from '../../components/common/FilterBar';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { useNotify } from '../../hooks/useNotify';
import { createProvider, deleteProvider, listProviders, updateProvider, type Provider } from '../../services/api';

type StatusFilter = 'all' | 'active' | 'inactive';

const whenText = (value?: string | null) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : 'Not recorded';
};

export const ProvidersRoute = () => {
  const { orgId } = useTenant();
  const notify = useNotify();
  const queryClient = useQueryClient();

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Provider | null>(null);
  const [form, setForm] = useState({ name: '', description: '', isActive: true });
  const [nameError, setNameError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<Provider | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const { data: providers = [], isLoading, error, refetch } = useQuery({
    queryKey: ['providers', orgId],
    queryFn: () => listProviders(),
    enabled: !!orgId,
    staleTime: 30_000,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['providers'] });
  const clearFilters = () => { setSearchText(''); setStatusFilter('all'); };

  const openCreate = () => {
    setEditing(null);
    setForm({ name: '', description: '', isActive: true });
    setNameError(undefined);
    setOpen(true);
  };
  const openEdit = (provider: Provider) => {
    setEditing(provider);
    setForm({ name: provider.name, description: provider.description || '', isActive: provider.isActive });
    setNameError(undefined);
    setOpen(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) { setNameError('Name is required'); return; }
    setSaving(true);
    try {
      const values = { name: form.name.trim(), description: form.description, isActive: form.isActive };
      if (editing) {
        await updateProvider(editing.id, values);
        notify.success('Provider updated');
      } else {
        await createProvider({ name: values.name, description: values.description });
        notify.success('Provider created');
      }
      await invalidate();
      setOpen(false);
    } catch (err: unknown) {
      notify.error(err instanceof Error ? err.message : 'Failed to save provider');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await deleteProvider(deleting.id);
      notify.success('Provider deleted');
      await invalidate();
      setDeleting(null);
    } catch {
      notify.error('Failed to delete provider');
    } finally {
      setDeleteBusy(false);
    }
  };

  const filteredProviders = providers.filter((provider) => {
    const search = searchText.trim().toLowerCase();
    const matchesSearch = !search || provider.name.toLowerCase().includes(search) || (provider.description || '').toLowerCase().includes(search);
    const matchesStatus = statusFilter === 'all' || (statusFilter === 'active' ? provider.isActive : !provider.isActive);
    return matchesSearch && matchesStatus;
  });
  // Inactive ones first: they are the ones that may need attention.
  const rows = [...filteredProviders].sort((a, b) => Number(a.isActive) - Number(b.isActive));

  return (
    <PageTemplate
      breadcrumb={[{ label: 'Settings', path: '/settings' }]}
      as="main"
      className="provider-workspace"
      title="Providers"
      description="Manage the list of provider names used to tag and filter integrations."
      actions={
        <Stack direction="horizontal" gap={2}>
          <Button label="Refresh" variant="secondary" isLoading={isLoading} onClick={() => void refetch()} />
          <Button label="Add provider" variant="primary" onClick={openCreate} />
        </Stack>
      }
    >
      <Stack gap={4}>
        <FilterBar rightSlot={searchText || statusFilter !== 'all' ? <Button label="Clear filters" variant="secondary" size="sm" onClick={clearFilters} /> : null}>
          <Grid columns={{ minWidth: 240, max: 2 }} gap={4} width="100%">
            <TextInput
              label="Search providers"
              placeholder="Provider name or description"
              value={searchText}
              onChange={setSearchText}
            />
            <Selector
              label="Status"
              value={statusFilter}
              options={[
                { label: 'All statuses', value: 'all' },
                { label: 'Active', value: 'active' },
                { label: 'Inactive', value: 'inactive' },
              ]}
              onChange={(value) => setStatusFilter(value as StatusFilter)}
            />
          </Grid>
        </FilterBar>

        {error && (
          <Banner
            status="error"
            title="Could not load providers"
            description={error instanceof Error ? error.message : 'An unexpected error occurred.'}
            endContent={<Button label="Retry" variant="secondary" size="sm" onClick={() => void refetch()} />}
          />
        )}

        <section className="provider-table-section" aria-label="Provider directory">
          <Stack direction="horizontal" gap={3} justify="between" align="center">
            <Text weight="semibold">Provider directory</Text>
            <Text color="secondary">Showing {filteredProviders.length} of {providers.length}</Text>
          </Stack>

          {isLoading ? (
            <LoadingState />
          ) : rows.length === 0 ? (
            <StatePanel
              glyph="searching"
              size="regular"
              title={providers.length ? 'No providers match these filters' : 'No providers yet'}
              description={providers.length ? 'Change or clear a filter to see the full directory.' : 'Add providers to create a controlled list for tagging integrations.'}
              actions={providers.length
                ? <Button label="Clear filters" variant="secondary" onClick={clearFilters} />
                : <Button label="Add your first provider" variant="primary" onClick={openCreate} />}
            />
          ) : (
            <Stack gap={1}>
              {rows.map((provider) => (
                <Stack key={provider.id} gap={1}>
                  <ConfigurationRow
                    name={provider.name}
                    description={provider.description || 'No description'}
                    evidence={provider.slug || '—'}
                    lastChange={whenText(provider.updatedAt || provider.createdAt)}
                    state={provider.isActive ? 'Active' : 'Inactive'}
                    tone={provider.isActive ? 'success' : 'neutral'}
                  />
                  <Stack direction="horizontal" gap={2}>
                    <Button label={`Edit ${provider.name}`} variant="secondary" size="sm" onClick={() => openEdit(provider)} />
                    <Button label={`Delete ${provider.name}`} variant="destructive" size="sm" onClick={() => setDeleting(provider)} />
                  </Stack>
                </Stack>
              ))}
            </Stack>
          )}
        </section>
      </Stack>

      <Dialog isOpen={open} onOpenChange={setOpen} aria-label={editing ? 'Edit provider' : 'New provider'} purpose="form" width={520} padding={5}>
        <Stack gap={4}>
          <Heading level={2}>{editing ? 'Edit provider' : 'New provider'}</Heading>
          <TextInput
            label="Provider name"
            value={form.name}
            placeholder="e.g. Example Messaging"
            status={nameError ? { type: 'error', message: nameError } : undefined}
            onChange={(value) => { setForm((prev) => ({ ...prev, name: value })); setNameError(undefined); }}
          />
          <TextArea
            label="Description"
            value={form.description}
            placeholder="Optional. Describe what this provider is used for."
            onChange={(value) => setForm((prev) => ({ ...prev, description: value }))}
          />
          {editing && <Switch label="Active" value={form.isActive} onChange={(value) => setForm((prev) => ({ ...prev, isActive: value }))} />}
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setOpen(false)} />
            <Button label={editing ? 'Save' : 'Create'} variant="primary" isLoading={saving} onClick={() => void handleSave()} />
          </Stack>
        </Stack>
      </Dialog>

      <ConfirmDialog
        isOpen={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Delete provider?"
        description={deleting ? `Remove ${deleting.name}? Integrations that already use this provider keep their tag, but it will no longer appear as a suggestion.` : ''}
        actionLabel="Delete"
        destructive
        isBusy={deleteBusy}
        onConfirm={confirmDelete}
      />
    </PageTemplate>
  );
};
