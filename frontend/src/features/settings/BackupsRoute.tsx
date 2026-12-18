/**
 * Backups
 * /settings/backups
 *
 * Super admins choose when backups run, where they are kept and for how long, and can back up now.
 * The server does the work (see docs/guides/BACKUPS.md); this screen only holds the settings.
 */

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banner } from '@astryxdesign/core/Banner';
import { Text } from '@astryxdesign/core/Text';
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { RowTable } from '../../components/common/RowTable';
import { TitledCard } from '../../components/common/TitledCard';
import { useNotify } from '../../hooks/useNotify';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { useAuth } from '../../app/auth-context';
import {
  getBackups,
  getLogCleanupPreview,
  removeRestorePreview,
  restoreBackup,
  runBackupNow,
  runLogCleanup,
  testBackupDestination,
  updateBackupSettings,
  type BackupRestore,
  type BackupRun,
  type LogCleanupPreview,
} from '../../services/api';

export interface BackupForm {
  enabled: boolean;
  timeOfDay: string;
  place: string;
  folder: string;
  keepStateCopies: number | null;
  keepLogDays: number | null;
  restoreCheck: boolean;
  removeOldLogs: boolean;
  logRetentionDays: number | null;
}

const EMPTY_FORM: BackupForm = { enabled: false, timeOfDay: '02:00', place: 'local', folder: '', keepStateCopies: 14, keepLogDays: 30, restoreCheck: true, removeOldLogs: false, logRetentionDays: 90 };

const PLACES: Record<string, string> = { local: 'A folder on this server' };

function size(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

function resultBadge(run: BackupRun) {
  if (run.status === 'ok') return <StatusBadge label="Done" variant="success" size="small" showIcon={false} />;
  if (run.status === 'running') return <StatusBadge label="Running" variant="info" size="small" showIcon={false} />;
  if (run.status === 'warning') return <StatusBadge label="Needs attention" variant="warning" size="small" showIcon={false} />;
  if (run.status === 'skipped') return <StatusBadge label="Skipped" variant="neutral" size="small" showIcon={false} />;
  return <StatusBadge label="Failed" variant="error" size="small" showIcon={false} />;
}

function checkText(run: BackupRun): string {
  if (run.error) return run.error;
  const checks = run.items.filter((item) => item.check);
  if (checks.length === 0) return run.status === 'running' ? '' : 'Not checked';
  const bad = checks.find((item) => !item.check?.ok);
  return bad ? `Failed: ${bad.check?.message}` : 'Restored and matched';
}

export const BackupsRoute = () => {
  const { user } = useAuth();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<BackupForm>(EMPTY_FORM);
  const [confirm, setConfirm] = useState<'live' | 'cleanup' | null>(null);
  const patch = (change: Partial<BackupForm>) => setForm((prev) => ({ ...prev, ...change }));
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cleanupPreview, setCleanupPreview] = useState<LogCleanupPreview | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; freeBytes?: number } | null>(null);
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['backups'],
    queryFn: getBackups,
    enabled: isSuperAdmin,
    staleTime: 10_000,
  });

  useEffect(() => {
    if (!data) return;
    setForm({
      enabled: data.settings.enabled,
      timeOfDay: data.settings.timeOfDay,
      place: data.settings.destination.type,
      folder: data.settings.destination.path ?? '',
      keepStateCopies: data.settings.keepStateCopies,
      keepLogDays: data.settings.keepLogDays,
      restoreCheck: data.settings.restoreCheck,
      removeOldLogs: data.settings.logRetentionDays !== null,
      logRetentionDays: data.settings.logRetentionDays ?? 90,
    });
  }, [data]);

  const header = {
    title: 'Backups',
    description: 'Back up settings and logs every day, to a place you choose.',
    breadcrumb: [{ label: 'Settings', path: '/settings' }, { label: 'Backups' }],
    compact: true,
  };

  if (!isSuperAdmin) {
    return (
      <PageTemplate as="main" {...header}>
        <StatePanel
          glyph="searching"
          tone="neutral"
          title="Access restricted"
          description="Only a platform administrator can manage backups."
        />
      </PageTemplate>
    );
  }

  if (isError) {
    return (
      <PageTemplate as="main" {...header}>
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Could not load backup settings"
          description="Nothing was changed."
          actions={<AstryxButton label="Retry" variant="secondary" isLoading={isFetching} onClick={() => void refetch()} />}
        />
      </PageTemplate>
    );
  }

  const destinationFromForm = () => {
    return { type: form.place, path: form.folder };
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await testBackupDestination(destinationFromForm()));
    } catch (error) {
      setTestResult({ ok: false, message: error instanceof Error ? error.message : 'The test could not run' });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    const values = form;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(values.timeOfDay)) {
      notify.error('Use 24-hour time, like 02:00');
      return;
    }
    setSaving(true);
    try {
      await updateBackupSettings({
        enabled: values.enabled,
        timeOfDay: values.timeOfDay,
        destination: destinationFromForm(),
        keepStateCopies: values.keepStateCopies ?? EMPTY_FORM.keepStateCopies ?? 14,
        keepLogDays: values.keepLogDays ?? EMPTY_FORM.keepLogDays ?? 30,
        restoreCheck: values.restoreCheck,
        logRetentionDays: values.removeOldLogs ? Math.max(7, values.logRetentionDays ?? 90) : null,
      });
      notify.success('Backup settings saved');
      await queryClient.invalidateQueries({ queryKey: ['backups'] });
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Could not save the settings');
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
    setStarting(true);
    try {
      const result = await runBackupNow();
      if (result.started) notify.success('Backup started. Refresh in a few minutes to see how it went.');
      else notify.info(result.message);
      await queryClient.invalidateQueries({ queryKey: ['backups'] });
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Could not start a backup');
    } finally {
      setStarting(false);
    }
  };

  const act = async (work: () => Promise<string>) => {
    setBusy(true);
    try {
      notify.success(await work());
      await queryClient.invalidateQueries({ queryKey: ['backups'] });
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'That did not work');
    } finally {
      setBusy(false);
    }
  };
  const handleRestore = (live: boolean) =>
    act(async () => {
      const result = await restoreBackup({ live });
      return result.started ? 'Restore started. Refresh in a few minutes to see how it went.' : result.message;
    });
  const handlePreviewCleanup = () =>
    act(async () => {
      const { preview } = await getLogCleanupPreview();
      setCleanupPreview(preview);
      return preview ? 'Checked' : 'Removing old logs is off';
    });
  const handleCleanup = () =>
    act(async () => {
      const { cleanup } = await runLogCleanup();
      setCleanupPreview(null);
      const total = Object.values(cleanup.deleted).reduce((a, b) => a + b, 0);
      return `Removed ${total.toLocaleString()} old log rows`;
    });

  const settings = data?.settings;
  const lastRestore: BackupRestore | undefined = data?.restores?.[0];
  const nextRun = data?.nextRunAt ? new Date(data.nextRunAt).toLocaleString() : null;

  return (
    <PageTemplate as="main" {...header}>
      {settings && !settings.enabled && (
        <Banner
          status="warning"
          title="Backups are off"
          description="Nothing is being backed up. Turn on automatic backups below and save."
        />
      )}
      {settings?.enabled && nextRun && (
        <Banner status="info" title={`Next backup: ${nextRun}`} description="Server time." />
      )}

      {settings?.enabled && (
        <Banner
          status={data?.alertOrgId ? 'info' : 'warning'}
          title={data?.alertOrgId ? 'You are alerted if a backup fails' : 'No one would be alerted if a backup fails'}
          description={
            data?.alertOrgId
              ? `A failed backup, or a copy that cannot be proven good, goes to the Alert Center and alert channels of organization ${data.alertOrgId}. Change it in Instance settings.`
              : 'No organization was found to send backup alerts to. Choose one in Instance settings.'
          }
        />
      )}

      <Stack gap={4}>
        <TitledCard title="When and where">
          {isLoading && <Text color="secondary">Loading backup settings</Text>}
          <Switch label="Back up automatically every day" value={form.enabled} onChange={(value) => patch({ enabled: value })} />
          <TextInput label="Time of day" placeholder="02:00" status={/^([01]\d|2[0-3]):[0-5]\d$/.test(form.timeOfDay) ? undefined : { type: 'error', message: 'Use 24-hour time, like 02:00' }} description="24-hour time on the server's clock." value={form.timeOfDay} onChange={(value) => patch({ timeOfDay: value })} />
          <Selector
            label="Keep backups in"
            value={form.place}
            options={(data?.destinationTypes ?? ['local']).map((value) => ({ value, label: PLACES[value] ?? value }))}
            onChange={(value) => patch({ place: value })}
          />
          <TextInput
            label="Folder"
            description="A full path. Backups kept on the same disk as the data do not protect against losing the machine; use another drive if you can."
            placeholder="/backups"
            value={form.folder}
            onChange={(value) => patch({ folder: value })}
          />
          <div>
            <AstryxButton label="Test this place" variant="secondary" isLoading={testing} onClick={() => void handleTest()} />
          </div>
          {testResult && (
            <Banner
              status={testResult.ok ? 'success' : 'error'}
              title={testResult.ok ? 'This place works' : 'This place does not work'}
              description={testResult.ok && testResult.freeBytes ? `${testResult.message}. ${size(testResult.freeBytes)} free.` : testResult.message}
            />
          )}
        </TitledCard>

        <TitledCard title="How long to keep them">
          <NumberInput label="Copies of settings and state to keep" description="One is made each day." min={1} max={365} value={form.keepStateCopies} onChange={(value) => patch({ keepStateCopies: value })} />
          <NumberInput label="Days of log copies to keep" description="Older logs are covered by the monthly full copy." min={1} max={3650} value={form.keepLogDays} onChange={(value) => patch({ keepLogDays: value })} />
          <Switch label="Check each backup by restoring it" description="Proves the copy can be read back. Takes a few extra minutes." value={form.restoreCheck} onChange={(value) => patch({ restoreCheck: value })} />
          <Switch label="Remove old logs" description="Only after a full backup of the logs has been saved and checked, so they can still be restored." value={form.removeOldLogs} onChange={(value) => patch({ removeOldLogs: value })} />
          {form.removeOldLogs && (
            <NumberInput label="Keep logs for this many days (7 or more)" min={7} max={3650} value={form.logRetentionDays} onChange={(value) => patch({ logRetentionDays: value })} />
          )}
          <div>
            <AstryxButton label="Save" variant="primary" isLoading={saving} onClick={() => void handleSave()} />
          </div>
        </TitledCard>

        {settings?.logRetentionDays ? (
          <TitledCard title="Old logs">
            <Text>Logs older than {settings.logRetentionDays} days are removed after each successful nightly backup.</Text>
            <div>
              <AstryxButton label="See what would be removed" variant="secondary" isLoading={busy} onClick={() => void handlePreviewCleanup()} />
            </div>
            {cleanupPreview && (
              <Banner
                status={cleanupPreview.total > 0 ? 'warning' : 'info'}
                title={`${cleanupPreview.total.toLocaleString()} log rows are older than ${cleanupPreview.days} days`}
                description={cleanupPreview.total > 0 ? 'They stay in the backups until those are replaced (about two months).' : 'Nothing to remove right now.'}
              />
            )}
            {cleanupPreview && cleanupPreview.total > 0 && (
              <div>
                <AstryxButton label="Remove them now" variant="secondary" onClick={() => setConfirm('cleanup')} />
              </div>
            )}
          </TitledCard>
        ) : null}

        <TitledCard title="Restore">
          <Text>
            {data?.restorePoints?.length
              ? `The newest backup set has ${data.restorePoints.length} files, ${size(data.restorePoints.reduce((sum, f) => sum + f.bytes, 0))} in all.`
              : 'There are no backups to restore yet.'}
          </Text>
          <Stack direction="horizontal" gap={2} wrap="wrap">
            <AstryxButton label="Restore into a preview copy" variant="secondary" isDisabled={!data?.restorePoints?.length} isLoading={busy} onClick={() => void handleRestore(false)} />
            <AstryxButton label="Add missing records to live data" variant="secondary" isDisabled={!data?.restorePoints?.length} onClick={() => setConfirm('live')} />
            <AstryxButton label="Remove the preview copy" variant="ghost" isLoading={busy} onClick={() => void act(async () => { await removeRestorePreview(); return 'Preview copy removed'; })} />
          </Stack>
          {lastRestore && (
            <Banner
              status={lastRestore.status === 'ok' ? 'success' : lastRestore.status === 'running' ? 'info' : 'error'}
              title={`${lastRestore.live ? 'Live restore' : 'Preview restore'}: ${lastRestore.status === 'ok' ? 'finished' : lastRestore.status === 'running' ? 'running' : 'failed'}`}
              description={lastRestore.error ?? new Date(lastRestore.startedAt).toLocaleString()}
            />
          )}
        </TitledCard>

        <TitledCard
          title="Recent backups"
          actions={
            <Stack direction="horizontal" gap={2}>
              <AstryxButton label="Refresh" variant="ghost" isLoading={isFetching} onClick={() => void refetch()} />
              <AstryxButton label="Back up now" variant="secondary" isLoading={starting || Boolean(data?.running)} onClick={() => void handleRunNow()} />
            </Stack>
          }
        >
          <RowTable<BackupRun>
            label="Recent backups"
            rowKey={(run) => run._id}
            rows={data?.runs ?? []}
            emptyText="No backups yet"
            columns={[
              { key: 'started', header: 'Started', render: (run) => <Text>{new Date(run.startedAt).toLocaleString()}</Text> },
              { key: 'result', header: 'Result', width: '9rem', render: (run) => resultBadge(run) },
              { key: 'size', header: 'Size', width: '6rem', render: (run) => <Text>{run.items.length ? size(run.items.reduce((sum, item) => sum + item.bytes, 0)) : ''}</Text> },
              { key: 'check', header: 'Restore check', render: (run) => <Text>{checkText(run)}</Text> },
              { key: 'how', header: 'How', width: '7rem', render: (run) => <Text>{run.trigger === 'manual' ? 'By hand' : 'Automatic'}</Text> },
            ]}
          />
        </TitledCard>
      </Stack>

      <ConfirmDialog
        isOpen={confirm === 'cleanup'}
        onClose={() => setConfirm(null)}
        title={`Remove ${(cleanupPreview?.total ?? 0).toLocaleString()} log rows now?`}
        description="They can be restored from the backups until those are replaced."
        actionLabel="Remove"
        onConfirm={() => { setConfirm(null); void handleCleanup(); }}
      />
      <ConfirmDialog
        isOpen={confirm === 'live'}
        onClose={() => setConfirm(null)}
        title="Add missing records back into live data?"
        description="Records that exist now are left exactly as they are. Only what is missing is added back."
        actionLabel="Add them back"
        onConfirm={() => { setConfirm(null); void handleRestore(true); }}
      />
    </PageTemplate>
  );
};
