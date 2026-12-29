/**
 * MySQL Shared Pool Settings Route
 * /settings/mysql-pool
 *
 * Lets SUPER_ADMIN / ADMIN change the MySQL connection that organizations share.
 * The server tries new details first and keeps the old connection when they do not work.
 */

import { useState, useEffect, useCallback } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Heading } from '@astryxdesign/core/Heading';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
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

function TestResultPanel({ result, title }: { result: EventSourceTestResult; title: string }) {
  if (!result.success) {
    return (
      <Banner
        status="error"
        title={
          <Stack direction="horizontal" gap={2} align="center">
            <Text weight="semibold">{title}</Text>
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

/** The saved password can stay only while it would still go to the same server and user. */
export const keepsSavedPassword = (form: Pick<PoolForm, 'host' | 'port' | 'user'>, saved: MysqlPoolConfig | null) =>
  Boolean(saved?.host) && form.host.trim() === saved?.host && (form.port ?? 3306) === (saved?.port ?? 3306) && form.user.trim() === saved?.user;

const describe = (config: MysqlPoolConfig) => `${config.user} on ${config.host}:${config.port ?? 3306}, database ${config.database}`;

/** What must be filled in before a connection can be tried. */
export function validatePool(form: PoolForm, mayKeepPassword = false): PoolErrors {
  const errors: PoolErrors = {};
  if (!form.host.trim()) errors.host = 'Host is required';
  if (!form.user.trim()) errors.user = 'Username is required';
  if (!form.password && !mayKeepPassword) errors.password = 'Password is required';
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
  const [saveFailed, setSaveFailed] = useState(false);
  const [toSave, setToSave] = useState<MysqlPoolConfig | null>(null);

  const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';
  const set = <K extends keyof PoolForm>(key: K, value: PoolForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
    // An old test says nothing about details that changed since.
    setTestResult(null);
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

  const keepPassword = isConfigured && keepsSavedPassword(form, currentConfig);

  const validated = (): MysqlPoolConfig | null => {
    const found = validatePool(form, keepPassword);
    setErrors(found);
    return Object.keys(found).length ? null : toConfig(form);
  };

  const handleTest = async () => {
    const values = validated();
    if (!values) return;
    setTesting(true);
    setSaveFailed(false);
    setTestResult(null);
    try {
      setTestResult(await testAdminMysqlPool(values));
    } catch (err: any) {
      setTestResult({ success: false, error: err?.message || 'The test could not run. Try again.' });
    } finally {
      setTesting(false);
    }
  };

  const askSave = () => {
    const values = validated();
    if (values) setToSave(values);
  };

  const handleSave = async () => {
    if (!toSave) return;
    setSaving(true);
    setTestResult(null);
    try {
      await updateAdminMysqlPool(toSave);
      notify.success('Saved. All organizations now use the new connection.');
      await loadConfig();
    } catch (err: any) {
      // Keep the reason on the page: it is long, and the person needs it while correcting the details.
      setSaveFailed(true);
      setTestResult({ success: false, error: err?.message || 'Could not reach the gateway. Refresh the page to see which connection is in use.' });
    } finally {
      setSaving(false);
      setToSave(null);
    }
  };

  if (!isAdmin) {
    return (
      <PageTemplate
        title="Shared MySQL connection"
        compact
      >
        <StatePanel
          glyph="searching"
          tone="neutral"
          title="Access restricted"
          description="Only a platform administrator can change the shared MySQL connection."
        />
      </PageTemplate>
    );
  }

  if (loadError) {
    return (
      <PageTemplate
        className="mysql-pool-settings-template"
        contentClassName="mysql-pool-settings-template__content"
        title="Shared MySQL connection"
        compact
      >
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Could not load the shared connection"
          description="Nothing was changed."
          actions={<Button label="Try again" variant="secondary" isLoading={loading} onClick={() => void loadConfig()} />}
        />
      </PageTemplate>
    );
  }

  return (
    <PageTemplate
      className="mysql-pool-settings-template"
      contentClassName="mysql-pool-settings-template__content"
      title="Shared MySQL connection"
      description="One database connection for all organizations whose event source uses the shared connection."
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
              <Heading level={3} accessibilityLevel={2}>Connection details</Heading>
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
                <TextInput label="Password" type="password" value={form.password} placeholder={keepPassword ? 'Saved' : undefined} autoComplete="new-password" isRequired={!keepPassword}
                  description={!isConfigured ? undefined : keepPassword ? 'Leave blank to keep the saved password.' : 'Enter the password for this host, port and username.'}
                  status={errors.password ? { type: 'error', message: errors.password } : undefined}
                  onChange={(value) => set('password', value)} />
              </FieldGrid>
              <TextInput label="Database" value={form.database} placeholder="my_database" isRequired
                status={errors.database ? { type: 'error', message: errors.database } : undefined}
                onChange={(value) => set('database', value)} />

              <Collapsible defaultIsOpen={false} trigger={<Text weight="semibold">Advanced</Text>}>
                <Stack paddingBlockStart={3}>
                  <FieldGrid minWidth={260}>
                    <NumberInput label="Most connections" value={form.connectionLimit} min={1} max={20} placeholder="10" isOptional
                      description="How many connections may be open at once, from 1 to 20."
                      onChange={(value) => set('connectionLimit', value)} />
                    <NumberInput label="Most waiting requests" value={form.queueLimit} min={0} max={200} placeholder="0" isOptional
                      description="How many requests may wait for a free connection. More than this are refused. 0 means no limit."
                      onChange={(value) => set('queueLimit', value)} />
                  </FieldGrid>
                </Stack>
              </Collapsible>

              <Stack direction="horizontal" gap={2} wrap="wrap">
                <Button label="Save" variant="primary" isLoading={saving} onClick={askSave} />
                <Button label="Test connection" variant="secondary" isLoading={testing} onClick={() => void handleTest()} />
              </Stack>
              {testResult && <TestResultPanel result={testResult} title={saveFailed ? 'Not saved' : 'Connection failed'} />}
            </Stack>
          )}
        </Card>
      </Stack>

      <ConfirmDialog
        isOpen={Boolean(toSave)}
        onClose={() => setToSave(null)}
        title="Change the connection for all organizations?"
        description={toSave ? `${isConfigured && currentConfig ? `Now: ${describe(currentConfig)}. ` : ''}New: ${describe(toSave)}. Every organization that uses the shared connection switches at once. The new details are tested first; if they do not work, nothing changes.` : ''}
        actionLabel="Test and save"
        isBusy={saving}
        onConfirm={handleSave}
      />
    </PageTemplate>
  );
};
