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
import { App, Card, Form, Table } from '@/components/common/LegacyAntdControls';
import { Input, InputNumber, Select, Switch } from '@/components/common/LegacyAntdControls';
import { PageHeader } from '../../components/common';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { useAuth } from '../../app/auth-context';
import {
  getBackups,
  runBackupNow,
  testBackupDestination,
  updateBackupSettings,
  type BackupRun,
  type BackupSettings,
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
  const [form] = Form.useForm<BackupSettings & { place: string; folder: string }>();
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [starting, setStarting] = useState(false);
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

  const settings = data?.settings;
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
          <AstryxButton label="Save" variant="primary" isLoading={saving} onClick={() => void handleSave()} />
        </Form>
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
