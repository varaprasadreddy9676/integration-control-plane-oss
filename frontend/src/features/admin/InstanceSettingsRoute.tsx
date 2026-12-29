/**
 * Server settings
 * /admin/instance/:section
 *
 * Super admins change settings of the whole gateway. Each setting is saved on its own; some apply only
 * after a restart, which is started from the Updates and restart page.
 */

import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Drawer } from '@astryxdesign/core/Drawer';
import { FileInput } from '@astryxdesign/core/FileInput';
import { Layout, LayoutContent, LayoutPanel, VStack, HStack } from '@astryxdesign/core/Layout';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useAuth } from '../../app/auth-context';
import { LoadingState } from '../../components/common/ConsoleStates';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { TitledCard } from '../../components/common/TitledCard';
import { useIsMobile } from '../../hooks/use-mobile';
import { useNotify } from '../../hooks/useNotify';
import {
  createInstanceBackup,
  getInstanceSettingHistory,
  getInstanceSettings,
  previewInstanceBackup,
  resetInstanceSetting,
  restoreInstanceBackup,
  updateInstanceSetting,
  type InstanceSetting,
  type InstanceSettingChange,
  type SettingsFileSummary,
} from '../../services/api';
import { confirmAction } from '../../utils/confirm-action';
import { formatDateTime } from '../../utils/format';
import { SignInProvidersSection } from './SignInProvidersSection';

const pages = [
  { id: 'general', label: 'General', keys: ['frontendUrl', 'logLevel', 'instanceAlertOrgId'] },
  { id: 'security', label: 'Security & access', keys: ['rateLimitEnabled', 'rateLimitMaxRequests', 'rateLimitWindowSeconds', 'corsAllowedOrigins', 'internalNetworkAllowlist'] },
  { id: 'sign-in', label: 'Sign-in', keys: [] },
  { id: 'retention', label: 'Data & retention', keys: ['errorLogRetentionDays'] },
  { id: 'performance', label: 'Performance limits', keys: ['memoryHeapThresholdMB', 'stagePoolSize', 'stageMemoryMb', 'realtimeEnabled', 'realtimeMaxConnections', 'realtimeMaxConnectionsPerOrg', 'traceTruncationChars', 'jsonBodyLimitMb', 'clickhouseEnabled', 'clickhouseUrl'] },
  { id: 'backup', label: 'Copy to another server', keys: [] },
];

/** The only number settings that may be left empty. */
const MAY_BE_EMPTY = ['memoryHeapThresholdMB', 'instanceAlertOrgId'];

type SettingValue = InstanceSetting['value'];
type HistoryEntry = { action?: string; createdAt?: string; oldValue?: SettingValue; newValue?: SettingValue; actorEmail?: string; actorId?: string };
type FilePreview = { file: unknown; summary: SettingsFileSummary; settingChanges: InstanceSettingChange[] };

const isList = (setting: InstanceSetting) => setting.type === 'origins' || setting.type === 'hosts';
const toList = (value: unknown) => (Array.isArray(value) ? value : String(value ?? '').split(',')).map((item) => String(item).trim()).filter(Boolean);
const errorMessage = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function valueText(value: SettingValue | undefined): string {
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'none';
  return value === null || value === undefined || value === '' ? 'not set' : String(value);
}

function descriptionOf(setting: InstanceSetting): string {
  return [
    setting.description,
    isList(setting) && 'Separate entries with commas.',
    setting.min !== undefined && setting.max !== undefined && `From ${setting.min} to ${setting.max}.`,
    `Default: ${valueText(setting.defaultValue)}.`,
  ].filter(Boolean).join(' ');
}

/** What a change means beyond the value itself. */
function effectOf(setting: InstanceSetting, next: SettingValue): { text: string; isDanger?: boolean } {
  const added = isList(setting) ? toList(next).filter((item) => !toList(setting.value).includes(item)) : [];
  if (setting.key === 'corsAllowedOrigins' && added.length) return { text: `Pages on ${added.join(', ')} will be able to call this gateway as the signed-in person.` };
  if (setting.key === 'internalNetworkAllowlist' && added.length) return { text: `Integrations will be able to reach ${added.join(', ')} on your private network. Only add hosts you trust.`, isDanger: true };
  if (setting.key === 'rateLimitEnabled' && next === false) return { text: 'One address can then send any number of requests, which can slow the gateway down for everyone.', isDanger: true };
  if (setting.key === 'clickhouseEnabled' && next === true) return { text: 'Log lists and searches will then be read from ClickHouse. Check first that it is running and holds your logs.' };
  if (setting.key === 'frontendUrl') return { text: 'Links in new emails use this address. If people sign in with Google, Microsoft or another provider, the new address must also be allowed there.' };
  if (setting.key === 'errorLogRetentionDays' && Number(next) < Number(setting.value)) return { text: `Error logs older than ${count(Number(next), 'day')} are deleted and cannot be brought back.`, isDanger: true };
  return { text: '' };
}

const confirmText = (setting: InstanceSetting, next: SettingValue) => [
  `This changes from ${valueText(setting.value)} to ${valueText(next)} for the whole gateway.`,
  effectOf(setting, next).text,
  setting.applies === 'restart' ? 'It is not active until the gateway restarts.' : '',
].filter(Boolean).join(' ');

function HistoryLine({ entry }: { entry: HistoryEntry }) {
  const change = `from ${valueText(entry.oldValue)} to ${valueText(entry.newValue)}`;
  return (
    <VStack gap={1}>
      <Text>{entry.action === 'reset' ? `Reset to default, ${change}.` : `Changed ${change}.`}</Text>
      <Text type="supporting" color="secondary">{`${entry.createdAt ? formatDateTime(entry.createdAt) : 'Time not recorded'} by ${entry.actorEmail || entry.actorId || 'an unknown person'}`}</Text>
    </VStack>
  );
}

export const InstanceSettingsRoute = () => {
  const isMobile = useIsMobile();
  const { section = 'general' } = useParams();
  const navigate = useNavigate();
  const notify = useNotify();
  const { user } = useAuth();
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const [settings, setSettings] = useState<InstanceSetting[]>([]);
  const [load, setLoad] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [drafts, setDrafts] = useState<Record<string, SettingValue>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [historyOf, setHistoryOf] = useState<InstanceSetting | null>(null);
  const [history, setHistory] = useState<HistoryEntry[] | 'loading' | 'failed'>('loading');
  const [passphrase, setPassphrase] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  // Updates and gateway restart live on their own page.
  const current = pages.find((page) => page.id === section) || pages[0];

  /** Reads the saved settings. What someone typed into another setting stays, except in `saved`. */
  const loadSettings = useCallback(async (saved?: string) => {
    const result = await getInstanceSettings();
    setSettings(result.settings);
    setDrafts((typed) => Object.fromEntries(result.settings.map((setting) => [
      setting.key, saved && setting.key !== saved && setting.key in typed ? typed[setting.key] : setting.value,
    ])));
  }, []);

  const firstLoad = useCallback(async () => {
    setLoad('loading');
    try { await loadSettings(); setLoad('ready'); } catch { setLoad('failed'); }
  }, [loadSettings]);

  useEffect(() => {
    if (isSuperAdmin) void firstLoad();
  }, [firstLoad, isSuperAdmin]);

  if (!isSuperAdmin) {
    return (
      <PageTemplate title="Server settings">
        <StatePanel glyph="searching" tone="neutral" title="Access restricted" description="Only a platform administrator can change server settings." />
      </PageTemplate>
    );
  }

  const visible = settings.filter((setting) => current.keys.includes(setting.key));

  const edit = (key: string, value: SettingValue) => {
    setDrafts((previous) => ({ ...previous, [key]: value }));
    setFieldErrors(({ [key]: _fixed, ...rest }) => rest);
  };

  const apply = async (setting: InstanceSetting, work: () => Promise<unknown>, done: string) => {
    setBusy(setting.key);
    try {
      await work();
      setFieldErrors(({ [setting.key]: _fixed, ...rest }) => rest);
      notify.success(setting.applies === 'restart' ? `${done} It is not active until the gateway restarts.` : done);
    } catch (error) {
      setFieldErrors((previous) => ({ ...previous, [setting.key]: errorMessage(error, 'The setting could not be saved. Try again.') }));
      return;
    } finally { setBusy(null); }
    await loadSettings(setting.key).catch(() => notify.error('Saved, but the settings could not be read again. Reload the page to see them.'));
  };

  const save = async (setting: InstanceSetting) => {
    const draft = drafts[setting.key];
    const next: SettingValue = isList(setting) ? toList(draft) : draft;
    if (JSON.stringify(next) === JSON.stringify(setting.value)) { notify.info(`${setting.label} has not changed.`); return; }
    if (!(await confirmAction({ title: `Change “${setting.label}”?`, content: confirmText(setting, next), okText: 'Save', isDanger: effectOf(setting, next).isDanger }))) return;
    await apply(setting, () => updateInstanceSetting(setting.key, next), `${setting.label} saved.`);
  };

  const reset = async (setting: InstanceSetting) => {
    const next = setting.defaultValue ?? null;
    if (!(await confirmAction({
      title: `Reset “${setting.label}” to its default?`,
      content: `Now: ${valueText(setting.value)}. Default: ${valueText(next)}. ${confirmText(setting, next)}`,
      okText: 'Reset to default',
      isDanger: effectOf(setting, next).isDanger,
    }))) return;
    await apply(setting, () => resetInstanceSetting(setting.key), `${setting.label} is back to its default.`);
  };

  const showHistory = async (setting: InstanceSetting) => {
    setHistoryOf(setting);
    setHistory('loading');
    try { setHistory((await getInstanceSettingHistory(setting.key)).history as HistoryEntry[]); } catch { setHistory('failed'); }
  };

  const exportFile = async () => {
    setBusy('export');
    try {
      const content = JSON.stringify(await createInstanceBackup(passphrase), null, 2);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
      link.download = 'icp-instance-backup.json';
      link.click();
      URL.revokeObjectURL(link.href);
      notify.success('The encrypted file was created and is downloading.');
    } catch (error) { notify.error(errorMessage(error, 'The file could not be created.')); }
    finally { setBusy(null); }
  };

  const checkFile = async () => {
    if (!file) { notify.error('Choose the file first.'); return; }
    setBusy('check');
    try {
      let parsed: unknown;
      try { parsed = JSON.parse(await file.text()); } catch { throw new Error('This is not a settings file. Choose the .json file that was downloaded on the other server.'); }
      const { summary, settingChanges } = await previewInstanceBackup(passphrase, parsed);
      setPreview({ file: parsed, summary, settingChanges });
    } catch (error) { notify.error(errorMessage(error, 'The file could not be read.')); }
    finally { setBusy(null); }
  };

  const loadFile = async () => {
    if (!preview) return;
    const { summary, settingChanges } = preview;
    if (!(await confirmAction({
      title: 'Load this file into this server?',
      content: `It overwrites ${count(summary.organizationsOverwritten, 'organization')}, ${count(summary.integrationsOverwritten, 'integration')} and ${count(settingChanges.length, 'server setting')} here, and adds ${count(summary.organizationsCreated, 'organization')} and ${count(summary.integrationsCreated, 'integration')}. The passwords and keys in the file replace the ones in use, so live connections can change. This cannot be undone.`,
      okText: 'Load the file',
      isDanger: true,
    }))) return;
    setBusy('load');
    try {
      const { summary: done } = await restoreInstanceBackup(passphrase, preview.file);
      setPreview(null);
      setFile(null);
      notify.success(`File loaded: ${count(done.organizationsCreated + done.organizationsOverwritten, 'organization')}, ${count(done.integrationsCreated + done.integrationsOverwritten, 'integration')} and ${count(done.settingsOverwritten, 'server setting')}. Some server settings apply only after a restart.`);
    } catch (error) {
      notify.error(errorMessage(error, 'The file could not be loaded.'));
      return;
    } finally { setBusy(null); }
    await firstLoad();
  };

  const control = (setting: InstanceSetting) => {
    const value = drafts[setting.key];
    const status = fieldErrors[setting.key] ? { type: 'error' as const, message: fieldErrors[setting.key] } : undefined;
    const shared = { label: setting.label, description: descriptionOf(setting), status };
    if (setting.type === 'boolean') return <CheckboxInput {...shared} value={Boolean(value)} onChange={(next) => edit(setting.key, next)} />;
    if (setting.type === 'enum') return <Selector {...shared} options={(setting.values ?? [String(setting.value)]).map((option) => ({ value: option, label: option }))} value={String(value ?? '')} onChange={(next) => edit(setting.key, next)} />;
    if (setting.type === 'integer') {
      const number = { ...shared, isIntegerOnly: true, min: setting.min, max: setting.max, value: typeof value === 'number' ? value : null };
      return MAY_BE_EMPTY.includes(setting.key)
        ? <NumberInput {...number} isOptional hasClear onChange={(next) => edit(setting.key, next)} />
        : <NumberInput {...number} onChange={(next) => edit(setting.key, next)} />;
    }
    return <TextInput {...shared} type={setting.type === 'url' ? 'url' : 'text'} value={Array.isArray(value) ? value.join(', ') : String(value ?? '')} onChange={(next) => edit(setting.key, next)} />;
  };

  return (
    <PageTemplate title="Server settings" description="Settings of the whole gateway. They apply to every organization.">
      <Layout
        height="fill"
        contentWidth={1440}
        start={isMobile ? undefined : (
          <LayoutPanel hasDivider={false} width={240} padding={2}>
            <VStack gap={1}>
              {pages.map((page) => (
                <Button
                  key={page.id}
                  className="instance-settings-nav-item"
                  label={page.label}
                  variant={page.id === current.id ? 'primary' : 'ghost'}
                  aria-current={page.id === current.id ? 'page' : undefined}
                  onClick={() => navigate(`/admin/instance/${page.id}`)}
                />
              ))}
            </VStack>
          </LayoutPanel>
        )}
        content={(
          <LayoutContent padding={isMobile ? 2 : 4}>
            <VStack gap={4}>
              {/* Phones: a section picker instead of a side menu that would leave the settings a few letters wide. */}
              {isMobile && <Selector label="Section" options={pages.map((page) => ({ value: page.id, label: page.label }))} value={current.id} onChange={(next) => next && navigate(`/admin/instance/${next}`)} />}
              <Heading level={2}>{current.label}</Heading>
              {current.keys.length > 0 && load === 'loading' && <LoadingState />}
              {current.keys.length > 0 && load === 'failed' && (
                <StatePanel glyph="disrupted" tone="critical" size="compact" title="Could not load the server settings" description="Nothing was changed." actions={<Button label="Try again" variant="secondary" onClick={() => void firstLoad()} />} />
              )}
              {current.keys.length > 0 && load === 'ready' && visible.length === 0 && <StatePanel size="compact" title="No settings in this section" />}

              {load === 'ready' && visible.map((setting) => (
                <VStack key={setting.key} gap={2}>
                  {control(setting)}
                  {setting.applies === 'restart' && !setting.awaitsRestart && <HStack><StatusBadge label="Applies after restart" variant="neutral" /></HStack>}
                  {setting.awaitsRestart && (
                    <Banner
                      status="warning"
                      title={`${setting.label} is saved but not active yet`}
                      description="The gateway uses the old value until it restarts."
                      endContent={<Button label="Go to Updates and restart" variant="secondary" size="sm" onClick={() => navigate('/settings/updates')} />}
                    />
                  )}
                  <HStack gap={2} wrap="wrap">
                    <Button label="Save" aria-label={`Save ${setting.label}`} variant="primary" isLoading={busy === setting.key} onClick={() => void save(setting)} />
                    <Button label="Reset to default" aria-label={`Reset ${setting.label} to default`} variant="secondary" isDisabled={busy === setting.key} onClick={() => void reset(setting)} />
                    <Button label="Change history" aria-label={`Change history of ${setting.label}`} variant="ghost" onClick={() => void showHistory(setting)} />
                  </HStack>
                </VStack>
              ))}

              {current.id === 'general' && (
                <>
                  <TitledCard title="Gateway email">
                    <Text>The gateway sends its own alerts and reports through an email integration chosen by the server administrator.</Text>
                    <HStack gap={2} wrap="wrap">
                      <Button label="Open outbound integrations" variant="secondary" onClick={() => navigate('/integrations?tab=outbound')} />
                    </HStack>
                  </TitledCard>
                  <TitledCard title="Version, updates and restart">
                    <Text>See the running version, install a newer one or restart the gateway on its own page.</Text>
                    <HStack><Button label="Open Updates and restart" variant="secondary" onClick={() => navigate('/settings/updates')} /></HStack>
                  </TitledCard>
                </>
              )}

              {current.id === 'sign-in' && <SignInProvidersSection onNotice={notify.info} />}

              {current.id === 'backup' && (
                <>
                  <Text>Move organizations, integrations and server settings to another server in one encrypted file. Logs and deliveries are not included.</Text>
                  <Text type="supporting" color="secondary">This is not your regular backup. Nightly backups and restoring lost data are on the Backups page.</Text>
                  <HStack><Button label="Go to Backups" variant="ghost" onClick={() => navigate('/settings/backups')} /></HStack>
                  <TextInput label="Passphrase" type="password" value={passphrase} onChange={(next) => { setPassphrase(next); setPreview(null); }} description="At least 12 characters. The same passphrase is needed to open the file, so keep it safe." />
                  <TitledCard title="Download from this server">
                    <HStack><Button label="Download encrypted file" variant="secondary" isLoading={busy === 'export'} onClick={() => void exportFile()} /></HStack>
                  </TitledCard>
                  <TitledCard title="Load a file into this server">
                    <FileInput label="Settings file" accept=".json,application/json" description="The .json file downloaded on the other server." value={file} onChange={(next) => { setFile(Array.isArray(next) ? next[0] ?? null : next); setPreview(null); }} />
                    <HStack><Button label="Check what would change" variant="secondary" isLoading={busy === 'check'} onClick={() => void checkFile()} /></HStack>
                    {preview && (
                      <VStack gap={2}>
                        <Text weight="semibold">Nothing has changed yet. Loading this file would:</Text>
                        <Text>{`Add ${count(preview.summary.organizationsCreated, 'organization')} and overwrite ${preview.summary.organizationsOverwritten}.`}</Text>
                        <Text>{`Add ${count(preview.summary.integrationsCreated, 'integration')} and overwrite ${preview.summary.integrationsOverwritten}.`}</Text>
                        <Text>{preview.settingChanges.length ? `Overwrite ${count(preview.settingChanges.length, 'server setting')}:` : 'Leave the server settings as they are.'}</Text>
                        {preview.settingChanges.map((change) => <Text key={change.key} color="secondary">{`${change.label}: from ${valueText(change.from)} to ${valueText(change.to)}`}</Text>)}
                        <HStack><Button label="Load the file" variant="destructive" isLoading={busy === 'load'} onClick={() => void loadFile()} /></HStack>
                      </VStack>
                    )}
                  </TitledCard>
                </>
              )}
            </VStack>
          </LayoutContent>
        )}
      />
      <Drawer isOpen={historyOf !== null} onOpenChange={(open) => { if (!open) setHistoryOf(null); }} label="Change history" width={480} padding={4}>
        <VStack gap={3}>
          <Heading level={2}>{`Change history: ${historyOf?.label ?? ''}`}</Heading>
          {history === 'loading' && <LoadingState />}
          {history === 'failed' && <StatePanel glyph="disrupted" tone="critical" size="compact" title="Could not load the change history" actions={<Button label="Try again" variant="secondary" onClick={() => historyOf && void showHistory(historyOf)} />} />}
          {Array.isArray(history) && (history.length
            ? history.map((entry, index) => <HistoryLine key={`${entry.createdAt}-${index}`} entry={entry} />)
            : <Text>No changes recorded.</Text>)}
        </VStack>
      </Drawer>
    </PageTemplate>
  );
};
