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
import { App, Card, Form, Popconfirm, Table } from '@/components/common/LegacyAntdControls';
import { Input, InputNumber, Select, Switch } from '@/components/common/LegacyAntdControls';
import { PageHeader } from '../../components/common';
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
  type BackupSettings,
  type LogCleanupPreview,
} from '../../services/api';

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
  const { message: messageApi } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<BackupSettings & { place: string; folder: string; removeOldLogs: boolean }>();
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
    form.setFieldsValue({
      enabled: data.settings.enabled,
      timeOfDay: data.settings.timeOfDay,
      place: data.settings.destination.type,
      folder: data.settings.destination.path,
      keepStateCopies: data.settings.keepStateCopies,
      keepLogDays: data.settings.keepLogDays,
      restoreCheck: data.settings.restoreCheck,
      removeOldLogs: data.settings.logRetentionDays !== null,
      logRetentionDays: data.settings.logRetentionDays ?? 90,
    });
  }, [data, form]);

  const header = (
    <PageHeader
      title="Backups"
      description="Back up settings and logs every day, to a place you choose."
      breadcrumb={[{ label: 'Settings', path: '/settings' }, { label: 'Backups' }]}
      compact
    />
  );

  if (!isSuperAdmin) {
    return (
      <PageTemplate as="main" header={header}>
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
      <PageTemplate as="main" header={header}>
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
    const values = form.getFieldsValue();
    return { type: values.place, path: values.folder };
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
    const values = form.getFieldsValue();
    setSaving(true);
    try {
      await updateBackupSettings({
        enabled: values.enabled,
        timeOfDay: values.timeOfDay,
        destination: destinationFromForm(),
        keepStateCopies: values.keepStateCopies,
        keepLogDays: values.keepLogDays,
        restoreCheck: values.restoreCheck,
        logRetentionDays: values.removeOldLogs ? values.logRetentionDays : null,
      });
      messageApi.success('Backup settings saved');
      await queryClient.invalidateQueries({ queryKey: ['backups'] });
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'Could not save the settings');
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
    setStarting(true);
    try {
      const result = await runBackupNow();
      if (result.started) messageApi.success('Backup started. Refresh in a few minutes to see how it went.');
      else messageApi.info(result.message);
      await queryClient.invalidateQueries({ queryKey: ['backups'] });
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'Could not start a backup');
    } finally {
      setStarting(false);
    }
  };

  const act = async (work: () => Promise<string>) => {
    setBusy(true);
    try {
      messageApi.success(await work());
      await queryClient.invalidateQueries({ queryKey: ['backups'] });
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'That did not work');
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
    <PageTemplate as="main" header={header}>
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

      <Card title="When and where" loading={isLoading} className="console-margin-top-3">
        <Form form={form} layout="vertical" size="middle">
          <Form.Item name="enabled" label="Back up automatically every day" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="timeOfDay" label="Time of day" extra="Uses the server's clock.">
            <Input type="time" />
          </Form.Item>
          <Form.Item name="place" label="Keep backups in">
            <Select
              options={(data?.destinationTypes ?? ['local']).map((value) => ({ value, label: PLACES[value] ?? value }))}
            />
          </Form.Item>
          <Form.Item
            name="folder"
            label="Folder"
            extra="A full path. Backups kept on the same disk as the data do not protect against losing the machine; use another drive if you can."
          >
            <Input placeholder="/backups" />
          </Form.Item>
          <AstryxButton label="Test this place" variant="secondary" isLoading={testing} onClick={() => void handleTest()} />
          {testResult && (
            <Banner
              status={testResult.ok ? 'success' : 'error'}
              title={testResult.ok ? 'This place works' : 'This place does not work'}
              description={testResult.ok && testResult.freeBytes ? `${testResult.message}. ${size(testResult.freeBytes)} free.` : testResult.message}
            />
          )}
        </Form>
      </Card>

      <Card title="How long to keep them" className="console-margin-top-3">
        <Form form={form} layout="vertical" size="middle">
          <Form.Item name="keepStateCopies" label="Copies of settings and state to keep" extra="One is made each day.">
            <InputNumber min={1} max={365} />
          </Form.Item>
          <Form.Item name="keepLogDays" label="Days of log copies to keep" extra="Older logs are covered by the monthly full copy.">
            <InputNumber min={1} max={3650} />
          </Form.Item>
          <Form.Item name="restoreCheck" label="Check each backup by restoring it" valuePropName="checked" extra="Proves the copy can be read back. Takes a few extra minutes.">
            <Switch />
          </Form.Item>
          <Form.Item name="removeOldLogs" label="Remove old logs" valuePropName="checked" extra="Only after a full backup of the logs has been saved and checked, so they can still be restored.">
            <Switch />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(a, b) => a.removeOldLogs !== b.removeOldLogs}>
            {({ getFieldValue }) =>
              getFieldValue('removeOldLogs') ? (
                <Form.Item name="logRetentionDays" label="Keep logs for this many days (7 or more)">
                  <InputNumber min={7} max={3650} />
                </Form.Item>
              ) : null
            }
          </Form.Item>
          <AstryxButton label="Save" variant="primary" isLoading={saving} onClick={() => void handleSave()} />
        </Form>
      </Card>

      {settings?.logRetentionDays ? (
        <Card title="Old logs" className="console-margin-top-3">
          <Text>
            Logs older than {settings.logRetentionDays} days are removed after each successful nightly backup.
          </Text>
          <AstryxButton label="See what would be removed" variant="secondary" isLoading={busy} onClick={() => void handlePreviewCleanup()} />
          {cleanupPreview && (
            <Banner
              status={cleanupPreview.total > 0 ? 'warning' : 'info'}
              title={`${cleanupPreview.total.toLocaleString()} log rows are older than ${cleanupPreview.days} days`}
              description={
                cleanupPreview.total > 0
                  ? 'They stay in the backups until those are replaced (about two months).'
                  : 'Nothing to remove right now.'
              }
            />
          )}
          {cleanupPreview && cleanupPreview.total > 0 && (
            <Popconfirm
              title={`Remove ${cleanupPreview.total.toLocaleString()} log rows now?`}
              description="They can be restored from the backups until those are replaced."
              okText="Remove"
              onConfirm={() => void handleCleanup()}
            >
              <AstryxButton label="Remove them now" variant="secondary" />
            </Popconfirm>
          )}
        </Card>
      ) : null}

      <Card title="Restore" className="console-margin-top-3">
        <Text>
          {data?.restorePoints?.length
            ? `The newest backup set has ${data.restorePoints.length} files, ${size(data.restorePoints.reduce((sum, f) => sum + f.bytes, 0))} in all.`
            : 'There are no backups to restore yet.'}
        </Text>
        <AstryxButton
          label="Restore into a preview copy"
          variant="secondary"
          isDisabled={!data?.restorePoints?.length}
          isLoading={busy}
          onClick={() => void handleRestore(false)}
        />
        <Popconfirm
          title="Add missing records back into live data?"
          description="Records that exist now are left exactly as they are. Only what is missing is added back."
          okText="Add them back"
          onConfirm={() => void handleRestore(true)}
        >
          <AstryxButton label="Add missing records to live data" variant="secondary" isDisabled={!data?.restorePoints?.length} />
        </Popconfirm>
        <AstryxButton label="Remove the preview copy" variant="ghost" isLoading={busy} onClick={() => void act(async () => { await removeRestorePreview(); return 'Preview copy removed'; })} />
        {lastRestore && (
          <Banner
            status={lastRestore.status === 'ok' ? 'success' : lastRestore.status === 'running' ? 'info' : 'error'}
            title={`${lastRestore.live ? 'Live restore' : 'Preview restore'}: ${lastRestore.status === 'ok' ? 'finished' : lastRestore.status === 'running' ? 'running' : 'failed'}`}
            description={lastRestore.error ?? new Date(lastRestore.startedAt).toLocaleString()}
          />
        )}
      </Card>

      <Card
        title="Recent backups"
        className="console-margin-top-3"
        extra={
          <>
            <AstryxButton label="Refresh" variant="ghost" isLoading={isFetching} onClick={() => void refetch()} />
            <AstryxButton label="Back up now" variant="secondary" isLoading={starting || Boolean(data?.running)} onClick={() => void handleRunNow()} />
          </>
        }
      >
        <Table<BackupRun>
          size="small"
          rowKey="_id"
          pagination={false}
          dataSource={data?.runs ?? []}
          locale={{ emptyText: 'No backups yet' }}
          columns={[
            { title: 'Started', dataIndex: 'startedAt', render: (value: string) => new Date(value).toLocaleString() },
            { title: 'Result', render: (_: unknown, run) => resultBadge(run) },
            { title: 'Size', render: (_: unknown, run) => (run.items.length ? size(run.items.reduce((sum, item) => sum + item.bytes, 0)) : '') },
            { title: 'Restore check', render: (_: unknown, run) => <Text>{checkText(run)}</Text> },
            { title: 'How', dataIndex: 'trigger', render: (value: string) => (value === 'manual' ? 'By hand' : 'Automatic') },
          ]}
        />
      </Card>
    </PageTemplate>
  );
};
