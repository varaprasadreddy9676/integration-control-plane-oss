import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Grid } from '@astryxdesign/core/Grid';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useAuth } from '../../app/auth-context';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { FilterBar } from '../../components/common/FilterBar';
import { PageTemplate } from '../../components/common/PageTemplate';
import { RowTable } from '../../components/common/RowTable';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { useNotify } from '../../hooks/useNotify';
import { createAdminUser, listAdminUsers, resetAdminUserPassword, setAdminUserActive, updateAdminUser } from '../../services/api';

const ROLE_OPTIONS = [
  { label: 'Admin', value: 'ADMIN' },
  { label: 'Organization admin', value: 'ORG_ADMIN' },
  { label: 'Organization user', value: 'ORG_USER' },
];
const STATUS_OPTIONS = [
  { label: 'Active', value: 'active' },
  { label: 'Disabled', value: 'disabled' },
  { label: 'All', value: 'all' },
];
const PAGE_SIZES = ['10', '25', '50'].map((value) => ({ label: `${value} per page`, value }));

export interface UserForm {
  email: string;
  password: string;
  role: string;
  orgId: number | null;
  isActive: boolean;
}

/** What must be filled in before a user can be saved. */
export function validateUser(form: UserForm, isNew: boolean): Partial<Record<keyof UserForm, string>> {
  const errors: Partial<Record<keyof UserForm, string>> = {};
  if (!form.email.trim()) errors.email = 'Email is required';
  if (isNew && !form.password) errors.password = 'Password is required';
  if (form.role !== 'ADMIN' && (form.orgId === null || form.orgId === undefined)) errors.orgId = 'Org ID is required for non-admin users';
  return errors;
}

const EMPTY_USER: UserForm = { email: '', password: '', role: 'ORG_ADMIN', orgId: null, isActive: true };

export const UserManagementRoute = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';
  const notify = useNotify();
  const [search, setSearch] = useState('');
  const [filterOrg, setFilterOrg] = useState<number | null>(null);
  const [filterRole, setFilterRole] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<'active' | 'disabled' | 'all'>('active');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [editing, setEditing] = useState<any | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<UserForm>(EMPTY_USER);
  const [errors, setErrors] = useState<Partial<Record<keyof UserForm, string>>>({});
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState<any | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [disabling, setDisabling] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);

  const filterPayload = useMemo(
    () => ({
      orgId: filterOrg ?? undefined,
      role: filterRole ?? undefined,
      search: search.trim() || undefined,
      isActive: filterStatus === 'all' ? undefined : filterStatus === 'active',
      page,
      limit: pageSize,
    }),
    [filterOrg, filterRole, filterStatus, search, page, pageSize]
  );

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['adminUsers', filterPayload],
    queryFn: () => listAdminUsers(filterPayload),
    enabled: isAdmin,
    staleTime: 5 * 1000,
  });

  const users = data?.users || [];
  const total = data?.total || 0;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const filtered = Boolean(search || filterOrg || filterRole || filterStatus !== 'active');

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_USER);
    setErrors({});
    setFormOpen(true);
  };
  const openEdit = (record: any) => {
    setEditing(record);
    setForm({ email: record.email, password: '', role: record.role, orgId: record.orgId ?? null, isActive: record.isActive });
    setErrors({});
    setFormOpen(true);
  };
  const patch = (change: Partial<UserForm>) => {
    setForm((prev) => ({ ...prev, ...change, ...(change.role === 'ADMIN' ? { orgId: null } : {}) }));
    setErrors({});
  };

  const save = async () => {
    const found = validateUser(form, !editing);
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    try {
      if (editing) {
        await updateAdminUser(editing.id, { email: form.email, role: form.role, orgId: form.orgId, isActive: form.isActive });
        notify.success('User updated');
      } else {
        await createAdminUser({ email: form.email, password: form.password, role: form.role, orgId: form.orgId });
        notify.success('User created');
      }
      setFormOpen(false);
      await refetch();
    } catch (err: any) {
      notify.error(err?.message || 'Failed to save user');
    } finally {
      setSaving(false);
    }
  };

  const setActive = async (record: any, next: boolean) => {
    setBusy(true);
    try {
      const updated = await setAdminUserActive(record.id, next);
      notify.success(updated.isActive ? 'User enabled' : 'User disabled');
      await refetch();
    } catch (err: any) {
      notify.error(err?.message || 'Failed to update user');
    } finally {
      setBusy(false);
      setDisabling(null);
    }
  };

  const resetPassword = async () => {
    if (!newPassword) {
      setPasswordError('Password is required');
      return;
    }
    setSaving(true);
    try {
      await resetAdminUserPassword(resetting.id, newPassword);
      notify.success('Password reset');
      setResetting(null);
    } catch (err: any) {
      notify.error(err?.message || 'Failed to reset password');
    } finally {
      setSaving(false);
    }
  };

  const clearFilters = () => {
    setSearch('');
    setFilterOrg(null);
    setFilterRole(null);
    setFilterStatus('active');
    setPage(1);
  };

  return (
    <PageTemplate
      breadcrumb={[{ label: 'Administration' }]}
      as="main"
      className="user-management-page"
      contentClassName="user-management-page__content"
      title="Team"
      description="Create and manage admins and org-scoped users."
      actions={isAdmin ? <Button label="Create user" variant="primary" onClick={openCreate} /> : null}
    >
      {!isAdmin ? (
        <StatePanel glyph="searching" tone="neutral" title="User management is restricted" description="You need an administrator account to manage users." />
      ) : (
        <Stack gap={4}>
          <FilterBar rightSlot={filtered ? <Button label="Clear filters" variant="ghost" size="sm" onClick={clearFilters} /> : null}>
            <Grid columns={{ minWidth: 180, max: 5 }} gap={3} width="100%">
              <TextInput label="Search users" placeholder="Email address" value={search} onChange={(value) => { setSearch(value); setPage(1); }} />
              <NumberInput label="Organization ID" placeholder="Any organization" value={filterOrg} onChange={(value) => { setFilterOrg(value ? Number(value) : null); setPage(1); }} />
              <Selector label="Role" placeholder="All roles" hasClear value={filterRole} options={ROLE_OPTIONS} onChange={(value) => { setFilterRole(value || null); setPage(1); }} />
              <Selector label="Status" value={filterStatus} options={STATUS_OPTIONS} onChange={(value) => { setFilterStatus(value as typeof filterStatus); setPage(1); }} />
              <Stack justify="end">
                <Button label="Refresh" variant="secondary" isLoading={isLoading} onClick={() => void refetch()} />
              </Stack>
            </Grid>
          </FilterBar>

          {error && (
            <Banner
              status="error"
              title="Could not load users"
              description={error instanceof Error ? error.message : 'An unexpected error occurred.'}
              endContent={<Button label="Retry" variant="secondary" size="sm" onClick={() => void refetch()} />}
            />
          )}

          <section aria-label="User directory">
            <Stack direction="horizontal" justify="between" align="center" wrap="wrap">
              <Text weight="semibold">Users</Text>
              <Text color="secondary">{total.toLocaleString()} total</Text>
            </Stack>
            {isLoading && users.length === 0 ? (
              <Text color="secondary">Loading users</Text>
            ) : users.length === 0 && !error ? (
              <StatePanel
                glyph="searching"
                tone="neutral"
                size="compact"
                title="No users found"
                description="Adjust the filters or create a user for this organization."
              />
            ) : (
              <RowTable<any>
                label="Users"
                rows={users}
                rowKey={(row) => String(row.id)}
                columns={[
                  { key: 'email', header: 'Email', width: 'minmax(0, 2fr)', render: (row) => <Text>{row.email}</Text> },
                  { key: 'role', header: 'Role', render: (row) => <Text>{row.role}</Text> },
                  { key: 'org', header: 'Org ID', width: '6rem', render: (row) => <Text>{row.orgId ?? '—'}</Text> },
                  { key: 'status', header: 'Status', width: '7rem', render: (row) => <StatusBadge label={row.isActive ? 'Active' : 'Disabled'} variant={row.isActive ? 'success' : 'neutral'} size="small" /> },
                  {
                    key: 'actions',
                    header: 'Actions',
                    width: 'minmax(0, 2fr)',
                    render: (row) => (
                      <Stack direction="horizontal" gap={1} wrap="wrap">
                        <Button label="Edit" variant="ghost" size="sm" onClick={() => openEdit(row)} aria-label={`Edit ${row.email}`} />
                        <Button label="Reset password" variant="ghost" size="sm" aria-label={`Reset password for ${row.email}`} onClick={() => { setResetting(row); setNewPassword(''); setPasswordError(''); }} />
                        <Button
                          label={row.isActive ? 'Disable' : 'Enable'}
                          variant={row.isActive ? 'destructive' : 'ghost'}
                          size="sm"
                          aria-label={`${row.isActive ? 'Disable' : 'Enable'} ${row.email}`}
                          isDisabled={busy}
                          onClick={() => (row.isActive ? setDisabling(row) : void setActive(row, true))}
                        />
                      </Stack>
                    ),
                  },
                ]}
              />
            )}
            {total > 0 && (
              <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap" paddingBlockStart={3}>
                <Text color="secondary">{`Page ${page} of ${lastPage}`}</Text>
                <Stack direction="horizontal" gap={2} align="center">
                  <Selector label="Rows per page" isLabelHidden value={String(pageSize)} options={PAGE_SIZES} onChange={(value) => { setPageSize(Number(value)); setPage(1); }} />
                  <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
                  <Button label="Next" variant="secondary" size="sm" isDisabled={page >= lastPage} onClick={() => setPage(page + 1)} />
                </Stack>
              </Stack>
            )}
          </section>
        </Stack>
      )}

      <Dialog isOpen={formOpen} onOpenChange={setFormOpen} aria-label={editing ? 'Edit user' : 'Create user'} purpose="form" width={480}>
        <Stack gap={3} padding={4}>
          <Text type="large">{editing ? 'Edit user' : 'Create user'}</Text>
          <TextInput label="Email" isRequired placeholder="user@example.com" value={form.email} status={errors.email ? { type: 'error', message: errors.email } : undefined} onChange={(value) => patch({ email: value })} />
          {!editing && (
            <TextInput label="Password" isRequired type="password" value={form.password} status={errors.password ? { type: 'error', message: errors.password } : undefined} onChange={(value) => patch({ password: value })} />
          )}
          <Selector label="Role" value={form.role} options={ROLE_OPTIONS} onChange={(value) => patch({ role: value })} />
          <NumberInput label="Org ID" value={form.orgId} isDisabled={form.role === 'ADMIN'} status={errors.orgId ? { type: 'error', message: errors.orgId } : undefined} onChange={(value) => patch({ orgId: value })} />
          <Switch label="Active" value={form.isActive} onChange={(value) => patch({ isActive: value })} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setFormOpen(false)} />
            <Button label={editing ? 'Save' : 'Create'} variant="primary" isLoading={saving} onClick={() => void save()} />
          </Stack>
        </Stack>
      </Dialog>

      <Dialog isOpen={Boolean(resetting)} onOpenChange={(open) => { if (!open) setResetting(null); }} aria-label="Reset password" purpose="form" width={420}>
        <Stack gap={3} padding={4}>
          <Text type="large">Reset password</Text>
          <Text color="secondary">{resetting?.email}</Text>
          <TextInput label="New password" isRequired type="password" value={newPassword} status={passwordError ? { type: 'error', message: passwordError } : undefined} onChange={(value) => { setNewPassword(value); setPasswordError(''); }} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setResetting(null)} />
            <Button label="Reset" variant="primary" isLoading={saving} onClick={() => void resetPassword()} />
          </Stack>
        </Stack>
      </Dialog>

      <ConfirmDialog
        isOpen={Boolean(disabling)}
        onClose={() => setDisabling(null)}
        title="Disable user?"
        description="This user will no longer be able to access the system."
        actionLabel="Disable"
        destructive
        isBusy={busy}
        onConfirm={() => setActive(disabling, false)}
      />
    </PageTemplate>
  );
};
