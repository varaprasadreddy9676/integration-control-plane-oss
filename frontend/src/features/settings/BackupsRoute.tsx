/**
 * Backups
 * /settings/backups
 *
 * Super admins see whether backups are working, choose where they are kept, and can back up now.
 * What few people need (how long to keep copies, old logs, restoring) is folded away.
 * The server does the work (see docs/guides/BACKUPS.md); this screen only holds the settings.
 */

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banner } from '@astryxdesign/core/Banner';
import { Text } from '@astryxdesign/core/Text';
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { Collapsible } from '@astryxdesign/core/Collapsible';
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
  type BackupDestination,
  type BackupRestore,
  type BackupRun,
  type LogCleanupPreview,
} from '../../services/api';
import { formatDateTime } from '../../utils/format';

type Place = 's3' | 'azure' | 's3-compatible' | 'local';

export interface BackupForm {
  enabled: boolean;
  timeOfDay: string;
  place: Place;
  folder: string;
  bucket: string;
  region: string;
  prefix: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  account: string;
  container: string;
  accountKey: string;
  keepStateCopies: number | null;
  keepLogDays: number | null;
  restoreCheck: boolean;
  removeOldLogs: boolean;
  logRetentionDays: number | null;
}

const EMPTY_FORM: BackupForm = {
  enabled: false, timeOfDay: '02:00', place: 'local', folder: '/backups',
  bucket: '', region: '', prefix: '', endpoint: '', accessKeyId: '', secretAccessKey: '', account: '', container: '', accountKey: '',
  keepStateCopies: 14, keepLogDays: 30, restoreCheck: true, removeOldLogs: false, logRetentionDays: 90,
};

const PLACES: { value: Place; label: string }[] = [
  { value: 's3', label: 'Amazon S3' },
  { value: 'azure', label: 'Azure Blob Storage' },
  { value: 's3-compatible', label: 'Other S3-compatible storage (Cloudflare R2, Wasabi, MinIO, DigitalOcean Spaces)' },
  { value: 'local', label: 'This server only' },
];

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Says what a time on the server's clock is for the person reading it, when the two clocks differ. */
export function describeServerTime(time: string, serverOffset: number | undefined, localOffset = -new Date().getTimezoneOffset()): string {
  const base = "24-hour time on the server's clock.";
  if (serverOffset === undefined || serverOffset === localOffset || !TIME.test(time)) return base;
  const [hours, minutes] = time.split(':').map(Number);
  const local = (hours * 60 + minutes - serverOffset + localOffset + 2880) % 1440;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${base} That is ${pad(Math.floor(local / 60))}:${pad(local % 60)} your time.`;
}
const RECENT = 5;

function placeOf(destination: BackupDestination): Place {
  if (destination.type === 'azure') return 'azure';
  if (destination.type !== 's3') return 'local';
  return destination.endpoint ? 's3-compatible' : 's3';
}

function describePlace(destination: BackupDestination): string {
  const folder = destination.prefix ? `, folder ${destination.prefix}` : '';
  if (destination.type === 'azure') return `Azure Blob Storage, account ${destination.account}, container ${destination.container}${folder}`;
  if (destination.type !== 's3') return `This server only (${destination.path ?? ''})`;
  return `${destination.endpoint ? 'S3-compatible storage' : 'Amazon S3'}, bucket ${destination.bucket}${folder}`;
}

function destinationOf(form: BackupForm): BackupDestination {
  if (form.place === 'local') return { type: 'local', path: form.folder };
  if (form.place === 'azure') {
    return {
      type: 'azure',
      account: form.account,
      container: form.container,
      prefix: form.prefix,
      endpoint: form.endpoint || null,
      ...(form.accountKey ? { accountKey: form.accountKey } : {}),
    };
  }
  return {
    type: 's3',
    bucket: form.bucket,
    region: form.region,
    prefix: form.prefix,
    endpoint: form.place === 's3-compatible' ? form.endpoint : null,
    accessKeyId: form.accessKeyId,
    ...(form.secretAccessKey ? { secretAccessKey: form.secretAccessKey } : {}),
  };
}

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
  // An old test result says nothing about a place that has been changed since.
  const patchPlace = (change: Partial<BackupForm>) => { setTestResult(null); patch(change); };
  const [showAllRuns, setShowAllRuns] = useState(false);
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
    const { destination } = data.settings;
    setForm({
      ...EMPTY_FORM,
      enabled: data.settings.enabled,
      timeOfDay: data.settings.timeOfDay,
      place: placeOf(destination),
      folder: destination.path ?? EMPTY_FORM.folder,
      bucket: destination.bucket ?? '',
      region: destination.region ?? '',
      prefix: destination.prefix ?? '',
      endpoint: destination.endpoint ?? '',
      accessKeyId: destination.accessKeyId ?? '',
      account: destination.account ?? '',
      container: destination.container ?? '',
      keepStateCopies: data.settings.keepStateCopies,
      keepLogDays: data.settings.keepLogDays,
      restoreCheck: data.settings.restoreCheck,
      removeOldLogs: data.settings.logRetentionDays !== null,
      logRetentionDays: data.settings.logRetentionDays ?? 90,
    });
  }, [data]);

  const header = {
    title: 'Backups',
    description: 'A copy of your settings, integrations and logs, made every night.',
    compact: true,
  };

  if (!isSuperAdmin) {
    return (
      <PageTemplate {...header}>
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
      <PageTemplate {...header}>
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

  const testPlace = async () => {
    let result: { ok: boolean; message: string; freeBytes?: number };
    try {
      result = await testBackupDestination(destinationOf(form));
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : 'The test could not run' };
    }
    setTestResult(result);
    return result.ok;
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    await testPlace();
    setTesting(false);
  };

  const placeChanged = () => {
    const saved = data?.settings.destination;
    if (!saved) return true;
    if (form.place !== placeOf(saved) || form.secretAccessKey || form.accountKey) return true;
    if (form.place === 'local') return form.folder !== (saved.path ?? '');
    if (form.place === 'azure') {
      return form.account !== saved.account || form.container !== saved.container || form.prefix !== (saved.prefix ?? '')
        || form.endpoint !== (saved.endpoint ?? '');
    }
    return form.bucket !== saved.bucket || form.region !== (saved.region ?? '') || form.prefix !== (saved.prefix ?? '')
      || form.endpoint !== (saved.endpoint ?? '') || form.accessKeyId !== (saved.accessKeyId ?? '');
  };

  const handleSave = async () => {
    if (!TIME.test(form.timeOfDay)) {
      notify.error('Use 24-hour time, like 02:00');
      return;
    }
    setSaving(true);
    try {
      // Never switch to a place that does not work: the next nightly backup would be the one to find out.
      if (placeChanged() && !(await testPlace())) {
        notify.error('Not saved: backups cannot be kept there yet');
        return;
      }
      await updateBackupSettings({
        enabled: form.enabled,
        timeOfDay: form.timeOfDay,
        destination: destinationOf(form),
        keepStateCopies: form.keepStateCopies ?? EMPTY_FORM.keepStateCopies ?? 14,
        keepLogDays: form.keepLogDays ?? EMPTY_FORM.keepLogDays ?? 30,
        restoreCheck: form.restoreCheck,
        logRetentionDays: form.removeOldLogs ? Math.max(7, form.logRetentionDays ?? 90) : null,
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
  const nextRun = data?.nextRunAt ? formatDateTime(data.nextRunAt) : null;
  const runs = data?.runs ?? [];
  const lastRun = runs.find((run) => run.status !== 'running' && run.status !== 'skipped');
  const lastRunBad = lastRun && lastRun.status !== 'ok';
  const onServerOnly = settings?.destination.type === 'local';
  const hasRestorePoints = Boolean(data?.restorePoints?.length);
  const savedSecret = Boolean(settings?.destination.hasSecretKey) && form.place === placeOf(settings?.destination ?? { type: 'local' })
    && (form.place === 'azure' ? form.account === settings?.destination.account : form.accessKeyId === settings?.destination.accessKeyId);

  return (
    <PageTemplate {...header}>
      <Stack gap={4}>
        {isLoading && <Text color="secondary">Loading backups</Text>}

        {settings && !settings.enabled && (
          <Banner status="warning" title="Backups are off" description="Nothing is being backed up. Turn on nightly backups below and save." />
        )}
        {settings?.enabled && lastRunBad && (
          <Banner status="error" title="The last backup had a problem" description={checkText(lastRun)} />
        )}
        {settings?.enabled && !lastRunBad && (
          <Banner
            status="success"
            title={lastRun ? 'Backups are working' : 'Backups are on'}
            description={`${lastRun ? `Last backup: ${formatDateTime(lastRun.startedAt)}. ` : ''}${nextRun ? `Next: ${nextRun}. ` : ''}Kept in: ${describePlace(settings.destination)}.`}
          />
        )}
        {settings?.enabled && onServerOnly && (
          <Banner
            status="warning"
            title="Your backups are only on this server"
            description="If the server is lost, the backups are lost with it. Choose Amazon S3, Azure or another storage below to keep them somewhere else."
          />
        )}
        {settings?.enabled && !data?.alertOrgId && (
          <Banner status="warning" title="No one would be alerted if a backup fails" description="No organization was found to send backup alerts to. Choose one in Instance settings." />
        )}
        {data?.destinationError && <Banner status="error" title="The backup storage cannot be read" description={data.destinationError} />}

        <TitledCard title="Backup settings">
          <Switch label="Back up every night" value={form.enabled} onChange={(value) => patch({ enabled: value })} />
          <TextInput label="Time" placeholder="02:00" status={TIME.test(form.timeOfDay) ? undefined : { type: 'error', message: 'Use 24-hour time, like 02:00' }} description={describeServerTime(form.timeOfDay, data?.serverUtcOffsetMinutes)} value={form.timeOfDay} onChange={(value) => patch({ timeOfDay: value })} />
          <Selector label="Where to keep backups" value={form.place} options={PLACES} onChange={(value) => patchPlace({ place: value as Place, endpoint: '' })} />

          {form.place === 'local' && (
            <TextInput label="Folder on the server" placeholder="/backups" value={form.folder} onChange={(value) => patchPlace({ folder: value })} />
          )}
          {form.place === 'azure' && (
            <>
              <TextInput label="Storage account name" description="Shown at the top of the storage account in the Azure portal." placeholder="mycompanybackups" value={form.account} onChange={(value) => patchPlace({ account: value })} />
              <TextInput label="Container name" description="Create the container first, and keep it private." placeholder="gateway-backups" value={form.container} onChange={(value) => patchPlace({ container: value })} />
              <TextInput label="Access key" type="password" description={savedSecret ? 'A key is saved. Leave this empty to keep it.' : 'In the Azure portal: Security + networking, Access keys. Stored encrypted and never shown again.'} value={form.accountKey} onChange={(value) => patchPlace({ accountKey: value })} />
              <TextInput label="Folder in the container (optional)" placeholder="integration-gateway" value={form.prefix} onChange={(value) => patchPlace({ prefix: value })} />
              <TextInput label="Storage address (optional)" description="Leave this empty, unless you use Azure Government, Azure in China or a private address." placeholder="https://mycompanybackups.blob.core.usgovcloudapi.net" value={form.endpoint} onChange={(value) => patchPlace({ endpoint: value })} />
            </>
          )}
          {(form.place === 's3' || form.place === 's3-compatible') && (
            <>
              {form.place === 's3-compatible' && (
                <TextInput label="Storage address" description="Your provider calls this the S3 endpoint." placeholder="https://storage.example.com" value={form.endpoint} onChange={(value) => patchPlace({ endpoint: value })} />
              )}
              <TextInput label="Bucket name" description="Create the bucket first, and keep it private." placeholder="my-company-backups" value={form.bucket} onChange={(value) => patchPlace({ bucket: value })} />
              <TextInput label={form.place === 's3' ? 'Region' : 'Region (optional)'} description={form.place === 's3' ? 'Shown next to the bucket in the AWS console.' : 'Only if your provider gives you one.'} placeholder="ap-south-1" value={form.region} onChange={(value) => patchPlace({ region: value })} />
              <TextInput label="Folder in the bucket (optional)" placeholder="integration-gateway" value={form.prefix} onChange={(value) => patchPlace({ prefix: value })} />
              <TextInput label="Access key ID" description={form.place === 's3' ? 'Leave both keys empty if this server already has an AWS role for the bucket.' : undefined} value={form.accessKeyId} onChange={(value) => patchPlace({ accessKeyId: value })} />
              <TextInput label="Secret access key" type="password" description={savedSecret ? 'A key is saved. Leave this empty to keep it.' : 'Stored encrypted. It is never shown again.'} value={form.secretAccessKey} onChange={(value) => patchPlace({ secretAccessKey: value })} />
              <Text type="supporting" color="secondary">The key must be allowed to list the bucket, and to read, write and delete files in it.</Text>
            </>
          )}
          {testResult && (
            <Banner
              status={testResult.ok ? 'success' : 'error'}
              title={testResult.ok ? 'Connection works' : 'Connection does not work'}
              description={testResult.ok && testResult.freeBytes ? `${testResult.message}. ${size(testResult.freeBytes)} free.` : testResult.message}
            />
          )}

          <Collapsible defaultIsOpen={false} trigger={<Text weight="semibold">How long to keep backups, and other options</Text>}>
            <Stack gap={3} paddingBlockStart={3}>
              <NumberInput label="Nightly copies to keep" description="Settings, integrations and everything except the big logs." min={1} max={365} value={form.keepStateCopies} onChange={(value) => patch({ keepStateCopies: value })} />
              <NumberInput label="Days of daily log copies to keep" description="Older logs are covered by the full copy made every month." min={1} max={3650} value={form.keepLogDays} onChange={(value) => patch({ keepLogDays: value })} />
              <Switch label="Check each backup by restoring it" description="Proves the copy can be read back. Takes a few extra minutes." value={form.restoreCheck} onChange={(value) => patch({ restoreCheck: value })} />
              <Switch label="Delete old logs from the live database" description="Only after a full backup of the logs has been saved and checked, so they can still be restored." value={form.removeOldLogs} onChange={(value) => patch({ removeOldLogs: value })} />
              {form.removeOldLogs && (
                <NumberInput label="Keep logs for this many days (7 or more)" min={7} max={3650} value={form.logRetentionDays} onChange={(value) => patch({ logRetentionDays: value })} />
              )}
              {settings?.logRetentionDays ? (
                <>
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
                </>
              ) : null}
            </Stack>
          </Collapsible>

          <Stack direction="horizontal" gap={2} wrap="wrap">
            <AstryxButton label="Save" variant="primary" isDisabled={!data} isLoading={saving} onClick={() => void handleSave()} />
            <AstryxButton label="Test connection" variant="secondary" isDisabled={!data} isLoading={testing} onClick={() => void handleTest()} />
          </Stack>
        </TitledCard>

        <TitledCard
          title="Recent backups"
          actions={
            <Stack direction="horizontal" gap={2}>
              <AstryxButton label="Refresh" variant="ghost" isLoading={isFetching} onClick={() => void refetch()} />
              <AstryxButton label="Back up now" variant="secondary" isDisabled={!data} isLoading={starting || Boolean(data?.running)} onClick={() => void handleRunNow()} />
            </Stack>
          }
        >
          <RowTable<BackupRun>
            label="Recent backups"
            rowKey={(run) => run._id}
            rows={showAllRuns ? runs : runs.slice(0, RECENT)}
            emptyText="No backups yet"
            columns={[
              { key: 'started', header: 'Started', render: (run) => <Text>{formatDateTime(run.startedAt)}</Text> },
              { key: 'result', header: 'Result', width: '9rem', render: (run) => resultBadge(run) },
              { key: 'size', header: 'Size', width: '6rem', render: (run) => <Text>{run.items.length ? size(run.items.reduce((sum, item) => sum + item.bytes, 0)) : ''}</Text> },
              { key: 'check', header: 'Restore check', render: (run) => <Text>{checkText(run)}</Text> },
              { key: 'how', header: 'How', width: '7rem', render: (run) => <Text>{run.trigger === 'manual' ? 'By hand' : 'Automatic'}</Text> },
            ]}
          />
          {runs.length > RECENT && !showAllRuns && (
            <div>
              <AstryxButton label={`Show all ${runs.length}`} variant="ghost" onClick={() => setShowAllRuns(true)} />
            </div>
          )}
        </TitledCard>

        <TitledCard title="Restore from a backup">
          <Text>
            {hasRestorePoints
              ? 'Use this if data was lost or deleted by mistake. It uses the newest backup and never changes or deletes what you have now.'
              : 'There are no backups to restore yet.'}
          </Text>
          {hasRestorePoints && (
            <Collapsible defaultIsOpen={false} trigger={<Text weight="semibold">Restore options</Text>}>
              <Stack gap={3} paddingBlockStart={3}>
                <Text weight="semibold">Bring back missing records</Text>
                <Text color="secondary">Adds back only the records that are missing from the live data.</Text>
                <div><AstryxButton label="Bring back missing records" variant="secondary" isLoading={busy} onClick={() => setConfirm('live')} /></div>
                <Text weight="semibold">Look at a backup first</Text>
                <Text color="secondary">Restores into a separate database, for someone with database access to inspect. The live data is not touched.</Text>
                <Stack direction="horizontal" gap={2} wrap="wrap">
                  <AstryxButton label="Make a separate copy" variant="secondary" isLoading={busy} onClick={() => void handleRestore(false)} />
                  <AstryxButton label="Delete the separate copy" variant="ghost" isLoading={busy} onClick={() => void act(async () => { await removeRestorePreview(); return 'Separate copy deleted'; })} />
                </Stack>
              </Stack>
            </Collapsible>
          )}
          {lastRestore && (
            <Banner
              status={lastRestore.status === 'ok' ? 'success' : lastRestore.status === 'running' ? 'info' : 'error'}
              title={`${lastRestore.live ? 'Bringing back missing records' : 'Separate copy'}: ${lastRestore.status === 'ok' ? 'finished' : lastRestore.status === 'running' ? 'running' : 'failed'}`}
              description={lastRestore.error ?? formatDateTime(lastRestore.startedAt)}
            />
          )}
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
