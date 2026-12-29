import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxList, CheckboxListItem } from '@astryxdesign/core/CheckboxList';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Drawer } from '@astryxdesign/core/Drawer';
import { MultiSelector } from '@astryxdesign/core/MultiSelector';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog';
import { LoadingState } from '../../../components/common/ConsoleStates';
import { MetaTag } from '../../../components/common/MetaTag';
import { RowTable } from '../../../components/common/RowTable';
import { StatePanel } from '../../../components/common/StatePanel';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { celebrateActivation } from '../../../design-system/delight';
import { useNotify } from '../../../hooks/useNotify';
import {
  type AdminOrgSummary,
  createPortalProfile,
  deletePortalProfile,
  getInboundIntegrations,
  getIntegrations,
  listPortalProfiles,
  type PortalAccessProfile,
  revokePortalProfileSessions,
  rotatePortalProfileLink,
  updatePortalProfile,
} from '../../../services/api';
import { copyTextToClipboard } from '../../../utils/clipboard';

const VIEW_LABELS: Record<string, string> = { dashboard: 'Dashboard', logs: 'All deliveries', system_status: 'System Status' };
const ROLE_OPTIONS = [
  { value: 'VIEWER', label: 'Viewer (read-only)' },
  { value: 'INTEGRATION_EDITOR', label: 'Editor (read + write)' },
];

const EMPTY_PROFILE = {
  name: '',
  role: 'VIEWER' as 'VIEWER' | 'INTEGRATION_EDITOR',
  allowedIntegrationIds: [] as string[],
  allowedTags: [] as string[],
  allowedViews: ['dashboard', 'logs'] as string[],
  isActive: true,
  allowedOrigins: '',
};

/** Allowed origins typed as a comma separated list. */
export const parseOrigins = (value: string) => value.split(',').map((item) => item.trim()).filter(Boolean);

type Pending = { kind: 'rotate' | 'revoke' | 'delete'; profile: PortalAccessProfile } | null;

export function PortalProfilesDrawer({ org, onClose }: { org: AdminOrgSummary | null; onClose: () => void }) {
  const notify = useNotify();
  const [profiles, setProfiles] = useState<PortalAccessProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [integrations, setIntegrations] = useState<{ id: string; name: string; direction?: string }[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [integrationsLoading, setIntegrationsLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(EMPTY_PROFILE);
  const [nameError, setNameError] = useState('');
  const [created, setCreated] = useState<{ launchUrl: string } | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rotated, setRotated] = useState<string | null>(null);
  const [info, setInfo] = useState<PortalAccessProfile | null>(null);

  const orgId = org?.orgId;

  const loadProfiles = useCallback(async (id: number) => {
    setLoading(true);
    setLoadFailed(false);
    try {
      setProfiles(await listPortalProfiles(id));
    } catch {
      setProfiles([]);
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadIntegrations = useCallback(async (id: number) => {
    setIntegrationsLoading(true);
    try {
      const [outbound, inbound] = await Promise.all([getIntegrations(id).catch(() => [] as any[]), getInboundIntegrations(id).catch(() => [] as any[])]);
      const seen = new Set<string>();
      const all = [
        ...outbound.map((i: any) => ({ id: String(i.id), name: i.name, direction: 'outbound' })),
        ...inbound.map((i: any) => ({ id: String(i.id), name: i.name, direction: 'inbound' })),
      ].filter(({ id: key }) => (seen.has(key) ? false : (seen.add(key), true)));
      setIntegrations(all);
      const tagMap = new Map<string, string>();
      [...outbound, ...inbound].forEach((i: any) => (i.tags || []).forEach((t: string) => !tagMap.has(t.toLowerCase()) && tagMap.set(t.toLowerCase(), t)));
      setTags(Array.from(tagMap.values()).sort((a, b) => a.localeCompare(b)));
    } catch {
      setIntegrations([]);
      setTags([]);
    } finally {
      setIntegrationsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (orgId === undefined) return;
    void loadProfiles(orgId);
    void loadIntegrations(orgId);
  }, [orgId, loadProfiles, loadIntegrations]);

  const close = () => {
    setProfiles([]);
    setIntegrations([]);
    setTags([]);
    setCreating(false);
    setCreated(null);
    onClose();
  };

  const copy = async (text: string, done: string) => {
    if (await copyTextToClipboard(text)) notify.success(done);
    else notify.error('Failed to copy to clipboard');
  };

  const create = async () => {
    if (!form.name.trim()) {
      setNameError('Profile name is required');
      return;
    }
    if (orgId === undefined) return;
    setSaving(true);
    try {
      const res = await createPortalProfile({
        orgId,
        name: form.name.trim(),
        role: form.role,
        allowedIntegrationIds: form.allowedIntegrationIds,
        allowedTags: form.allowedTags,
        allowedViews: form.allowedViews,
        allowedOrigins: parseOrigins(form.allowedOrigins),
        isActive: form.isActive,
      });
      setCreated({ launchUrl: res.launchUrl });
      setForm(EMPTY_PROFILE);
      await loadProfiles(orgId);
    } catch (err: any) {
      notify.error(err?.message || 'Failed to create profile');
    } finally {
      setSaving(false);
    }
  };

  const runPending = async () => {
    if (!pending || orgId === undefined) return;
    const { kind, profile } = pending;
    setBusyId(profile.id);
    try {
      if (kind === 'rotate') {
        const res = await rotatePortalProfileLink(profile.id);
        await loadProfiles(orgId);
        setRotated(res.launchUrl);
      } else if (kind === 'revoke') {
        await revokePortalProfileSessions(profile.id);
        notify.success('All sessions revoked');
      } else {
        await deletePortalProfile(profile.id);
        notify.success('Profile deleted');
        await loadProfiles(orgId);
      }
    } catch (err: any) {
      notify.error(err?.message || { rotate: 'Failed to rotate link', revoke: 'Failed to revoke sessions', delete: 'Failed to delete profile' }[kind]);
    } finally {
      setBusyId(null);
      setPending(null);
    }
  };

  const toggle = async (profile: PortalAccessProfile, checked: boolean) => {
    if (orgId === undefined) return;
    const origin = document.activeElement as HTMLElement | null;
    setBusyId(profile.id);
    try {
      await updatePortalProfile(profile.id, { isActive: checked });
      if (checked && origin) celebrateActivation(origin);
      await loadProfiles(orgId);
    } catch (err: any) {
      notify.error(err?.message || 'Failed to update profile');
    } finally {
      setBusyId(null);
    }
  };

  const confirmText = {
    rotate: { title: 'Rotate portal link?', description: `"${pending?.profile.name ?? ''}" gets a new link and the old one stops working. Everyone using it is signed out until they open the new link. The new link is shown only once, so be ready to copy it.`, actionLabel: 'Make a new link', destructive: true },
    revoke: { title: 'Revoke active sessions?', description: 'All active sessions for this profile will be invalidated immediately. The launch URL remains valid for new sessions.', actionLabel: 'Revoke', destructive: true },
    delete: { title: 'Delete portal profile?', description: `This will permanently delete "${pending?.profile.name ?? ''}". All existing sessions for this profile will immediately stop working. This cannot be undone.`, actionLabel: 'Delete', destructive: true },
  };
  const ask = pending ? confirmText[pending.kind] : null;

  return (
    <>
      <Drawer isOpen={Boolean(org)} onOpenChange={(open) => { if (!open) close(); }} label={org ? `Portal profiles for org ${org.orgId}` : 'Portal profiles'}>
        <Stack gap={4} padding={4}>
          <Stack direction="horizontal" justify="between" align="center">
            <Text type="large">{org ? `Portal profiles: Org ${org.orgId}` : 'Portal profiles'}</Text>
            <Button label="Create profile" variant="primary" size="sm" onClick={() => { setCreating(true); setCreated(null); }} />
          </Stack>

          {creating && !created && (
            <Card padding={3}>
              <Stack gap={3}>
                <Stack direction="horizontal" justify="between" align="center">
                  <Text weight="semibold">New portal profile</Text>
                  <Button label="Cancel" variant="ghost" size="sm" onClick={() => setCreating(false)} />
                </Stack>
                <TextInput label="Profile name" isRequired value={form.name} status={nameError ? { type: 'error', message: nameError } : undefined} onChange={(value) => { setForm({ ...form, name: value }); setNameError(''); }} />
                <Selector label="Role" value={form.role} options={ROLE_OPTIONS} onChange={(value) => setForm({ ...form, role: value as typeof form.role })} />
                <MultiSelector
                  label="Allowed integrations"
                  description="Empty means all."
                  placeholder={integrationsLoading ? 'Loading integrations…' : 'All integrations'}
                  value={form.allowedIntegrationIds}
                  options={integrations.map((i) => ({ value: i.id, label: `${i.direction === 'inbound' ? '↓ ' : '↑ '}${i.name}` }))}
                  onChange={(value: string[]) => setForm({ ...form, allowedIntegrationIds: value })}
                />
                <MultiSelector
                  label="Allowed tags"
                  description="Empty means all."
                  placeholder={integrationsLoading ? 'Loading tags…' : 'All tags'}
                  value={form.allowedTags}
                  options={tags.map((t) => ({ value: t, label: t }))}
                  onChange={(value: string[]) => setForm({ ...form, allowedTags: value })}
                />
                <CheckboxList label="Allowed views" value={form.allowedViews} onChange={(value) => setForm({ ...form, allowedViews: value })}>
                  {Object.entries(VIEW_LABELS).map(([value, label]) => (
                    <CheckboxListItem key={value} value={value} label={label} />
                  ))}
                </CheckboxList>
                <TextInput label="Allowed origins" isOptional description="Comma-separated. Empty means any." value={form.allowedOrigins} onChange={(value) => setForm({ ...form, allowedOrigins: value })} />
                <Switch label="Active" value={form.isActive} onChange={(value) => setForm({ ...form, isActive: value })} />
                <div>
                  <Button label="Create" variant="primary" isLoading={saving} onClick={() => void create()} />
                </div>
              </Stack>
            </Card>
          )}

          {created && (
            <Banner
              status="success"
              title="Profile created. Copy the launch URL now."
              description={
                <Stack gap={2}>
                  <Text type="supporting" color="secondary">This launch URL will not be shown again. Rotate the link to generate a new one.</Text>
                  <TextArea label="Launch URL" isReadOnly value={created.launchUrl} onChange={() => {}} />
                  <div>
                    <Button label="Copy URL" variant="secondary" size="sm" onClick={() => void copy(created.launchUrl, 'Launch URL copied')} />
                  </div>
                </Stack>
              }
              endContent={<Button label="Done" variant="secondary" size="sm" onClick={() => { setCreated(null); setCreating(false); }} />}
            />
          )}

          {loading ? (
            <LoadingState />
          ) : loadFailed ? (
            <StatePanel
              glyph="disrupted"
              tone="critical"
              size="compact"
              title="Could not load portal profiles"
              description="The profiles still exist and keep working. Nothing was changed."
              actions={<Button label="Try again" variant="secondary" size="sm" onClick={() => { if (orgId !== undefined) void loadProfiles(orgId); }} />}
            />
          ) : (
            <RowTable<PortalAccessProfile>
              label="Portal profiles"
              rows={profiles}
              rowKey={(row) => row.id}
              emptyText="No portal profiles yet"
              columns={[
                {
                  key: 'name',
                  header: 'Name',
                  render: (row) => (
                    <Stack direction="horizontal" gap={1} align="center" wrap="wrap">
                      <Text>{row.name}</Text>
                      {!row.isActive && <StatusBadge label="Inactive" variant="neutral" showIcon={false} size="small" />}
                    </Stack>
                  ),
                },
                { key: 'role', header: 'Role', width: '6rem', render: (row) => <MetaTag variant="neutral">{row.role === 'INTEGRATION_EDITOR' ? 'Editor' : 'Viewer'}</MetaTag> },
                {
                  key: 'scope',
                  header: 'Scope',
                  render: (row) => {
                    const ids = row.allowedIntegrationIds ?? [];
                    const t = row.allowedTags ?? [];
                    if (!ids.length && !t.length) return <MetaTag>All resources</MetaTag>;
                    return (
                      <Stack direction="horizontal" gap={1} wrap="wrap">
                        {ids.length > 0 && <MetaTag>{ids.length} integrations</MetaTag>}
                        {t.length > 0 && <MetaTag>{t.length} tags</MetaTag>}
                      </Stack>
                    );
                  },
                },
                {
                  key: 'views',
                  header: 'Views',
                  render: (row) => (
                    <Stack direction="horizontal" gap={1} wrap="wrap">
                      {(row.allowedViews ?? []).map((view) => (
                        <MetaTag key={view}>{VIEW_LABELS[view] || view}</MetaTag>
                      ))}
                    </Stack>
                  ),
                },
                { key: 'active', header: 'Active', width: '6rem', render: (row) => <Switch label={`Active: ${row.name}`} isLabelHidden value={row.isActive} isLoading={busyId === row.id} onChange={(checked) => void toggle(row, checked)} /> },
                {
                  key: 'actions',
                  header: 'Actions',
                  width: 'minmax(0, 2fr)',
                  render: (row) => (
                    <Stack direction="horizontal" gap={1} wrap="wrap">
                      <Button label="Rotate" variant="secondary" size="sm" aria-label={`Rotate link for ${row.name}`} tooltip="Rotate launch link (invalidates all existing sessions)" isLoading={busyId === row.id && pending?.kind === 'rotate'} onClick={() => setPending({ kind: 'rotate', profile: row })} />
                      <Button label="Revoke" variant="secondary" size="sm" aria-label={`Revoke sessions for ${row.name}`} tooltip="Revoke all active sessions (link stays valid for new sessions)" onClick={() => setPending({ kind: 'revoke', profile: row })} />
                      <Button label="Info" variant="ghost" size="sm" aria-label={`Info for ${row.name}`} onClick={() => setInfo(row)} />
                      <Button label="Delete" variant="destructive" size="sm" aria-label={`Delete ${row.name}`} onClick={() => setPending({ kind: 'delete', profile: row })} />
                    </Stack>
                  ),
                },
              ]}
            />
          )}
        </Stack>
      </Drawer>

      <ConfirmDialog
        isOpen={Boolean(pending)}
        onClose={() => setPending(null)}
        title={ask?.title ?? ''}
        description={ask?.description ?? ''}
        actionLabel={ask?.actionLabel ?? 'Confirm'}
        destructive={ask?.destructive}
        isBusy={Boolean(pending && busyId === pending.profile.id)}
        onConfirm={runPending}
      />

      {/* The new URL is shown once; only the button closes this. */}
      <Dialog isOpen={Boolean(rotated)} onOpenChange={() => {}} aria-label="New launch URL" width={540}>
        <Stack gap={3} padding={4}>
          <Text type="large">New launch URL</Text>
          <Banner status="warning" title="Copy this link now. It is shown only once." description="After you close this window it cannot be shown again. If you lose it, make a new link; the one below then stops working." />
          <TextArea label="Launch URL" isReadOnly value={rotated ?? ''} onChange={() => {}} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Copy" variant="secondary" onClick={() => rotated && void copy(rotated, 'Copied')} />
            <Button label="Done" variant="primary" onClick={() => setRotated(null)} />
          </Stack>
        </Stack>
      </Dialog>

      <Dialog isOpen={Boolean(info)} onOpenChange={(open) => { if (!open) setInfo(null); }} aria-label="Launch URL information" width={480}>
        <Stack gap={3} padding={4}>
          <Text type="large">{`Launch URL for "${info?.name ?? ''}"`}</Text>
          <Text type="supporting" color="secondary">Rotate the link to generate a fresh URL with a new secret.</Text>
          <Text type="supporting" color="secondary">Profile ID: <Text as="span" type="code">{info?.id}</Text></Text>
          <Stack direction="horizontal" justify="end">
            <Button label="Close" variant="secondary" onClick={() => setInfo(null)} />
          </Stack>
        </Stack>
      </Dialog>
    </>
  );
}
