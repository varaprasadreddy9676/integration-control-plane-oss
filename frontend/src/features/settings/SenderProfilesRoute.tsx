import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { NumberInput } from '@astryxdesign/core/NumberInput';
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
import { EmptyState, LoadingState } from '../../components/common/ConsoleStates';
import { InlineHint } from '../../components/common/InlineHint';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { useNotify } from '../../hooks/useNotify';
import {
  createSenderProfile,
  deleteSenderProfile,
  listSenderProfiles,
  updateSenderProfile,
  type SenderProfile,
} from '../../services/api';

const splitLines = (value?: string) =>
  String(value || '')
    .split(/\r?\n|,/)
    .map((entry) => entry.trim())
    .filter(Boolean);

interface ProfileForm {
  key: string;
  name: string;
  fromEmail: string;
  aliasesText: string;
  provider: string;
  isDefault: boolean;
  isActive: boolean;
  host: string;
  port: number | null;
  username: string;
  password: string;
  secure: boolean;
}
type ProfileErrors = Partial<Record<'key' | 'name' | 'fromEmail' | 'provider' | 'host' | 'port' | 'username' | 'password', string>>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What must be filled in before a sender profile can be saved. */
export function validateProfile(form: ProfileForm): ProfileErrors {
  const errors: ProfileErrors = {};
  if (!form.key.trim()) errors.key = 'Key is required';
  if (!form.name.trim()) errors.name = 'Name is required';
  if (!EMAIL.test(form.fromEmail.trim())) errors.fromEmail = 'Valid from email is required';
  if (!form.provider) errors.provider = 'Provider is required';
  if (form.provider === 'SMTP') {
    if (!form.host.trim()) errors.host = 'SMTP host is required';
    if (!form.port) errors.port = 'Port is required';
    if (!form.username.trim()) errors.username = 'Username is required';
    if (!form.password) errors.password = 'Password is required';
  }
  return errors;
}

const blankForm = (isDefault: boolean): ProfileForm => ({
  key: '', name: '', fromEmail: '', aliasesText: '', provider: 'SMTP', isDefault, isActive: true,
  host: '', port: 587, username: '', password: '', secure: false,
});

const formFor = (profile: SenderProfile): ProfileForm => ({
  key: profile.key,
  name: profile.name,
  fromEmail: profile.fromEmail,
  aliasesText: (profile.aliases || []).join('\n'),
  provider: profile.provider,
  isDefault: profile.isDefault,
  isActive: profile.isActive,
  host: profile.providerConfig?.host || '',
  port: profile.providerConfig?.port || 587,
  username: profile.providerConfig?.username || '',
  password: profile.providerConfig?.password || '',
  secure: profile.providerConfig?.secure === true,
});

const whenText = (value?: string | null) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : 'Not recorded';
};

export const SenderProfilesRoute = () => {
  const { orgId } = useTenant();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<SenderProfile | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<ProfileForm>(blankForm(false));
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<SenderProfile | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const { data: profiles = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['senderProfiles', orgId],
    queryFn: listSenderProfiles,
    enabled: !!orgId,
    staleTime: 30_000,
  });

  const set = <K extends keyof ProfileForm>(key: K, value: ProfileForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };
  const statusOf = (key: keyof ProfileErrors) => (errors[key] ? { type: 'error' as const, message: errors[key] } : undefined);

  const openCreate = () => {
    setEditing(null);
    setForm(blankForm(profiles.length === 0));
    setErrors({});
    setOpen(true);
  };
  const openEdit = (profile: SenderProfile) => {
    setEditing(profile);
    setForm(formFor(profile));
    setErrors({});
    setOpen(true);
  };

  const save = async () => {
    const found = validateProfile(form);
    setErrors(found);
    if (Object.keys(found).length) return;
    const payload = {
      key: form.key.trim(),
      name: form.name.trim(),
      fromEmail: form.fromEmail.trim(),
      aliases: splitLines(form.aliasesText),
      provider: form.provider,
      providerConfig: { host: form.host.trim(), port: form.port, username: form.username.trim(), password: form.password, secure: form.secure },
      isDefault: form.isDefault,
      isActive: form.isActive,
    };
    setSaving(true);
    try {
      if (editing) {
        await updateSenderProfile(editing.id, payload);
        notify.success('Sender profile updated');
      } else {
        await createSenderProfile(payload);
        notify.success('Sender profile created');
      }
      await queryClient.invalidateQueries({ queryKey: ['senderProfiles', orgId] });
      setOpen(false);
    } catch (error: any) {
      notify.error(error?.message || 'Failed to save sender profile');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await deleteSenderProfile(deleting.id);
      await queryClient.invalidateQueries({ queryKey: ['senderProfiles', orgId] });
      notify.success('Sender profile deleted');
      setDeleting(null);
    } catch (error: any) {
      notify.error(error?.message || 'Failed to delete sender profile');
    } finally {
      setDeleteBusy(false);
    }
  };

  const sorted = [...profiles].sort((a, b) => Number(a.isActive) - Number(b.isActive));

  return (
    <PageTemplate
      breadcrumb={[{ label: 'Settings', path: '/settings' }]}
      as="main"
      className="sender-profile-workspace"
      contentClassName="sender-profile-workspace__content"
      title="Sender profiles"
      description="Manage reusable email sender credentials per organization. Generic inbound email routing resolves one of these profiles at runtime."
      actions={<Button label="Add sender profile" variant="primary" onClick={openCreate} />}
    >
      <section className="sender-profile-surface" aria-label="Sender profiles">
        <Stack gap={4}>
          <InlineHint>
            Use one generic email integration with many sender profiles. Create reusable mailbox profiles once, then let
            the generic inbound email integration resolve the sender from the request's from field. If the request
            omits from, the default profile is used.
          </InlineHint>

          {isError ? (
            <StatePanel
              glyph="disrupted"
              tone="critical"
              title="Could not load sender profiles"
              description="Nothing was changed."
              actions={<Button label="Try again" variant="secondary" onClick={() => void refetch()} />}
            />
          ) : isLoading ? (
            <LoadingState />
          ) : sorted.length === 0 ? (
            <EmptyState sentence="No sender profiles yet." action="Add sender profile" onAction={openCreate} />
          ) : (
            <Stack gap={1}>
              {sorted.map((profile) => (
                <Stack key={profile.id} gap={1}>
                  <ConfigurationRow
                    name={profile.name}
                    description={[profile.fromEmail, ...(profile.aliases || [])].join(' · ')}
                    evidence={`${profile.provider}${profile.isDefault ? ' · default' : ''}`}
                    lastChange={whenText(profile.updatedAt || profile.createdAt)}
                    state={profile.isActive ? 'Active' : 'Inactive'}
                    tone={profile.isActive ? 'success' : 'neutral'}
                  />
                  <Stack direction="horizontal" gap={2}>
                    <Button label={`Edit ${profile.name}`} variant="secondary" size="sm" onClick={() => openEdit(profile)} />
                    <Button label={`Delete ${profile.name}`} variant="destructive" size="sm" onClick={() => setDeleting(profile)} />
                  </Stack>
                </Stack>
              ))}
            </Stack>
          )}
        </Stack>
      </section>

      <Dialog
        isOpen={open}
        onOpenChange={setOpen}
        aria-label={editing ? `Edit sender profile ${editing.fromEmail}` : 'Add sender profile'}
        purpose="form"
        width={720}
        padding={5}
      >
        <Stack gap={4}>
          <Heading level={2}>{editing ? `Edit sender profile · ${editing.fromEmail}` : 'Add sender profile'}</Heading>
          <TextInput label="Profile key" value={form.key} placeholder="purchase" status={statusOf('key')} onChange={(v) => set('key', v)} />
          <TextInput label="Display name" value={form.name} placeholder="Purchase mailbox" status={statusOf('name')} onChange={(v) => set('name', v)} />
          <TextInput label="From email" value={form.fromEmail} placeholder="billing@example.com" status={statusOf('fromEmail')} onChange={(v) => set('fromEmail', v)} />
          <TextArea
            label="Aliases"
            value={form.aliasesText}
            placeholder={'accounts@example.com\npurchase-team@example.com'}
            description="Optional. One alias per line. Requests that use these values resolve to the same sender profile."
            onChange={(v) => set('aliasesText', v)}
          />
          <Selector label="Provider" value={form.provider} options={[{ label: 'SMTP', value: 'SMTP' }]} status={statusOf('provider')} onChange={(v) => set('provider', v)} />
          <InlineHint>
            SMTP is the only sender runtime today. The profile model can hold other providers later, but generic email is sent through SMTP.
          </InlineHint>
          <TextInput label="Host" value={form.host} placeholder="smtp.example.com" status={statusOf('host')} onChange={(v) => set('host', v)} />
          <NumberInput label="Port" value={form.port} min={1} max={65535} status={statusOf('port')} onChange={(v) => set('port', v)} />
          <TextInput label="Username" value={form.username} placeholder="billing@example.com" status={statusOf('username')} onChange={(v) => set('username', v)} />
          <TextInput label="Password" type="password" value={form.password} status={statusOf('password')} onChange={(v) => set('password', v)} />
          <Switch label="Use SSL/TLS" description="Off uses STARTTLS or a plain connection." value={form.secure} onChange={(v) => set('secure', v)} />
          <Switch label="Default profile" value={form.isDefault} onChange={(v) => set('isDefault', v)} />
          <Switch label="Active" value={form.isActive} onChange={(v) => set('isActive', v)} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setOpen(false)} />
            <Button label="Save" variant="primary" isLoading={saving} onClick={() => void save()} />
          </Stack>
        </Stack>
      </Dialog>

      <ConfirmDialog
        isOpen={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Delete sender profile?"
        description={deleting ? `This removes ${deleting.fromEmail}. Generic email routing that depends on this profile may fail.` : ''}
        actionLabel="Delete"
        destructive
        isBusy={deleteBusy}
        onConfirm={confirmDelete}
      />
    </PageTemplate>
  );
};
