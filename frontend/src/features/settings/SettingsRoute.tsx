import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../app/auth-context';
import { useTenant } from '../../app/tenant-context';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { Panel } from '../../design-system/primitives';
import { useNotify } from '../../hooks/useNotify';
import {
  clearUIConfigOverride,
  getAdminSystemConfig,
  getAdminUiConfig,
  getCheckpoint,
  getUIConfig,
  getUIConfigOverride,
  updateAdminSystemConfig,
  updateAdminUiConfig,
  updateCheckpoint,
  updateUIConfigOverride,
} from '../../services/api';
import { AlertChannelsCard } from './components/AlertChannelsCard';

const BRANCH_PAGE = 8;

function FieldRow({ label, value, mono = false }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <Stack direction="horizontal" gap={3} justify="between" align="start">
      <Text type="supporting" color="secondary">{label}</Text>
      {value ? <Text weight="semibold" type={mono ? 'code' : undefined} maxLines={mono ? 1 : undefined} hasTruncateTooltip={mono || undefined}>{value}</Text> : <Text color="secondary">Not set</Text>}
    </Stack>
  );
}

interface ConfigEditorProps {
  title: string;
  label: string;
  text: string;
  onChange: (text: string) => void;
  failed: boolean;
  onRetry: () => void;
  isEditing: boolean;
  onEditing: (editing: boolean) => void;
  onCancel: () => void;
  onSave: () => void;
}

/** One gateway-wide settings document as text. Locked until someone chooses to change it. */
function ConfigEditor({ title, label, text, onChange, failed, onRetry, isEditing, onEditing, onCancel, onSave }: ConfigEditorProps) {
  return (
    <Panel title={title}>
      {failed ? (
        <StatePanel glyph="disrupted" tone="critical" size="compact" title="Could not load these settings" description="Nothing was changed." actions={<Button label="Try again" variant="secondary" onClick={onRetry} />} />
      ) : (
        <Stack gap={3}>
          <Text color="secondary">Changes apply at once, without a restart. You can change or add a setting here, but not remove one.</Text>
          <TextArea label={label} value={text} onChange={onChange} isDisabled={!isEditing} />
          <Stack direction="horizontal" gap={2} wrap="wrap">
            {isEditing ? (
              <>
                <Button label="Save" aria-label={`Save ${title.toLowerCase()}`} variant="primary" onClick={onSave} />
                <Button label="Cancel" aria-label={`Cancel changes to ${title.toLowerCase()}`} variant="secondary" onClick={() => { onCancel(); onEditing(false); }} />
              </>
            ) : (
              <Button label="Edit" aria-label={`Edit ${title.toLowerCase()}`} variant="secondary" isDisabled={!text} onClick={() => onEditing(true)} />
            )}
          </Stack>
        </Stack>
      )}
    </Panel>
  );
}

interface Pending {
  title: string;
  description: string;
  actionLabel: string;
  destructive?: boolean;
  run: () => Promise<void> | void;
}
interface ConfigChange { key: string; before: unknown; after: unknown }

export const buildConfigDiff = (before: Record<string, unknown> | undefined, after: Record<string, unknown>): ConfigChange[] => {
  const keys = Array.from(new Set([...Object.keys(before || {}), ...Object.keys(after || {})]));
  return keys
    .map((key) => {
      const prev = (before || {})[key];
      const next = after[key];
      return JSON.stringify(prev) === JSON.stringify(next) ? null : { key, before: prev, after: next };
    })
    .filter(Boolean) as ConfigChange[];
};

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Settings deleted in the editor. The server merges changes into what it has, so deleting one does nothing. */
export const removedKeys = (before: Record<string, unknown> | undefined, after: Record<string, unknown>): string[] =>
  Object.entries(before ?? {}).flatMap(([key, value]) => {
    if (!(key in after)) return [key];
    const next = after[key];
    return isRecord(value) && isRecord(next) ? Object.keys(value).filter((inner) => !(inner in next)).map((inner) => `${key}.${inner}`) : [];
  });

/** Fields the editors leave out: the server's own, and the public address, which belongs to Instance settings. */
const HIDDEN_KEYS = ['_id', 'createdAt', 'updatedAt', 'frontendUrl'];
const editable = (config: Record<string, unknown> | undefined) =>
  config && Object.fromEntries(Object.entries(config).filter(([key]) => !HIDDEN_KEYS.includes(key)));

/** What moving the reading position does, in words, for the confirmation. */
export function describePositionChange(from: number, to: number): string {
  const move = `The position moves from ${from} to ${to}, for all organizations.`;
  return to < from
    ? `${move} Events after ${to} are read and sent again, so the receiving systems can get up to ${(from - to).toLocaleString()} events a second time. This cannot be undone once they are sent.`
    : `${move} Events ${from + 1} to ${to} that were not read yet are skipped and never sent.`;
}

const reason = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Try again.');

export const SettingsRoute = () => {
  const { tenant, orgId } = useTenant();
  const { user, impersonate } = useAuth();
  const notify = useNotify();
  // The server lets only these two roles read and change the settings below.
  const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';
  // The server shows alert channels to administrators only.
  const canSeeChannels = isAdmin || user?.role === 'ORG_ADMIN';
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';

  const [branchesShown, setBranchesShown] = useState(BRANCH_PAGE);
  const [pending, setPending] = useState<Pending | null>(null);
  const [pendingBusy, setPendingBusy] = useState(false);
  const [diff, setDiff] = useState<{ title: string; changes: ConfigChange[]; run: () => Promise<void> } | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);

  // alerting
  const [reportEnabled, setReportEnabled] = useState(false);
  const [intervalMinutes, setIntervalMinutes] = useState<number | null>(15);
  const [lookbackMinutes, setLookbackMinutes] = useState<number | null>(60);
  const [minFailures, setMinFailures] = useState<number | null>(1);
  const [maxItems, setMaxItems] = useState<number | null>(25);
  const [overrideEmail, setOverrideEmail] = useState('');
  const [savingAlert, setSavingAlert] = useState(false);
  const [resettingAlert, setResettingAlert] = useState(false);
  // display
  const [multiActionDelayMs, setMultiActionDelayMs] = useState<number | null>(0);
  const [savingDelay, setSavingDelay] = useState(false);
  // checkpoint
  const [checkpointValue, setCheckpointValue] = useState<number | null>(null);
  const [savingCheckpoint, setSavingCheckpoint] = useState(false);
  // platform admin
  const [adminUiConfigText, setAdminUiConfigText] = useState('');
  const [adminSystemConfigText, setAdminSystemConfigText] = useState('');
  const [adminUiConfigEditable, setAdminUiConfigEditable] = useState(false);
  const [adminSystemConfigEditable, setAdminSystemConfigEditable] = useState(false);

  const { data: uiConfig, isLoading: uiConfigLoading, isError: uiConfigError, refetch: refetchUiConfig } = useQuery({
    queryKey: ['uiConfig', user?.role ?? null, orgId], queryFn: getUIConfig, enabled: isAdmin, staleTime: 5 * 60 * 1000,
  });
  const { data: uiOverride, isLoading: uiOverrideLoading, isError: uiOverrideError, refetch: refetchOverride } = useQuery({
    queryKey: ['uiConfigOverride', user?.role ?? null, orgId], queryFn: getUIConfigOverride, enabled: isAdmin, staleTime: 5 * 60 * 1000,
  });
  const { data: checkpointData, isLoading: checkpointLoading, isError: checkpointError, isFetching: checkpointFetching, refetch: refetchCheckpoint } = useQuery({
    queryKey: ['workerCheckpoint'], queryFn: getCheckpoint, enabled: isSuperAdmin, staleTime: 10 * 1000,
  });
  const { data: adminUiConfigRaw, isError: adminUiConfigError, refetch: refetchAdminUiConfig } = useQuery({ queryKey: ['adminUiConfig'], queryFn: getAdminUiConfig, enabled: isAdmin, staleTime: 30 * 1000 });
  const { data: adminSystemConfigRaw, isError: adminSystemConfigError, refetch: refetchAdminSystemConfig } = useQuery({ queryKey: ['adminSystemConfig'], queryFn: getAdminSystemConfig, enabled: isAdmin, staleTime: 30 * 1000 });

  const adminUiConfig = useMemo(() => editable(adminUiConfigRaw), [adminUiConfigRaw]);
  const adminSystemConfig = useMemo(() => editable(adminSystemConfigRaw), [adminSystemConfigRaw]);

  // uiConfig is the platform default with this organization's own values on top. Watching each part on its own
  // keeps a half-typed value in one card when the other card is saved.
  const report = uiConfig?.notifications?.failureEmailReports;
  const savedDelay = uiConfig?.worker?.multiActionDelayMs;
  const loaded = Boolean(uiConfig);
  useEffect(() => {
    if (!loaded) return;
    setReportEnabled(report?.enabled ?? false);
    setIntervalMinutes(report?.intervalMinutes ?? 15);
    setLookbackMinutes(report?.lookbackMinutes ?? 60);
    setMinFailures(report?.minFailures ?? 1);
    setMaxItems(report?.maxItems ?? 25);
    setOverrideEmail(report?.email ?? '');
  }, [loaded, orgId, report]);
  useEffect(() => { if (loaded) setMultiActionDelayMs(Number(savedDelay ?? 0)); }, [loaded, orgId, savedDelay]);

  const savedPosition = checkpointData?.checkpoint?.lastProcessedId ?? checkpointData?.lastProcessedId;
  useEffect(() => { if (savedPosition !== undefined) setCheckpointValue(savedPosition); }, [savedPosition]);
  useEffect(() => { if (adminUiConfig) setAdminUiConfigText(JSON.stringify(adminUiConfig, null, 2)); }, [adminUiConfig]);
  useEffect(() => { if (adminSystemConfig) setAdminSystemConfigText(JSON.stringify(adminSystemConfig, null, 2)); }, [adminSystemConfig]);

  const refreshConfig = () => Promise.all([refetchOverride(), refetchUiConfig()]);

  const childBranches = tenant?.childEntities || [];
  const hasOverrides = Object.keys(uiOverride?.notifications?.failureEmailReports ?? {}).length > 0;
  const confirm = (next: Pending) => setPending(next);
  const runPending = async () => {
    if (!pending) return;
    setPendingBusy(true);
    try { await pending.run(); } finally { setPendingBusy(false); setPending(null); }
  };
  const runDiff = async () => {
    if (!diff) return;
    setDiffBusy(true);
    try { await diff.run(); } finally { setDiffBusy(false); setDiff(null); }
  };

  /** Resolves to whether the server took it. */
  const saveAlertSettings = async (overrides?: Partial<{ enabled: boolean }>) => {
    setSavingAlert(true);
    try {
      await updateUIConfigOverride({
        notifications: {
          failureEmailReports: {
            enabled: overrides?.enabled ?? reportEnabled,
            email: overrideEmail,
            intervalMinutes: intervalMinutes ?? 15,
            lookbackMinutes: lookbackMinutes ?? 60,
            minFailures: minFailures ?? 1,
            maxItems: maxItems ?? 25,
          },
        },
      });
      await refreshConfig();
      notify.success('Alert settings saved');
      return true;
    } catch (error) {
      notify.error(`Alert settings were not saved. ${reason(error)}`);
      return false;
    } finally {
      setSavingAlert(false);
    }
  };

  const loadingAlerts = uiConfigLoading || uiOverrideLoading;
  const configError = uiConfigError || uiOverrideError;
  const platformReport = adminUiConfigRaw?.notifications?.failureEmailReports;

  const askSaveJson = (kind: 'ui' | 'system') => {
    const text = kind === 'ui' ? adminUiConfigText : adminSystemConfigText;
    const current = kind === 'ui' ? adminUiConfig : adminSystemConfig;
    let parsed: unknown;
    try { parsed = JSON.parse(text || '{}'); } catch { parsed = null; }
    if (!isRecord(parsed)) { notify.error('This is not valid JSON. Correct it and save again. Nothing was changed.'); return; }
    const next = parsed;
    if ('frontendUrl' in next) { notify.error('The public address (frontendUrl) is changed under Instance settings. Remove it here and save again.'); return; }
    const removed = removedKeys(current, next);
    if (removed.length) { notify.error(`Settings cannot be removed here. Put these back, or change their value: ${removed.join(', ')}`); return; }
    const changes = buildConfigDiff(current, next);
    if (!changes.length) { notify.info('No changes to save'); return; }
    setDiff({
      title: kind === 'ui' ? 'Change display settings for all organizations?' : 'Change system settings for all organizations?',
      changes,
      run: async () => {
        try {
          if (kind === 'ui') {
            await updateAdminUiConfig(next);
            setAdminUiConfigEditable(false);
            await Promise.all([refetchAdminUiConfig(), refreshConfig()]);
          } else {
            await updateAdminSystemConfig(next);
            setAdminSystemConfigEditable(false);
            await refetchAdminSystemConfig();
          }
          notify.success('Saved. It applies to all organizations now.');
        } catch (error) {
          notify.error(`Nothing was changed. ${reason(error)}`);
        }
      },
    });
  };

  const askMovePosition = (to: number | null) => {
    if (to === null || savedPosition === undefined) return;
    if (to === savedPosition) { notify.info('That is already the position, so there is nothing to change.'); return; }
    confirm({
      title: to < savedPosition ? 'Read old events again?' : 'Skip events?',
      description: describePositionChange(savedPosition, to),
      actionLabel: to < savedPosition ? 'Read again' : 'Skip events',
      destructive: true,
      run: async () => {
        setSavingCheckpoint(true);
        try {
          await updateCheckpoint(to);
          setCheckpointValue(to);
          notify.success(`Position changed from ${savedPosition} to ${to}`);
          await refetchCheckpoint();
        } catch (error) {
          notify.error(`The position was not changed. ${reason(error)}`);
        } finally {
          setSavingCheckpoint(false);
        }
      },
    });
  };

  return (
    <PageTemplate
      className="organization-settings-workspace"
      contentClassName="organization-settings-workspace__content"
      title="Organization and alerts"
      description="Who is told when deliveries fail, and the details of your organization."
      summary={[tenant?.region, tenant?.timezone].filter(Boolean).join(' · ')}
    >
      <Grid columns={{ minWidth: 300, max: 2 }} gap={5} width="100%">
        <Stack gap={5}>
          {isAdmin && (
            <Panel
              title="Failure emails"
              actions={hasOverrides && (
                <Button
                  label="Reset to defaults"
                  variant="secondary"
                  size="sm"
                  isLoading={resettingAlert}
                  onClick={() => confirm({
                    title: 'Use the default failure email settings?',
                    description: `${tenant?.tenantName || 'This organization'} goes back to the settings all organizations start with. ${platformReport ? `Failure emails will be ${platformReport.enabled ? 'on' : 'off'}. ` : ''}Its other settings stay the same.`,
                    actionLabel: 'Reset',
                    run: async () => {
                      setResettingAlert(true);
                      try {
                        await clearUIConfigOverride();
                        await refreshConfig();
                        notify.success('Failure emails use the default settings again');
                      } catch (error) {
                        notify.error(`The settings were not reset. ${reason(error)}`);
                      } finally {
                        setResettingAlert(false);
                      }
                    },
                  })}
                />
              )}
            >
              {configError ? (
                <StatePanel glyph="disrupted" tone="critical" size="compact" title="Could not load alert settings" description="Nothing was changed."
                  actions={<Button label="Try again" variant="secondary" onClick={() => void refreshConfig()} />} />
              ) : loadingAlerts ? (
                <StatePanel glyph="connecting" tone="busy" title="Loading alert settings" size="compact" />
              ) : (
                <Stack gap={4}>
                  <Switch
                    label="Email a report when deliveries fail"
                    value={reportEnabled}
                    isLoading={savingAlert}
                    onChange={async (checked) => {
                      setReportEnabled(checked);
                      if (!(await saveAlertSettings({ enabled: checked }))) setReportEnabled(!checked);
                    }}
                  />
                  {reportEnabled && (
                    <>
                      <TextInput
                        label="Send reports to"
                        description={`Leave empty to use the organization's own email (${tenant?.tenantEmail || 'none is set'}).`}
                        placeholder={tenant?.tenantEmail || 'alerts@example.com'}
                        value={overrideEmail}
                        onChange={setOverrideEmail}
                      />
                      <Grid columns={{ minWidth: 200, max: 2 }} gap={4} width="100%">
                        <NumberInput label="Check every (minutes)" description="How often the gateway looks for new failures." min={1} max={120} value={intervalMinutes} onChange={setIntervalMinutes} />
                        <NumberInput label="Look back (minutes)" description="How far back each check looks." min={15} max={720} value={lookbackMinutes} onChange={setLookbackMinutes} />
                        <NumberInput label="Send after (failures)" description="Fewest failures before a report is sent." min={1} max={100} value={minFailures} onChange={setMinFailures} />
                        <NumberInput label="Most failures per report" description="Most failures listed in one email." min={1} max={100} value={maxItems} onChange={setMaxItems} />
                      </Grid>
                      <div><Button label="Save alert settings" variant="primary" isLoading={savingAlert} onClick={() => void saveAlertSettings()} /></div>
                    </>
                  )}
                </Stack>
              )}
            </Panel>
          )}

          {canSeeChannels && <AlertChannelsCard />}

          {isAdmin && (
            <Panel title="Wait between destinations">
              {configError ? (
                <StatePanel glyph="disrupted" tone="critical" size="compact" title="Could not load the wait" description="Nothing was changed."
                  actions={<Button label="Try again" variant="secondary" onClick={() => void refreshConfig()} />} />
              ) : loadingAlerts ? (
                <StatePanel glyph="connecting" tone="busy" title="Loading the wait" size="compact" />
              ) : (
                <Stack gap={3}>
                  <NumberInput
                    label="Wait (milliseconds)"
                    description={`For an integration that sends to several destinations and does not set its own wait. 0 means no wait.${adminUiConfigRaw ? ` The default for all organizations is ${adminUiConfigRaw.worker?.multiActionDelayMs ?? 0}.` : ''}`}
                    min={0} max={600000} value={multiActionDelayMs} onChange={setMultiActionDelayMs}
                  />
                  <div>
                    <Button
                      label="Save"
                      aria-label="Save the wait between destinations"
                      variant="primary"
                      isLoading={savingDelay}
                      onClick={async () => {
                        setSavingDelay(true);
                        try {
                          await updateUIConfigOverride({ worker: { multiActionDelayMs: multiActionDelayMs ?? 0 } });
                          await refreshConfig();
                          notify.success('Wait between destinations saved');
                        } catch (error) {
                          notify.error(`The wait was not saved. ${reason(error)}`);
                        } finally {
                          setSavingDelay(false);
                        }
                      }}
                    />
                  </div>
                </Stack>
              )}
            </Panel>
          )}
        </Stack>

        <Stack gap={5}>
          <Panel
            title="Organization"
            actions={isSuperAdmin && (
              <Button
                label="Work as its admin"
                variant="secondary"
                size="sm"
                onClick={() => confirm({
                  title: `Work as an admin of ${tenant?.tenantName || `organization ${orgId}`}?`,
                  description: 'You see and change this organization the way its own admin does, until you leave that mode. The audit log shows that it was you.',
                  actionLabel: 'Work as its admin',
                  run: async () => {
                    try {
                      await impersonate(orgId, 'ORG_ADMIN');
                      notify.success(`You are now working as an admin of ${tenant?.tenantName || `organization ${orgId}`}`);
                    } catch (error) {
                      notify.error(`Could not switch. ${reason(error)}`);
                    }
                  },
                })}
              />
            )}
          >
            <Stack gap={2}>
              <FieldRow label="Name" value={tenant?.tenantName} />
              <FieldRow label="Code" value={tenant?.tenantCode} mono />
              <FieldRow label="Organization ID" value={tenant?.orgId} mono />
              <FieldRow label="Region" value={tenant?.region} />
              <FieldRow label="Timezone" value={tenant?.timezone} />
              <FieldRow label="Primary email" value={tenant?.tenantEmail} />
              <FieldRow label="Phone" value={tenant?.tenantPhone} />
              <FieldRow label="Address" value={tenant?.tenantAddress} />
              {(tenant?.tenantTags?.length ?? 0) > 0 && <FieldRow label="Tags" value={tenant?.tenantTags?.join(', ')} />}
              <FieldRow label="Branches" value={String(childBranches.length)} />
            </Stack>
          </Panel>

          {childBranches.length > 0 && (
            <Panel title={`Branches (${childBranches.length})`}>
              <Stack gap={2}>
                {childBranches.slice(0, branchesShown).map((branch: any) => (
                  <Stack key={branch.rid ?? branch.code} direction="horizontal" gap={3} justify="between">
                    <Text>{branch.name}</Text>
                    <Text type="code" color="secondary" maxLines={1} hasTruncateTooltip>{branch.code} · {branch.rid ?? '—'}</Text>
                  </Stack>
                ))}
                {childBranches.length > branchesShown && (
                  <div><Button label={`Show more (${childBranches.length - branchesShown} left)`} variant="secondary" size="sm" onClick={() => setBranchesShown((n) => n + BRANCH_PAGE)} /></div>
                )}
              </Stack>
            </Panel>
          )}
        </Stack>
      </Grid>

      {isAdmin && (
        <Collapsible defaultIsOpen={false} trigger={<Text weight="semibold">Advanced, all organizations</Text>}>
          <Stack gap={5} paddingBlockStart={3}>
            <Banner status="warning" title="These settings are for the whole gateway" description="A change here applies at once, to every organization." />

            {isSuperAdmin && (
              <Panel title="Reading position in the event source">
                {checkpointError ? (
                  <StatePanel glyph="disrupted" tone="critical" size="compact" title="Could not load the reading position" description="Nothing was changed. Events keep being read as before."
                    actions={<Button label="Try again" variant="secondary" isLoading={checkpointFetching} onClick={() => void refetchCheckpoint()} />} />
                ) : checkpointLoading ? (
                  <StatePanel glyph="connecting" tone="busy" title="Loading the reading position" size="compact" />
                ) : checkpointData?.eventSource === 'kafka' ? (
                  <Stack gap={3}>
                    <Text color="secondary">Kafka remembers how far the gateway has read. It can only be changed with Kafka's own tools.</Text>
                    {checkpointData.error ? (
                      <Banner status="warning" title="Kafka did not say how far the gateway has read" description="This does not stop events. Check that Kafka is reachable, then try again."
                        endContent={<Button label="Try again" variant="secondary" size="sm" isLoading={checkpointFetching} onClick={() => void refetchCheckpoint()} />} />
                    ) : (
                      <FieldRow label="Events waiting to be read" value={String(checkpointData.totalLag ?? 0)} />
                    )}
                    <FieldRow label="Event stream" value={checkpointData.topic} mono />
                    <FieldRow label="Reader" value={checkpointData.consumerGroup} mono />
                    {checkpointData.partitions?.map((p) => (
                      <Text key={p.partition} color="secondary">{`Group ${p.partition}: read through ${p.offset}; latest is ${p.highWatermark}; ${p.lag} events waiting`}</Text>
                    ))}
                  </Stack>
                ) : savedPosition !== undefined ? (
                  <Stack gap={3}>
                    <Text color="secondary">Every event has a number, and the gateway reads them in order. This is the number of the last event it read. A lower number sends old events again; a higher number skips events.</Text>
                    <FieldRow label="Last event read" value={String(savedPosition)} mono />
                    <NumberInput label="New position" min={0} value={checkpointValue} onChange={setCheckpointValue} />
                    <Stack direction="horizontal" gap={2} wrap="wrap">
                      <Button label="Change position" variant="primary" isLoading={savingCheckpoint} onClick={() => askMovePosition(checkpointValue)} />
                      <Button label="Refresh" variant="secondary" isLoading={checkpointFetching} onClick={() => void refetchCheckpoint()} />
                    </Stack>
                    <Stack gap={1}>
                      <Text type="supporting" color="secondary">Start again from the very first event. Every old event is sent again.</Text>
                      <div><Button label="Start from the first event" variant="destructive" isLoading={savingCheckpoint} onClick={() => askMovePosition(0)} /></div>
                    </Stack>
                  </Stack>
                ) : (
                  <Text color="secondary">There is no event source shared by all organizations, so there is no position to change. Each organization has its own under Event source.</Text>
                )}
              </Panel>
            )}

            <Grid columns={{ minWidth: 300, max: 2 }} gap={5} width="100%">
              <ConfigEditor
                title="Display settings"
                label="Display settings (JSON)"
                text={adminUiConfigText}
                onChange={setAdminUiConfigText}
                failed={adminUiConfigError}
                onRetry={() => void refetchAdminUiConfig()}
                isEditing={adminUiConfigEditable}
                onEditing={setAdminUiConfigEditable}
                onCancel={() => setAdminUiConfigText(JSON.stringify(adminUiConfig, null, 2))}
                onSave={() => askSaveJson('ui')}
              />
              <ConfigEditor
                title="System settings"
                label="System settings (JSON)"
                text={adminSystemConfigText}
                onChange={setAdminSystemConfigText}
                failed={adminSystemConfigError}
                onRetry={() => void refetchAdminSystemConfig()}
                isEditing={adminSystemConfigEditable}
                onEditing={setAdminSystemConfigEditable}
                onCancel={() => setAdminSystemConfigText(JSON.stringify(adminSystemConfig, null, 2))}
                onSave={() => askSaveJson('system')}
              />
            </Grid>
          </Stack>
        </Collapsible>
      )}

      <ConfirmDialog
        isOpen={Boolean(pending)}
        onClose={() => setPending(null)}
        title={pending?.title ?? ''}
        description={pending?.description ?? ''}
        actionLabel={pending?.actionLabel ?? 'Confirm'}
        destructive={pending?.destructive}
        isBusy={pendingBusy}
        onConfirm={runPending}
      />

      <Dialog isOpen={Boolean(diff)} onOpenChange={(open) => { if (!open) setDiff(null); }} aria-label={diff?.title ?? 'Review changes'} purpose="form" width={640} padding={5}>
        <Stack gap={4}>
          <Heading level={2}>{diff?.title}</Heading>
          <Text color="secondary">Check the changes below. They apply at once, to every organization.</Text>
          <Stack gap={3}>
            {diff?.changes.map((change) => (
              <Stack key={change.key} gap={1}>
                <Text weight="semibold">{change.key}</Text>
                <Text type="supporting" color="secondary">Before</Text>
                <CodeBlock code={JSON.stringify(change.before, null, 2) ?? 'not set'} width="100%" isWrapped hasCopyButton={false} />
                <Text type="supporting" color="secondary">After</Text>
                <CodeBlock code={JSON.stringify(change.after, null, 2)} width="100%" isWrapped hasCopyButton={false} />
              </Stack>
            ))}
          </Stack>
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setDiff(null)} />
            <Button label="Apply" variant="primary" isLoading={diffBusy} onClick={() => void runDiff()} />
          </Stack>
        </Stack>
      </Dialog>
    </PageTemplate>
  );
};
