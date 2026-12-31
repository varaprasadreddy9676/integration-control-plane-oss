import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Grid } from '@astryxdesign/core/Grid';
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
import {
  createAdminUser,
  getPasswordEmailsEnabled,
  listAdminUsers,
  resetAdminUserMfa,
  resetAdminUserPassword,
  sendAdminPasswordResetLink,
  setAdminUserActive,
  updateAdminUser,
} from '../../services/api';
import { roleLabel } from '../../utils/labels';
import { OrganizationSelector, useOrganizations } from './components/OrganizationSelector';

const roleOptions = (roles: string[]) => roles.map((value) => ({ label: roleLabel(value), value }));
const ORG_ROLES = ['ORG_ADMIN', 'INTEGRATION_EDITOR', 'VIEWER', 'ORG_USER'];
const FILTER_ROLES = roleOptions(['SUPER_ADMIN', 'ADMIN', ...ORG_ROLES]);

/** These roles work in every organization, so they belong to none. */
export const isGlobalRole = (role?: string) => role === 'SUPER_ADMIN' || role === 'ADMIN';

/** Only a super admin can make someone an admin. A role the user already has always stays listed. */
export const assignableRoles = (actorRole?: string, currentRole?: string) => {
  const roles = actorRole === 'SUPER_ADMIN' ? ['ADMIN', ...ORG_ROLES] : ORG_ROLES;
  return currentRole && !roles.includes(currentRole) ? [currentRole, ...roles] : roles;
};
const STATUS_OPTIONS = [
  { label: 'Active', value: 'active' },
  { label: 'Disabled', value: 'disabled' },
  { label: 'All', value: 'all' },
];
const PAGE_SIZES = ['10', '25', '50'].map((value) => ({ label: `${value} per page`, value }));

export interface UserForm {
  email: string;
  password: string;
  sendInvite?: boolean;
  role: string;
  orgId: number | null;
  isActive: boolean;
}

/** What must be filled in before a user can be saved. */
export function validateUser(form: UserForm, isNew: boolean): Partial<Record<keyof UserForm, string>> {
  const errors: Partial<Record<keyof UserForm, string>> = {};
  if (!form.email.trim()) errors.email = 'Email is required';
  if (isNew && !form.sendInvite && !form.password) errors.password = 'Password is required';
  if (!isGlobalRole(form.role) && !form.orgId) errors.orgId = 'Choose the organization this person works in';
  return errors;
}

const EMPTY_USER: UserForm = { email: '', password: '', sendInvite: false, role: 'ORG_ADMIN', orgId: null, isActive: true };

export const UserManagementRoute = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';
  const notify = useNotify();
  const { nameOf } = useOrganizations(isAdmin);
  /** Only super admins may change super admin accounts. */
  const mayManage = (role: string) => role !== 'SUPER_ADMIN' || user?.role === 'SUPER_ADMIN';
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
  const [sendingLink, setSendingLink] = useState(false);
  const [resetting, setResetting] = useState<any | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [disabling, setDisabling] = useState<any | null>(null);
  const [resettingMfa, setResettingMfa] = useState<any | null>(null);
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

  const { data: passwordEmailsEnabled = false } = useQuery({
    queryKey: ['passwordEmailsEnabled'],
    queryFn: getPasswordEmailsEnabled,
    enabled: isAdmin,
    staleTime: 60 * 1000,
  });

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
    setForm({ ...EMPTY_USER, sendInvite: passwordEmailsEnabled });
    setErrors({});
    setFormOpen(true);
  };
  const openEdit = (record: any) => {
    setEditing(record);
    setForm({ email: record.email, password: '', sendInvite: false, role: record.role, orgId: record.orgId ?? null, isActive: record.isActive });
    setErrors({});
    setFormOpen(true);
  };
  const patch = (change: Partial<UserForm>) => {
    setForm((prev) => ({ ...prev, ...change, ...(isGlobalRole(change.role) ? { orgId: null } : {}) }));
    setErrors({});
  };

  const save = async () => {
    const useInvite = !editing && passwordEmailsEnabled && Boolean(form.sendInvite);
    const found = validateUser({ ...form, sendInvite: useInvite }, !editing);
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    try {
      if (editing) {
        await updateAdminUser(editing.id, {
          email: form.email,
          role: form.role,
          isActive: form.isActive,
          // Unchanged admins keep what is stored; the server clears it when someone becomes one.
          ...(isGlobalRole(form.role) ? {} : { orgId: form.orgId }),
        });
        notify.success('User updated');
      } else if (useInvite) {
        const created = await createAdminUser({
          email: form.email,
          sendInvite: true,
          role: form.role,
          orgId: form.orgId,
        });
        if (created.inviteSent === false) {
          notify.warning('User created, but the invite email could not be sent.');
        } else {
          notify.success('User created and invite email sent.');
        }
      } else {
        await createAdminUser({ email: form.email, password: form.password, role: form.role, orgId: form.orgId });
        notify.success('User created');
      }
      setFormOpen(false);
      await refetch();
    } catch (err: any) {
      notify.error(err?.message || 'Could not save the user. Nothing was changed.');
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

  const resetMfa = async (record: any) => {
    if (!record) return;
    setBusy(true);
    try {
      await resetAdminUserMfa(record.id);
      notify.success('Two-step sign-in reset');
      await refetch();
    } catch (err: any) {
      notify.error(err?.message || 'Could not reset two-step sign-in');
    } finally {
      setBusy(false);
      setResettingMfa(null);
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

  const sendResetLink = async () => {
    if (!resetting) return;
    setSendingLink(true);
    try {
      const result = await sendAdminPasswordResetLink(resetting.id);
      if (result.linkSent === false) {
        notify.warning(result.message || 'The reset link email could not be sent.');
      } else {
        notify.success(result.message || 'Reset link emailed.');
      }
      setResetting(null);
    } catch (err: any) {
      notify.error(err?.message || 'Could not email a reset link');
    } finally {
      setSendingLink(false);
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
      className="user-management-page"
      contentClassName="user-management-page__content"
      title="Users"
      description="The people who can sign in, what they may do, and the organization they work in."
      actions={isAdmin ? <Button label="Create user" variant="primary" onClick={openCreate} /> : null}
    >
      {!isAdmin ? (
        <StatePanel glyph="searching" tone="neutral" title="User management is restricted" description="You need an administrator account to manage users." />
      ) : (
        <Stack gap={4}>
          <FilterBar rightSlot={filtered ? <Button label="Clear filters" variant="ghost" size="sm" onClick={clearFilters} /> : null}>
            <Grid columns={{ minWidth: 180, max: 5 }} gap={3} width="100%">
              <TextInput label="Search users" placeholder="Email address" value={search} onChange={(value) => { setSearch(value); setPage(1); }} />
              <OrganizationSelector value={filterOrg} onChange={(value) => { setFilterOrg(value); setPage(1); }} />
              <Selector label="Role" placeholder="All roles" hasClear value={filterRole} options={FILTER_ROLES} onChange={(value) => { setFilterRole(value || null); setPage(1); }} />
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
              endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refetch()} />}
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
                  { key: 'role', header: 'Role', render: (row) => <Text>{roleLabel(row.role)}</Text> },
                  { key: 'org', header: 'Organization', render: (row) => <Text>{isGlobalRole(row.role) ? 'All organizations' : nameOf(row.orgId)}</Text> },
                  { key: 'status', header: 'Status', width: '7rem', render: (row) => <StatusBadge label={row.isActive ? 'Active' : 'Disabled'} variant={row.isActive ? 'success' : 'neutral'} size="small" /> },
                  { key: 'mfa', header: 'Two-step sign-in', width: '9rem', render: (row) => <StatusBadge label={row.mfaEnabled ? 'On' : 'Off'} variant={row.mfaEnabled ? 'success' : 'neutral'} size="small" /> },
                  {
                    key: 'actions',
                    header: 'Actions',
                    width: 'minmax(0, 2fr)',
                    render: (row) => !mayManage(row.role) ? <Text color="secondary">Only a super admin can change this account</Text> : (
                      <Stack direction="horizontal" gap={1} wrap="wrap">
                        <Button label="Edit" variant="ghost" size="sm" onClick={() => openEdit(row)} aria-label={`Edit ${row.email}`} />
                        <Button label="Reset password" variant="ghost" size="sm" aria-label={`Reset password for ${row.email}`} onClick={() => { setResetting(row); setNewPassword(''); setPasswordError(''); }} />
                        {row.mfaEnabled && (
                          <Button
                            label="Reset two-step sign-in"
                            variant="ghost"
                            size="sm"
                            aria-label={`Reset two-step sign-in for ${row.email}`}
                            isDisabled={busy}
                            onClick={() => setResettingMfa(row)}
                          />
                        )}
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
          {!editing && passwordEmailsEnabled && (
            <CheckboxInput
              label="Email them a link to set their password"
              value={Boolean(form.sendInvite)}
              onChange={(checked) => patch({ sendInvite: checked, ...(checked ? { password: '' } : {}) })}
            />
          )}
          {!editing && !(passwordEmailsEnabled && form.sendInvite) && (
            <TextInput label="Password" isRequired type="password" description="12 to 128 characters, with an uppercase letter, a lowercase letter, a number and a symbol." value={form.password} status={errors.password ? { type: 'error', message: errors.password } : undefined} onChange={(value) => patch({ password: value })} />
          )}
          <Selector label="Role" value={form.role} options={roleOptions(assignableRoles(user?.role, editing?.role))} onChange={(value) => patch({ role: value })} />
          {isGlobalRole(form.role) ? (
            <Text color="secondary">{`${roleLabel(form.role)} works in every organization, so there is none to choose.`}</Text>
          ) : (
            <OrganizationSelector value={form.orgId} placeholder="Choose an organization" error={errors.orgId} onChange={(value) => patch({ orgId: value })} />
          )}
          {editing && <Switch label="Can sign in" value={form.isActive} onChange={(value) => patch({ isActive: value })} />}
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
          <TextInput label="New password" isRequired type="password" description="12 to 128 characters, with an uppercase letter, a lowercase letter, a number and a symbol." value={newPassword} status={passwordError ? { type: 'error', message: passwordError } : undefined} onChange={(value) => { setNewPassword(value); setPasswordError(''); }} />
          {passwordEmailsEnabled && (
            <Button
              label="Email a reset link instead"
              variant="secondary"
              width="100%"
              isLoading={sendingLink}
              isDisabled={saving}
              onClick={() => void sendResetLink()}
            />
          )}
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" isDisabled={saving || sendingLink} onClick={() => setResetting(null)} />
            <Button label="Reset" variant="primary" isLoading={saving} isDisabled={sendingLink} onClick={() => void resetPassword()} />
          </Stack>
        </Stack>
      </Dialog>

      <ConfirmDialog
        isOpen={Boolean(disabling)}
        onClose={() => setDisabling(null)}
        title="Disable user?"
        description={`${disabling?.email ?? 'This person'} will no longer be able to sign in. You can enable the account again later.`}
        actionLabel="Disable"
        destructive
        isBusy={busy}
        onConfirm={() => setActive(disabling, false)}
      />

      <ConfirmDialog
        isOpen={Boolean(resettingMfa)}
        onClose={() => setResettingMfa(null)}
        title="Reset two-step sign-in?"
        description={`This turns off two-step sign-in and clears backup codes for ${resettingMfa?.email ?? 'this person'}. They will be asked to set it up again if required.`}
        actionLabel="Reset two-step sign-in"
        destructive
        isBusy={busy}
        onConfirm={() => resetMfa(resettingMfa)}
      />
    </PageTemplate>
  );
};
