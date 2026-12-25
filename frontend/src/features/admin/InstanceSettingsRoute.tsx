import { PageTemplate } from '../../components/common/PageTemplate';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Layout, LayoutContent, LayoutPanel, VStack, HStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Badge } from '@astryxdesign/core/Badge';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Selector } from '@astryxdesign/core/Selector';
import { LoadingState } from '../../components/common/ConsoleStates';
import { StatePanel } from '../../components/common/StatePanel';
import { useIsMobile } from '../../hooks/use-mobile';
import { SignInProvidersSection } from './SignInProvidersSection';
import { useAuth } from '../../app/auth-context';
import {
  createInstanceBackup,
  getInstanceSettingHistory,
  getInstanceSettings,
  getInstanceVersion,
  previewInstanceBackup,
  resetInstanceSetting,
  restoreInstanceBackup,
  updateInstanceSetting,
  type InstanceSetting,
} from '../../services/api';
import { confirmAction } from '../../utils/confirm-action';

const pages = [
  { id: 'general', label: 'General', keys: ['frontendUrl', 'logLevel'] },
  { id: 'security', label: 'Security & access', keys: ['rateLimitEnabled', 'rateLimitMaxRequests', 'rateLimitWindowSeconds', 'corsAllowedOrigins', 'internalNetworkAllowlist'] },
  { id: 'sign-in', label: 'Sign-in', keys: [] },
  { id: 'email', label: 'Email', keys: ['smtpHost', 'smtpPort', 'smtpUser', 'smtpPassword'] },
  { id: 'retention', label: 'Data & retention', keys: ['errorLogRetentionDays'] },
  { id: 'performance', label: 'Performance limits', keys: ['memoryHeapThresholdMB', 'stagePoolSize', 'stageMemoryMb', 'realtimeEnabled', 'realtimeMaxConnections', 'realtimeMaxConnectionsPerOrg', 'traceTruncationChars', 'jsonBodyLimitMb', 'clickhouseEnabled', 'clickhouseUrl'] },
  { id: 'updates', label: 'Updates & version', keys: [] },
  { id: 'backup', label: 'Backup & restore', keys: [] },
];

export const InstanceSettingsRoute = () => {
  const isMobile = useIsMobile();
  const { section = 'general' } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [settings, setSettings] = useState<InstanceSetting[]>([]);
  const [load, setLoad] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [drafts, setDrafts] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [history, setHistory] = useState<Array<Record<string, unknown>>>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [version, setVersion] = useState<{ version: string; commit: string | null; latest: string | null; updateAvailable: boolean | null; updateCheck: string } | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [backupText, setBackupText] = useState('');
  const [backupOutput, setBackupOutput] = useState('');
  const [restoreReady, setRestoreReady] = useState(false);
  const [restoreSummary, setRestoreSummary] = useState<Record<string, unknown> | null>(null);
  const current = pages.find((page) => page.id === section) || pages[0];

  const loadSettings = async () => {
    const result = await getInstanceSettings();
    setSettings(result.settings);
    setDrafts(Object.fromEntries(result.settings.map((setting) => [setting.key, setting.value])));
  };

  useEffect(() => {
    if (user?.role !== 'SUPER_ADMIN') return;
    void loadSettings()
      .then(() => setLoad('ready'))
      .catch(() => setLoad('failed'));
  }, [user?.role]);

  useEffect(() => {
    if (section === 'updates') void getInstanceVersion().then(setVersion).catch(() => setVersion(null));
  }, [section]);

  const visible = useMemo(() => settings.filter((setting) => current.keys.includes(setting.key)), [settings, current]);
  if (user?.role !== 'SUPER_ADMIN') {
    return (
      <PageTemplate title="Instance settings" breadcrumb={[{ label: 'Administration' }]}>
        <Text>Instance settings are available to super admins only.</Text>
      </PageTemplate>
    );
  }

  const save = async (setting: InstanceSetting) => {
    setBusy(setting.key);
    try {
      let value = drafts[setting.key];
      if (setting.key === 'corsAllowedOrigins') {
        if (typeof value === 'string') value = value.split(',').map((item) => item.trim()).filter(Boolean);
        const before = Array.isArray(setting.value) ? setting.value : [];
        if ((value as string[]).some((origin) => !before.includes(origin)) && !(await confirmAction({ title: 'Add a CORS origin?', content: 'Browser requests with credentials from that website will be allowed to reach this API.', okText: 'Save' }))) return;
      }
      if (setting.key === 'rateLimitEnabled' && value === false && setting.value !== false && !(await confirmAction({ title: 'Turn off the global request cap?', content: 'This removes a broad per-IP safeguard across the API.', okText: 'Turn off', isDanger: true }))) return;
      if (setting.key === 'clickhouseEnabled' && value === true && setting.value !== true && !(await confirmAction({ title: 'Turn on ClickHouse?', content: 'After the backend restarts, log lists and searches are read from ClickHouse. Check that its endpoint and data are ready.', okText: 'Turn on' }))) return;
      if (setting.key === 'internalNetworkAllowlist' && typeof value === 'string') {
        if (!(await confirmAction({ title: 'Allow private network hosts?', content: 'Outbound integrations will be able to reach these internal services. Only add hosts you trust.', okText: 'Save', isDanger: true }))) return;
        value = value.split(',').map((item) => item.trim()).filter(Boolean);
      }
      await updateInstanceSetting(setting.key, value);
      await loadSettings();
      setFieldErrors((previous) => { const next = { ...previous }; delete next[setting.key]; return next; });
      setNotice(`${setting.label} saved.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The setting could not be saved.';
      setFieldErrors((previous) => ({ ...previous, [setting.key]: message }));
      setNotice('Check the highlighted setting and try again.');
    } finally { setBusy(null); }
  };

  const reset = async (setting: InstanceSetting) => {
    setBusy(setting.key);
    try { await resetInstanceSetting(setting.key); await loadSettings(); setNotice(`${setting.label} reset to default.`); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'The setting could not be reset.'); }
    finally { setBusy(null); }
  };

  const showHistory = async (setting: InstanceSetting) => {
    const result = await getInstanceSettingHistory(setting.key);
    setHistory(result.history);
    setHistoryOpen(true);
  };

  const exportBackup = async () => {
    setBusy('backup');
    try {
      const result = await createInstanceBackup(passphrase);
      const content = JSON.stringify(result, null, 2);
      setBackupOutput(content);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
      link.download = 'icp-instance-backup.json';
      link.click();
      URL.revokeObjectURL(link.href);
      setNotice('Encrypted backup downloaded.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Backup could not be created.'); }
    finally { setBusy(null); }
  };

  const importPreview = async () => {
    setBusy('restore');
    try {
      const result = await previewInstanceBackup(passphrase, JSON.parse(backupText));
      const summary = result.summary as Record<string, unknown>;
      setRestoreSummary(summary);
      setNotice(`Preview: ${JSON.stringify(summary)}`);
      setRestoreReady(true);
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Backup preview failed.'); }
    finally { setBusy(null); }
  };

  const restoreBackup = async () => {
    if (!(await confirmAction({ title: 'Restore this backup?', content: `Organizations and integration definitions with matching IDs will be overwritten across this instance, and credentials in the backup can affect live connections. Preview: ${JSON.stringify(restoreSummary)}`, okText: 'Restore', isDanger: true }))) return;
    setBusy('restore');
    try {
      const result = await restoreInstanceBackup(passphrase, JSON.parse(backupText));
      setNotice(JSON.stringify(result.summary));
      setRestoreReady(false);
      setRestoreSummary(null);
      await loadSettings();
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Restore failed.'); }
    finally { setBusy(null); }
  };

  return (
    <PageTemplate title="Instance settings" breadcrumb={[{ label: 'Administration' }]}
      description="Runtime configuration for this gateway instance.">
    <Layout
      height="fill"
      contentWidth={1440}
      start={isMobile ? undefined : <LayoutPanel hasDivider={false} width={240} padding={2}><VStack gap={1}>{pages.map((page) => <Button key={page.id} className="instance-settings-nav-item" label={page.label} variant={page.id === current.id ? 'primary' : 'ghost'} onClick={() => navigate(`/admin/instance/${page.id}`)} />)}</VStack></LayoutPanel>}
      content={<LayoutContent padding={isMobile ? 2 : 4}><VStack gap={4}>
        {/* Phones: a section picker instead of a side menu that would leave the settings a few letters wide. */}
        {isMobile && <Selector label="Section" options={pages.map((page) => ({ value: page.id, label: page.label }))} value={current.id} onChange={(next) => next && navigate(`/admin/instance/${next}`)} />}
        <Heading level={2}>{current.label}</Heading>
        {notice && <Text type="supporting">{notice}</Text>}
        {current.keys.length > 0 && load === 'loading' && <LoadingState />}
        {current.keys.length > 0 && load === 'failed' && <StatePanel size="compact" title="Could not load instance settings" description="Reload the page to try again." />}
        {current.keys.length > 0 && load === 'ready' && visible.length === 0 && <StatePanel size="compact" title="No settings in this section" />}
        {visible.map((setting) => {
          const value = drafts[setting.key];
          const isBool = setting.type === 'boolean';
          const displayValue = Array.isArray(value) ? value.join(', ') : value == null ? '' : String(value);
          return <VStack key={setting.key} gap={2}>
            <HStack vAlign="center" gap={2}><Heading level={3} accessibilityLevel={3}>{setting.label}</Heading><Badge label={setting.applies === 'restart' ? 'Restart required' : 'Applies live'} variant={setting.applies === 'restart' ? 'warning' : 'success'} /></HStack>
            {isBool ? <CheckboxInput label={setting.label} value={Boolean(value)} onChange={(next) => setDrafts((previous) => ({ ...previous, [setting.key]: next }))} /> : <TextInput label={setting.label} type={setting.type === 'secret' ? 'password' : setting.type === 'url' ? 'url' : 'text'} value={displayValue} onChange={(next) => { setDrafts((previous) => ({ ...previous, [setting.key]: ['rateLimitMaxRequests', 'rateLimitWindowSeconds', 'errorLogRetentionDays', 'memoryHeapThresholdMB', 'stagePoolSize', 'stageMemoryMb', 'smtpPort', 'realtimeMaxConnections', 'realtimeMaxConnectionsPerOrg', 'traceTruncationChars', 'jsonBodyLimitMb'].includes(setting.key) ? Number(next) : next })); setFieldErrors((previous) => { const nextErrors = { ...previous }; delete nextErrors[setting.key]; return nextErrors; }); }} status={fieldErrors[setting.key] ? { type: 'error', message: fieldErrors[setting.key] } : undefined} description={setting.isSecret ? 'Leave blank to keep the current secret.' : setting.key === 'internalNetworkAllowlist' ? 'Comma-separated hostnames or IP addresses.' : undefined} />}
            {setting.key === 'clickhouseUrl' && <Text type="supporting" color="secondary">Save the URL, then restart the backend to switch the log store. ClickHouse must be reachable when the backend starts.</Text>}
            {setting.key === 'corsAllowedOrigins' && <Text type="supporting" color="secondary">Use comma-separated exact origins, including scheme and port.</Text>}
            {setting.key === 'internalNetworkAllowlist' && <Text type="supporting">WARNING: these hosts can be reached by outbound integrations even when private network blocking is on. Cloud metadata addresses remain blocked.</Text>}
            {setting.key === 'smtpPassword' && <Text type="supporting" color="secondary">Password is stored encrypted. Use the first-run email test when that feature is available.</Text>}
            <HStack gap={2}><Button label="Save" variant="primary" isLoading={busy === setting.key} onClick={() => void save(setting)} /><Button label="Reset to default" variant="secondary" isLoading={busy === setting.key} onClick={() => void reset(setting)} /><Button label="Change history" variant="ghost" onClick={() => void showHistory(setting)} /></HStack>
          </VStack>;
        })}
        {section === 'updates' && <VStack gap={3}><Text>Running version: {version?.version || 'Checking…'}</Text><Text>Commit: {version?.commit || 'Not supplied by this build'}</Text><Text>Latest release: {version?.latest || (version?.updateCheck === 'unavailable' ? 'Could not check for updates' : 'Not checked')}</Text>{version?.updateAvailable !== null && version?.updateAvailable !== undefined && <Text>{version.updateAvailable ? 'A newer release is available. Updates are never installed automatically.' : 'This instance is up to date. Updates are never installed automatically.'}</Text>}<Button label="Check for updates" variant="secondary" onClick={() => void getInstanceVersion().then(setVersion).catch(() => setNotice('Update check is unavailable without internet access.'))} /></VStack>}
        {section === 'sign-in' && <SignInProvidersSection onNotice={setNotice} />}
        {section === 'backup' && <VStack gap={3}><Text>Backups include instance settings and organization integration definitions. The file is encrypted with your passphrase using scrypt and AES-GCM. Large logs and deliveries are not included. MongoDB backups require mongodump.</Text><TextInput label="Backup passphrase" type="password" value={passphrase} onChange={setPassphrase} description="Use at least 12 characters. Keep this passphrase safe; it is needed to open the backup." /><Button label="Download encrypted backup" variant="primary" isLoading={busy === 'backup'} onClick={() => void exportBackup()} />{backupOutput && <Text>Encrypted backup is ready for download.</Text>}<TextInput label="Paste encrypted backup JSON to preview restore" value={backupText} onChange={(next) => { setBackupText(next); setRestoreReady(false); }} /><Button label="Preview restore" variant="secondary" isLoading={busy === 'restore'} onClick={() => void importPreview()} />{restoreReady && <Button label="Restore after reviewing preview" variant="destructive" isLoading={busy === 'restore'} onClick={() => void restoreBackup()} />}</VStack>}
      </VStack></LayoutContent>}
    />
    <Drawer isOpen={historyOpen} onOpenChange={setHistoryOpen} label="Instance setting change history" width={480} padding={4}>
      <VStack gap={3}><Heading level={2}>Change history</Heading>{history.length ? history.map((entry, index) => <VStack key={`${String(entry.createdAt)}-${index}`} gap={1}><Text>{String(entry.action)} · {String(entry.createdAt)}</Text><Text type="supporting" color="secondary">{String(entry.oldValue)} → {String(entry.newValue)} · {String(entry.actorEmail || entry.actorId)}</Text></VStack>) : <Text>No changes recorded.</Text>}</VStack>
    </Drawer>
    </PageTemplate>
  );
};
