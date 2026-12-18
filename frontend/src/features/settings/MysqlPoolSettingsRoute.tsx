/**
 * MySQL Shared Pool Settings Route
 * /settings/mysql-pool
 *
 * Lets SUPER_ADMIN / ADMIN configure the shared MySQL connection pool at runtime.
 * Credentials are stored in MongoDB system_config and auto-applied on server restart.
 */

import { useState, useEffect, useCallback } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { FieldGrid } from '../../components/common/FieldGrid';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { useNotify } from '../../hooks/useNotify';
import {
  getAdminMysqlPool,
  updateAdminMysqlPool,
  testAdminMysqlPool,
  type MysqlPoolConfig,
  type EventSourceTestResult,
} from '../../services/api';
import { useAuth } from '../../app/auth-context';

function TestResultPanel({ result }: { result: EventSourceTestResult }) {
  if (!result.success) {
    return (
      <Banner
        status="error"
        title={
          <Stack direction="horizontal" gap={2} align="center">
            <Text weight="semibold">Connection failed</Text>
            {result.code && <Text type="code">{result.code}</Text>}
          </Stack>
        }
        description={
          <Stack gap={1}>
            <Text>{result.error}</Text>
            {result.hint && <Text color="secondary">{result.hint}</Text>}
          </Stack>
        }
      />
    );
  }

  return (
    <Banner
      status="success"
      title={<Text weight="semibold">Connection successful</Text>}
      description={result.message}
    />
  );
}

interface PoolForm {
  host: string;
  port: number | null;
  user: string;
  password: string;
  database: string;
  connectionLimit: number | null;
  queueLimit: number | null;
}
type PoolErrors = Partial<Record<'host' | 'user' | 'password' | 'database', string>>;

const EMPTY_FORM: PoolForm = { host: '', port: 3306, user: '', password: '', database: '', connectionLimit: null, queueLimit: null };

/** What must be filled in before a connection can be tried. */
export function validatePool(form: PoolForm): PoolErrors {
  const errors: PoolErrors = {};
  if (!form.host.trim()) errors.host = 'Host is required';
  if (!form.user.trim()) errors.user = 'Username is required';
  if (!form.password) errors.password = 'Password is required';
  if (!form.database.trim()) errors.database = 'Database name is required';
  return errors;
}

const toConfig = (form: PoolForm): MysqlPoolConfig => ({
  host: form.host.trim(),
  user: form.user.trim(),
  password: form.password,
  database: form.database.trim(),
  ...(form.port ? { port: form.port } : {}),
  ...(form.connectionLimit ? { connectionLimit: form.connectionLimit } : {}),
  ...(form.queueLimit !== null ? { queueLimit: form.queueLimit } : {}),
});

export const MysqlPoolSettingsRoute = () => {
  const { user } = useAuth();
  const notify = useNotify();

  const [form, setForm] = useState<PoolForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<PoolErrors>({});
  const [isConfigured, setIsConfigured] = useState(false);
  const [currentConfig, setCurrentConfig] = useState<MysqlPoolConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<EventSourceTestResult | null>(null);

  const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';
  const set = <K extends keyof PoolForm>(key: K, value: PoolForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const data = await getAdminMysqlPool();
      setIsConfigured(data.isConfigured);
      setCurrentConfig(data.config);
      if (data.isConfigured && data.config?.host) {
        // The password is never pre-filled.
        setForm({
          ...EMPTY_FORM,
          host: data.config.host,
          port: data.config.port ?? 3306,
          user: data.config.user,
          database: data.config.database,
          connectionLimit: data.config.connectionLimit ?? null,
          queueLimit: data.config.queueLimit ?? null,
        });
      } else {
        setForm(EMPTY_FORM);
      }
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    void loadConfig();
  }, [isAdmin, loadConfig]);

  const validated = (): MysqlPoolConfig | null => {
    const found = validatePool(form);
    setErrors(found);
    return Object.keys(found).length ? null : toConfig(form);
  };

  const handleTest = async () => {
    const values = validated();
    if (!values) return;
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await testAdminMysqlPool(values));
    } catch (err: any) {
      setTestResult({ success: false, error: err?.message, code: 'REQUEST_FAILED' });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    const values = validated();
    if (!values) return;
    setSaving(true);
    try {
      const result = await updateAdminMysqlPool(values);
      if (result.success) {
        notify.success(result.message || 'MySQL pool configuration saved.');
        setIsConfigured(true);
        const data = await getAdminMysqlPool();
        setCurrentConfig(data.config);
        setTestResult(null);
      } else {
        notify.error('Failed to configure MySQL pool.');
      }
    } catch (err: any) {
      notify.error(err?.message || 'Failed to save configuration.');
    } finally {
      setSaving(false);
    }
  };

  if (!isAdmin) {
    return (
      <PageTemplate
        as="main"
        title="MySQL Shared Pool"
        breadcrumb={[{ label: 'Settings', path: '/settings' }, { label: 'MySQL Shared Pool' }]}
        compact
      >
        <StatePanel
          glyph="searching"
          tone="neutral"
          title="Access restricted"
          description="You need a platform administrator role to manage the MySQL shared pool."
        />
      </PageTemplate>
    );
  }

  if (loadError) {
    return (
      <PageTemplate
        as="main"
        className="mysql-pool-settings-template"
        contentClassName="mysql-pool-settings-template__content"
        title="MySQL Shared Pool"
        breadcrumb={[{ label: 'Settings', path: '/settings' }, { label: 'MySQL Shared Pool' }]}
        compact
      >
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Could not load shared pool settings"
          description="No settings were changed."
          actions={<Button label="Retry" variant="secondary" isLoading={loading} onClick={() => void loadConfig()} />}
        />
      </PageTemplate>
    );
  }

  return (
    <PageTemplate
      as="main"
      className="mysql-pool-settings-template"
      contentClassName="mysql-pool-settings-template__content"
      title="MySQL Shared Pool"
      description="Configure the server-wide MySQL connection pool used by orgs with 'Use shared pool' enabled."
      breadcrumb={[{ label: 'Settings', path: '/settings' }, { label: 'MySQL Shared Pool' }]}
      compact
      actions={
        isConfigured ? (
          <StatusBadge label="Configured" variant="success" size="small" showIcon={false} />
        ) : (
          <StatusBadge label="Not configured" variant="neutral" size="small" showIcon={false} />
        )
      }
    >
      <Stack gap={4}>
        {isConfigured && currentConfig?.host && (
          <Card padding={3}>
            <Stack direction="horizontal" gap={4} wrap="wrap">
              <Stack direction="horizontal" gap={1}>
                <Text color="secondary">Host:</Text>
                <Text type="code">
                  {currentConfig.host}
                  {currentConfig.port ? `:${currentConfig.port}` : ''}
                </Text>
              </Stack>
              {currentConfig.user && (
                <Stack direction="horizontal" gap={1}>
                  <Text color="secondary">User:</Text>
                  <Text type="code">{currentConfig.user}</Text>
                </Stack>
              )}
              {currentConfig.database && (
                <Stack direction="horizontal" gap={1}>
                  <Text color="secondary">Database:</Text>
                  <Text type="code">{currentConfig.database}</Text>
                </Stack>
              )}
              <Stack direction="horizontal" gap={1}>
                <Text color="secondary">Password:</Text>
                <Text type="code">****</Text>
              </Stack>
            </Stack>
          </Card>
        )}

        <Card padding={4}>
          {loading ? (
            <Text color="secondary" role="status">Loading settings…</Text>
          ) : (
            <Stack gap={4}>
              <Heading level={3}>Connection credentials</Heading>
              <FieldGrid minWidth={260}>
                <TextInput label="Host" value={form.host} placeholder="mysql.example.com" isRequired
                  status={errors.host ? { type: 'error', message: errors.host } : undefined}
                  onChange={(value) => set('host', value)} />
                <NumberInput label="Port" value={form.port} min={1} max={65535} placeholder="3306" isOptional
                  onChange={(value) => set('port', value)} />
              </FieldGrid>
              <FieldGrid minWidth={260}>
                <TextInput label="Username" value={form.user} placeholder="db_user" autoComplete="username" isRequired
                  status={errors.user ? { type: 'error', message: errors.user } : undefined}
                  onChange={(value) => set('user', value)} />
                <TextInput label="Password" type="password" value={form.password} placeholder="••••••••" autoComplete="new-password" isRequired
                  description={isConfigured ? 'The saved password is never shown. Enter it again to test or save.' : undefined}
                  status={errors.password ? { type: 'error', message: errors.password } : undefined}
                  onChange={(value) => set('password', value)} />
              </FieldGrid>
              <TextInput label="Database" value={form.database} placeholder="my_database" isRequired
                status={errors.database ? { type: 'error', message: errors.database } : undefined}
                onChange={(value) => set('database', value)} />

              <Divider label="Advanced (optional)" />
              <FieldGrid minWidth={260}>
                <NumberInput label="Connection limit" value={form.connectionLimit} min={1} max={20} placeholder="10" isOptional
                  description="Most simultaneous connections in the pool, from 1 to 20."
                  onChange={(value) => set('connectionLimit', value)} />
                <NumberInput label="Queue limit" value={form.queueLimit} min={0} max={200} placeholder="0" isOptional
                  description="Most connection requests that may wait before new ones are rejected. 0 means no limit."
                  onChange={(value) => set('queueLimit', value)} />
              </FieldGrid>

              <Divider />
              <Stack direction="horizontal" gap={2} wrap="wrap">
                <Button label="Test connection" variant="secondary" isLoading={testing} onClick={() => void handleTest()} />
                <Button label="Save and apply" variant="primary" isLoading={saving} onClick={() => void handleSave()} />
              </Stack>
              {testResult && <TestResultPanel result={testResult} />}
            </Stack>
          )}
        </Card>
      </Stack>
    </PageTemplate>
  );
};
