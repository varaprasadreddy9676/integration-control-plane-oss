import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Layout, LayoutContent, LayoutHeader, LayoutPanel, VStack, HStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Badge } from '@astryxdesign/core/Badge';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Selector } from '@astryxdesign/core/Selector';
import { useIsMobile } from '../../hooks/use-mobile';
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
  getSignInProviders,
  saveSignInProvider,
  deleteSignInProvider,
  type SignInProvider,
} from '../../services/api';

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
  const [providerRows, setProviderRows] = useState<SignInProvider[]>([]);
  const [callbackUrl, setCallbackUrl] = useState('');
  const [providerDraft, setProviderDraft] = useState<Partial<SignInProvider> | null>(null);
  const current = pages.find((page) => page.id === section) || pages[0];

  const loadSettings = async () => {
    const result = await getInstanceSettings();
    setSettings(result.settings);
    setDrafts(Object.fromEntries(result.settings.map((setting) => [setting.key, setting.value])));
  };

  useEffect(() => {
    if (user?.role !== 'SUPER_ADMIN') return;
    void loadSettings().catch(() => setNotice('Instance settings could not be loaded.'));
  }, [user?.role]);

  useEffect(() => {
    if (section === 'updates') void getInstanceVersion().then(setVersion).catch(() => setVersion(null));
  }, [section]);
  useEffect(() => {
    if (section !== 'sign-in' || user?.role !== 'SUPER_ADMIN') return;
    void getSignInProviders().then((result) => { setProviderRows(result.providers); setCallbackUrl(result.callbackUrl); }).catch(() => setNotice('Sign-in providers could not be loaded.'));
  }, [section, user?.role]);

  const visible = useMemo(() => settings.filter((setting) => current.keys.includes(setting.key)), [settings, current]);
  if (user?.role !== 'SUPER_ADMIN') return <Text>Instance settings are available to super admins only.</Text>;

  const save = async (setting: InstanceSetting) => {
    setBusy(setting.key);
    try {
      let value = drafts[setting.key];
      if (setting.key === 'corsAllowedOrigins') {
        if (typeof value === 'string') value = value.split(',').map((item) => item.trim()).filter(Boolean);
        const before = Array.isArray(setting.value) ? setting.value : [];
        if ((value as string[]).some((origin) => !before.includes(origin)) && !window.confirm('Adding a CORS origin allows browser requests with credentials from that website to this API. Continue?')) return;
      }
      if (setting.key === 'rateLimitEnabled' && value === false && setting.value !== false && !window.confirm('Disabling the global request cap removes a broad per-IP safeguard across the API. Continue?')) return;
      if (setting.key === 'clickhouseEnabled' && value === true && setting.value !== true && !window.confirm('Enabling ClickHouse changes the log read path after backend restart. Confirm its endpoint and data are ready. Continue?')) return;
      if (setting.key === 'internalNetworkAllowlist' && typeof value === 'string') {
        if (!window.confirm('Allowing private network hosts can expose internal services to outbound integration requests. Only add hosts you trust. Continue?')) return;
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
    if (!window.confirm(`Restore will overwrite organizations and integration definitions with matching backup IDs across this instance. Credentials in the backup can affect live connections. Preview: ${JSON.stringify(restoreSummary)}. Continue?`)) return;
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
    <>
    <Layout
      height="fill"
      contentWidth={1440}
      header={<LayoutHeader hasDivider><VStack gap={1}><Heading level={1}>Instance settings</Heading><Text type="supporting" color="secondary">Runtime configuration for this gateway instance.</Text></VStack></LayoutHeader>}
      start={isMobile ? undefined : <LayoutPanel hasDivider={false} width={240} padding={2}><VStack gap={1}>{pages.map((page) => <Button key={page.id} className="instance-settings-nav-item" label={page.label} variant={page.id === current.id ? 'primary' : 'ghost'} onClick={() => navigate(`/admin/instance/${page.id}`)} />)}</VStack></LayoutPanel>}
      content={<LayoutContent role="main" padding={isMobile ? 2 : 4}><VStack gap={4}>
        {/* Phones: a section picker instead of a side menu that would leave the settings a few letters wide. */}
        {isMobile && <Selector label="Section" options={pages.map((page) => ({ value: page.id, label: page.label }))} value={current.id} onChange={(next) => next && navigate(`/admin/instance/${next}`)} />}
        <Heading level={2}>{current.label}</Heading>
        {notice && <Text type="supporting">{notice}</Text>}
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
        {section === 'sign-in' && <VStack gap={3}>
          <Text>Set up providers with the callback URL registered in each provider console.</Text>
          <HStack gap={2}><TextInput label="Callback URL" value={callbackUrl} onChange={() => undefined} /><Button label="Copy callback URL" variant="secondary" onClick={() => void navigator.clipboard.writeText(callbackUrl).then(() => setNotice('Callback URL copied.'))} /></HStack>
          {providerRows.map((provider) => <VStack key={provider.id} gap={1}>
            <HStack vAlign="center" gap={2}><Heading level={3} accessibilityLevel={3}>{provider.label}</Heading><Badge label={provider.readOnly ? 'Set by server environment' : provider.enabled ? 'Enabled' : 'Disabled'} variant={provider.enabled ? 'success' : 'warning'} /></HStack>
            <Text>{provider.type === 'google' ? <><a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">Google Cloud Console</a>: register the callback URL as an authorized redirect URI.</> : provider.type === 'microsoft' ? <><a href="https://entra.microsoft.com/" target="_blank" rel="noreferrer">Microsoft Entra admin center</a>: register a Web redirect URI and enter the tenant ID.</> : provider.type === 'github' ? <><a href="https://github.com/settings/developers" target="_blank" rel="noreferrer">GitHub Developer settings</a>: register the callback URL as the authorization callback.</> : <>Use your <a href="https://openid.net/developers/how-connect-works/" target="_blank" rel="noreferrer">OIDC provider console</a> to register the callback URL for this client.</>}</Text>
            {!provider.readOnly && <HStack gap={2}><Button label="Edit" variant="secondary" onClick={() => setProviderDraft({ ...provider })} /><Button label={provider.enabled ? 'Disable' : 'Enable'} variant="secondary" onClick={() => void saveSignInProvider({ ...provider, enabled: !provider.enabled }).then(() => getSignInProviders()).then((result) => setProviderRows(result.providers)).catch((error) => setNotice(error.message))} /><Button label="Remove" variant="ghost" onClick={() => void deleteSignInProvider(provider.id).then(() => getSignInProviders()).then((result) => setProviderRows(result.providers)).catch((error) => setNotice(error.message))} /></HStack>}
          </VStack>)}
          {providerDraft && <VStack gap={2}>
            <Heading level={3} accessibilityLevel={3}>{providerDraft.id ? 'Edit sign-in provider' : 'Add sign-in provider'}</Heading>
            <label>Provider type <select value={providerDraft.type || 'google'} disabled={Boolean(providerDraft.id)} onChange={(event) => setProviderDraft({ ...providerDraft, type: event.target.value as SignInProvider['type'] })}><option value="google">Google</option><option value="microsoft">Microsoft</option><option value="github">GitHub</option><option value="oidc">Generic OIDC</option></select></label>
            <TextInput label="Button label" value={providerDraft.label || ''} onChange={(label) => setProviderDraft({ ...providerDraft, label })} />
            {providerDraft.type === 'microsoft' ? <TextInput label="Directory (tenant) ID" value={providerDraft.directoryId || ''} onChange={(directoryId) => setProviderDraft({ ...providerDraft, directoryId })} /> : providerDraft.type === 'oidc' ? <TextInput label="Issuer URL" value={providerDraft.issuerUrl || ''} onChange={(issuerUrl) => setProviderDraft({ ...providerDraft, issuerUrl })} /> : null}
            <TextInput label="Client ID" value={providerDraft.clientId || ''} onChange={(clientId) => setProviderDraft({ ...providerDraft, clientId })} />
            <TextInput label="Client secret" type="password" value={providerDraft.clientSecret || ''} onChange={(clientSecret) => setProviderDraft({ ...providerDraft, clientSecret })} description="Secrets are encrypted at rest. Keep the masked value to retain the current secret." />
            <TextInput label="Allowed email domains" value={(providerDraft.allowedDomains || []).join(', ')} onChange={(value) => setProviderDraft({ ...providerDraft, allowedDomains: value.split(',').map((item) => item.trim()).filter(Boolean) })} description="Leave blank to allow any domain." />
            <TextInput label="Button order" value={String(providerDraft.order ?? 0)} onChange={(value) => setProviderDraft({ ...providerDraft, order: Number(value) })} />
            <CheckboxInput label="Enable this provider" value={providerDraft.enabled !== false} onChange={(enabled) => setProviderDraft({ ...providerDraft, enabled })} />
            <Heading level={4} accessibilityLevel={4}>First-time join rules</Heading>
            {(providerDraft.autoJoinRules || []).map((rule, index) => <HStack key={rule.id || index} gap={2}>
              <TextInput label="Email domain" value={rule.domain} onChange={(domain) => setProviderDraft({ ...providerDraft, autoJoinRules: (providerDraft.autoJoinRules || []).map((item, i) => i === index ? { ...item, domain } : item) })} />
              <TextInput label="Organization ID" value={String(rule.orgId)} onChange={(value) => setProviderDraft({ ...providerDraft, autoJoinRules: (providerDraft.autoJoinRules || []).map((item, i) => i === index ? { ...item, orgId: Number(value) } : item) })} />
              <label>Role <select value={rule.role} onChange={(event) => setProviderDraft({ ...providerDraft, autoJoinRules: (providerDraft.autoJoinRules || []).map((item, i) => i === index ? { ...item, role: event.target.value } : item) })}>{['ORG_ADMIN', 'ORG_USER', 'INTEGRATION_EDITOR', 'VIEWER'].map((role) => <option key={role}>{role}</option>)}</select></label>
              <Button label="Remove rule" variant="ghost" onClick={() => setProviderDraft({ ...providerDraft, autoJoinRules: (providerDraft.autoJoinRules || []).filter((_, i) => i !== index) })} />
            </HStack>)}
            <HStack gap={2}><Button label="Add join rule" variant="secondary" onClick={() => setProviderDraft({ ...providerDraft, autoJoinRules: [...(providerDraft.autoJoinRules || []), { domain: '', orgId: 0, role: 'ORG_USER' }] })} /><Button label="Save provider" variant="primary" isLoading={busy === 'provider'} onClick={() => { const invalidRule = (providerDraft.autoJoinRules || []).some((rule) => !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(rule.domain.replace(/^@/, '')) || !Number.isInteger(rule.orgId) || rule.orgId < 1 || !['ORG_ADMIN', 'ORG_USER', 'INTEGRATION_EDITOR', 'VIEWER'].includes(rule.role)); if (invalidRule) { setNotice('Each join rule needs a valid email domain, organization ID, and non-super-admin role.'); return; } setBusy('provider'); void saveSignInProvider(providerDraft).then(() => getSignInProviders()).then((result) => { setProviderRows(result.providers); setProviderDraft(null); setNotice('Sign-in provider saved.'); }).catch((error) => setNotice(error instanceof Error ? error.message : 'Provider could not be saved.')).finally(() => setBusy(null)); }} /><Button label="Cancel" variant="ghost" onClick={() => setProviderDraft(null)} /></HStack>
          </VStack>}
          <Button label="Add provider" variant="primary" onClick={() => setProviderDraft({ type: 'google', label: 'Continue with Google', clientId: '', clientSecret: '', allowedDomains: [], enabled: true, order: providerRows.length, autoJoinRules: [] })} />
        </VStack>}
        {section === 'backup' && <VStack gap={3}><Text>Backups include instance settings and organization integration definitions. The file is encrypted with your passphrase using scrypt and AES-GCM. Large logs and deliveries are not included. MongoDB backups require mongodump.</Text><TextInput label="Backup passphrase" type="password" value={passphrase} onChange={setPassphrase} description="Use at least 12 characters. Keep this passphrase safe; it is needed to open the backup." /><Button label="Download encrypted backup" variant="primary" isLoading={busy === 'backup'} onClick={() => void exportBackup()} />{backupOutput && <Text>Encrypted backup is ready for download.</Text>}<TextInput label="Paste encrypted backup JSON to preview restore" value={backupText} onChange={(next) => { setBackupText(next); setRestoreReady(false); }} /><Button label="Preview restore" variant="secondary" isLoading={busy === 'restore'} onClick={() => void importPreview()} />{restoreReady && <Button label="Restore after reviewing preview" variant="destructive" isLoading={busy === 'restore'} onClick={() => void restoreBackup()} />}</VStack>}
      </VStack></LayoutContent>}
    />
    <Drawer isOpen={historyOpen} onOpenChange={setHistoryOpen} label="Instance setting change history" width={480} padding={4}>
      <VStack gap={3}><Heading level={2}>Change history</Heading>{history.length ? history.map((entry, index) => <VStack key={`${String(entry.createdAt)}-${index}`} gap={1}><Text>{String(entry.action)} · {String(entry.createdAt)}</Text><Text type="supporting" color="secondary">{String(entry.oldValue)} → {String(entry.newValue)} · {String(entry.actorEmail || entry.actorId)}</Text></VStack>) : <Text>No changes recorded.</Text>}</VStack>
    </Drawer>
    </>
  );
};
