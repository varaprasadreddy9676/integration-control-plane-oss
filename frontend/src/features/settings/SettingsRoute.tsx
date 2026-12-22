import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../app/auth-context';
import { useTenant } from '../../app/tenant-context';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { InlineHint } from '../../components/common/InlineHint';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { Panel } from '../../design-system/primitives';
import { useNotify } from '../../hooks/useNotify';
import {
  clearUIConfigOverride,
  getAdminSystemConfig,
  getAdminUiConfig,
  getCheckpoint,
  getUIConfig,
  getUIConfigOverride,
  listAdminOrgSummaries,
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
      {value ? <Text weight="semibold" type={mono ? 'code' : undefined}>{value}</Text> : <Text color="secondary">Not set</Text>}
    </Stack>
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

export const SettingsRoute = () => {
  const { tenant, orgId, setManualOrgId } = useTenant();
  const { user, impersonate } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';
  const isSuper = user?.role === 'SUPER_ADMIN';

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
  const [adminOrgId, setAdminOrgId] = useState<number | null>(null);
  const [adminUiConfigText, setAdminUiConfigText] = useState('');
  const [adminSystemConfigText, setAdminSystemConfigText] = useState('');
  const [adminSavingUiConfig, setAdminSavingUiConfig] = useState(false);
  const [adminSavingSystemConfig, setAdminSavingSystemConfig] = useState(false);
  const [adminUiConfigEditable, setAdminUiConfigEditable] = useState(false);
  const [adminSystemConfigEditable, setAdminSystemConfigEditable] = useState(false);

  const { data: uiConfig, isLoading: uiConfigLoading, isError: uiConfigError, refetch: refetchUiConfig } = useQuery({
    queryKey: ['uiConfig', user?.role ?? null], queryFn: getUIConfig, enabled: isAdmin, staleTime: 5 * 60 * 1000,
  });
  const { data: uiOverride, isLoading: uiOverrideLoading, refetch: refetchOverride } = useQuery({
    queryKey: ['uiConfigOverride', user?.role ?? null], queryFn: getUIConfigOverride, enabled: isAdmin, staleTime: 5 * 60 * 1000,
  });
  const { data: checkpointData, isLoading: checkpointLoading, refetch: refetchCheckpoint } = useQuery({
    queryKey: ['workerCheckpoint'], queryFn: getCheckpoint, staleTime: 10 * 1000,
  });
  const { data: adminOrgs = [] } = useQuery({ queryKey: ['adminOrgsSummary'], queryFn: listAdminOrgSummaries, enabled: isAdmin, staleTime: 30 * 1000 });
  const { data: adminUiConfig } = useQuery({ queryKey: ['adminUiConfig'], queryFn: getAdminUiConfig, enabled: isAdmin, staleTime: 30 * 1000 });
  const { data: adminSystemConfig } = useQuery({ queryKey: ['adminSystemConfig'], queryFn: getAdminSystemConfig, enabled: isAdmin, staleTime: 30 * 1000 });

  useEffect(() => {
    const config = uiOverride?.notifications?.failureEmailReports || uiConfig?.notifications?.failureEmailReports;
    if (config) {
      setReportEnabled(config.enabled ?? false);
      setIntervalMinutes(config.intervalMinutes ?? 15);
      setLookbackMinutes(config.lookbackMinutes ?? 60);
      setMinFailures(config.minFailures ?? 1);
      setMaxItems(config.maxItems ?? 25);
      setOverrideEmail(config.email ?? '');
    }
    const delay = uiOverride?.worker?.multiActionDelayMs ?? uiConfig?.worker?.multiActionDelayMs;
    if (delay != null) setMultiActionDelayMs(Number(delay));
  }, [uiConfig, uiOverride]);

  useEffect(() => {
    if (checkpointData?.lastProcessedId !== undefined) setCheckpointValue(checkpointData.lastProcessedId);
    else if (checkpointData?.checkpoint?.lastProcessedId !== undefined) setCheckpointValue(checkpointData.checkpoint.lastProcessedId);
  }, [checkpointData]);
  useEffect(() => { if (adminUiConfig) setAdminUiConfigText(JSON.stringify(adminUiConfig, null, 2)); }, [adminUiConfig]);
  useEffect(() => { if (adminSystemConfig) setAdminSystemConfigText(JSON.stringify(adminSystemConfig, null, 2)); }, [adminSystemConfig]);

  const childBranches = tenant?.childEntities || [];
  const hasOverrides = !!uiOverride && Object.keys(uiOverride).length > 0;
  const eventSourceMode: 'kafka' | 'mysql' | 'http' | 'none' = (() => {
    if (!checkpointData) return 'none';
    if (checkpointData.eventSource === 'kafka') return 'kafka';
    if (checkpointData.lastProcessedId !== undefined || checkpointData.checkpoint?.lastProcessedId !== undefined) return 'mysql';
    return 'http';
  })();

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
      await refetchOverride();
      void queryClient.invalidateQueries({ queryKey: ['uiConfigOverride'] });
      notify.success('Alert settings saved');
    } catch {
      notify.error('Failed to save alert settings');
    } finally {
      setSavingAlert(false);
    }
  };

  const loadingAlerts = uiConfigLoading || uiOverrideLoading;

  const askSaveJson = (kind: 'ui' | 'system') => {
    const text = kind === 'ui' ? adminUiConfigText : adminSystemConfigText;
    const current = (kind === 'ui' ? adminUiConfig : adminSystemConfig) as Record<string, unknown> | undefined;
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(text || '{}'); } catch { notify.error('Invalid JSON. Fix the formatting before saving.'); return; }
    const changes = buildConfigDiff(current, parsed);
    if (!changes.length) { notify.info('No changes to save'); return; }
    setDiff({
      title: kind === 'ui' ? 'Apply global UI config?' : 'Apply system config changes?',
      changes,
      run: async () => {
        if (kind === 'ui') {
          setAdminSavingUiConfig(true);
          try { await updateAdminUiConfig(parsed); notify.success('Global UI config updated'); setAdminUiConfigEditable(false); } catch { notify.error('Could not update the global UI config'); } finally { setAdminSavingUiConfig(false); }
        } else {
          setAdminSavingSystemConfig(true);
          try { const response = await updateAdminSystemConfig(parsed); notify.success(response.message); setAdminSystemConfigEditable(false); } catch { notify.error('Could not update the system config'); } finally { setAdminSavingSystemConfig(false); }
        }
      },
    });
  };

  const related: Array<{ label: string; path: string; show: boolean }> = [
    { label: 'Event source configuration', path: '/settings/event-source', show: true },
    { label: 'Sender profiles', path: '/settings/sender-profiles', show: true },
    { label: 'Providers', path: '/settings/providers', show: true },
    { label: 'MySQL shared pool', path: '/settings/mysql-pool', show: isAdmin },
    { label: 'Backups', path: '/settings/backups', show: isSuper },
    { label: 'Updates', path: '/settings/updates', show: isSuper },
    { label: 'Sending', path: '/settings/sending', show: isSuper },
    { label: 'Health check', path: '/settings/health-check', show: isSuper },
    { label: 'User management', path: '/admin/users', show: true },
    { label: 'Audit logs', path: '/admin/audit-logs', show: isAdmin },
  ];

  const requireOrg = (then: (id: number) => void) => {
    if (!adminOrgId) { notify.error('Select or enter an org ID'); return; }
    then(adminOrgId);
  };

  return (
    <PageTemplate
      as="main"
      className="organization-settings-workspace"
      contentClassName="organization-settings-workspace__content"
      title="Organization settings"
      description="Configure alerts, display preferences, and view your organization details."
      summary={[tenant?.region, tenant?.timezone].filter(Boolean).join(' · ')}
    >
      <Grid columns={{ minWidth: 380, max: 2 }} gap={5} width="100%">
        <Stack gap={5}>
          <Panel
            title="Notifications and alerts"
            actions={hasOverrides && (
              <Button
                label="Reset to defaults"
                variant="secondary"
                size="sm"
                isLoading={resettingAlert}
                onClick={() => confirm({
                  title: 'Reset to platform defaults?',
                  description: 'This removes your custom alert settings and restores the defaults set by your platform admin.',
                  actionLabel: 'Reset',
                  run: async () => {
                    setResettingAlert(true);
                    try { await clearUIConfigOverride(); await refetchOverride(); notify.success('Settings reset to platform defaults'); } catch { notify.error('Failed to reset settings'); } finally { setResettingAlert(false); }
                  },
                })}
              />
            )}
          >
            {uiConfigError ? (
              <StatePanel glyph="disrupted" tone="critical" size="compact" title="Could not load alert settings" description="Nothing was changed."
                actions={<Button label="Try again" variant="secondary" onClick={() => void refetchUiConfig()} />} />
            ) : loadingAlerts ? (
              <StatePanel glyph="connecting" tone="busy" title="Loading alert settings" size="compact" />
            ) : (
              <Stack gap={4}>
                <Switch
                  label="Failure email reports"
                  description="Email a digest when integration deliveries fail."
                  value={reportEnabled}
                  isLoading={savingAlert}
                  onChange={async (checked) => { setReportEnabled(checked); await saveAlertSettings({ enabled: checked }); }}
                />
                {reportEnabled && (
                  <>
                    <TextInput
                      label="Report recipient email"
                      description={`Leave empty to use the organization's primary email (${tenant?.tenantEmail || 'none on file'}).`}
                      placeholder={tenant?.tenantEmail || 'alerts@example.com'}
                      value={overrideEmail}
                      onChange={setOverrideEmail}
                    />
                    <Grid columns={{ minWidth: 200, max: 2 }} gap={4} width="100%">
                      <NumberInput label="Check every (minutes)" description="How often the system looks for new failures." min={1} max={120} value={intervalMinutes} onChange={setIntervalMinutes} />
                      <NumberInput label="Scan window (minutes)" description="How far back each check looks." min={15} max={720} value={lookbackMinutes} onChange={setLookbackMinutes} />
                      <NumberInput label="Alert threshold (failures)" description="Fewest failures before a report is sent." min={1} max={100} value={minFailures} onChange={setMinFailures} />
                      <NumberInput label="Most items per report" description="Most failure records in each email." min={1} max={100} value={maxItems} onChange={setMaxItems} />
                    </Grid>
                    <div><Button label="Save alert settings" variant="primary" isLoading={savingAlert} onClick={() => void saveAlertSettings()} /></div>
                  </>
                )}
              </Stack>
            )}
          </Panel>

          <AlertChannelsCard />

          <Panel title="Display and behavior">
            {loadingAlerts ? (
              <StatePanel glyph="connecting" tone="busy" title="Loading display settings" size="compact" />
            ) : (
              <Stack gap={2}>
                <Stack direction="horizontal" gap={2} align="end">
                  <NumberInput
                    label="Default wait between destinations (milliseconds)"
                    description="Used when an integration sends to several destinations and does not set its own wait. Set it per integration under What happens. 0 means no wait."
                    min={0} max={600000} value={multiActionDelayMs} onChange={setMultiActionDelayMs}
                  />
                  <Button
                    label="Save wait" style={{ flexShrink: 0 }}
                    variant="primary"
                    isLoading={savingDelay}
                    onClick={async () => {
                      setSavingDelay(true);
                      try { await updateUIConfigOverride({ worker: { multiActionDelayMs: multiActionDelayMs ?? 0 } }); await refetchOverride(); notify.success('Action delay saved'); } catch { notify.error('Failed to save'); } finally { setSavingDelay(false); }
                    }}
                  />
                </Stack>
                <Text type="supporting" color="secondary">Platform default: {uiConfig?.worker?.multiActionDelayMs ?? 0} ms</Text>
              </Stack>
            )}
          </Panel>

          <Collapsible trigger={<Stack direction="horizontal" gap={2} align="center"><Text weight="semibold">Event processing</Text><Text type="supporting" color="secondary">Advanced</Text></Stack>}>
            <Stack gap={4} paddingBlockStart={3}>
              {checkpointLoading ? (
                <StatePanel glyph="connecting" tone="busy" title="Loading event processing" size="compact" />
              ) : eventSourceMode === 'kafka' ? (
                <>
                  <InlineHint>Kafka manages consumer offsets. Use Kafka admin tools to reset offsets when needed.</InlineHint>
                  <Stack direction="horizontal" gap={5} wrap="wrap">
                    <FieldRow label="Consumer group" value={checkpointData?.consumerGroup} mono />
                    <FieldRow label="Topic" value={checkpointData?.topic} mono />
                    <FieldRow label="Total lag" value={`${checkpointData?.totalLag || 0} messages`} mono />
                  </Stack>
                  {(checkpointData?.partitions?.length ?? 0) > 0 && (
                    <Stack gap={2}>
                      <Text weight="semibold">Partitions</Text>
                      {checkpointData?.partitions?.map((p: any) => (
                        <Stack key={p.partition} direction="horizontal" gap={4} wrap="wrap">
                          <Text weight="semibold">Partition {p.partition}</Text>
                          <Text color="secondary">Offset: <Text as="span">{p.offset}</Text></Text>
                          <Text color="secondary">High watermark: <Text as="span">{p.highWatermark}</Text></Text>
                          <Text color="secondary">Lag: <Text as="span" weight={p.lag > 100 ? 'semibold' : undefined}>{p.lag}</Text></Text>
                        </Stack>
                      ))}
                    </Stack>
                  )}
                  {checkpointData?.error && <Banner status="warning" title="Unable to fetch Kafka consumer group details" description={checkpointData.message} />}
                </>
              ) : eventSourceMode === 'mysql' ? (
                <>
                  <Banner status="warning" title="Resetting this cursor may resend events" description="Setting it to 0 makes the worker reprocess all events from the beginning, which may trigger duplicate deliveries to integrations." />
                  <Stack direction="horizontal" gap={2} align="end" wrap="wrap">
                    <NumberInput
                      label="Processing cursor"
                      description="The ID of the last event row processed. Set to 0 to replay all events from the start."
                      min={0} value={checkpointValue} placeholder="0" onChange={setCheckpointValue}
                    />
                    <Button
                      label="Update"
                      variant="primary"
                      isLoading={savingCheckpoint}
                      onClick={async () => {
                        if (checkpointValue === null) return;
                        setSavingCheckpoint(true);
                        try { await updateCheckpoint(checkpointValue); notify.success('Cursor updated'); await refetchCheckpoint(); } catch { notify.error('Failed to update cursor'); } finally { setSavingCheckpoint(false); }
                      }}
                    />
                    <Button
                      label="Reset to 0"
                      variant="destructive"
                      isLoading={savingCheckpoint}
                      onClick={() => confirm({
                        title: 'Reset cursor to 0?',
                        description: 'The worker will reprocess all events, which may cause duplicate deliveries to your integrations.',
                        actionLabel: 'Reset',
                        destructive: true,
                        run: async () => {
                          setSavingCheckpoint(true);
                          try { setCheckpointValue(0); await updateCheckpoint(0); notify.warning('Cursor reset to 0. The worker will reprocess all events.'); await refetchCheckpoint(); } catch { notify.error('Failed to reset cursor'); } finally { setSavingCheckpoint(false); }
                        },
                      })}
                    />
                  </Stack>
                  <Stack direction="horizontal" gap={3} justify="between" align="center">
                    <FieldRow label="Current value in database" value={checkpointData?.lastProcessedId ?? '—'} mono />
                    <Button label="Refresh" variant="secondary" size="sm" onClick={() => void refetchCheckpoint()} />
                  </Stack>
                </>
              ) : (
                <InlineHint>No cursor management is needed. HTTP push delivers events directly; polling cursors apply only to configured database or Kafka sources.</InlineHint>
              )}
            </Stack>
          </Collapsible>
        </Stack>

        <Stack gap={5}>
          <Panel title="Organization">
            <Stack gap={2}>
              <FieldRow label="Name" value={tenant?.tenantName} />
              <FieldRow label="Org code" value={tenant?.tenantCode} mono />
              <FieldRow label="Org ID" value={tenant?.orgId} mono />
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
                    <Text type="code" color="secondary">{branch.code} · {branch.rid ?? '—'}</Text>
                  </Stack>
                ))}
                {childBranches.length > branchesShown && (
                  <div><Button label={`Show more (${childBranches.length - branchesShown} left)`} variant="secondary" size="sm" onClick={() => setBranchesShown((n) => n + BRANCH_PAGE)} /></div>
                )}
              </Stack>
            </Panel>
          )}

          <Panel title="Related settings">
            <Stack gap={2}>
              {related.filter((item) => item.show).map((item) => (
                <div key={item.path}><Button label={item.label} variant="ghost" size="sm" endContent={<span aria-hidden="true">→</span>} onClick={() => navigate(item.path)} /></div>
              ))}
            </Stack>
          </Panel>
        </Stack>
      </Grid>

      {isAdmin && (
        <Stack gap={5} paddingBlockStart={6}>
          <Divider label="Platform admin settings" />
          <Grid columns={{ minWidth: 380, max: 2 }} gap={5} width="100%">
            <Stack gap={5}>
              <Panel title="Organization scope">
                <Stack gap={3}>
                  <Text color="secondary">Switch the data view to any organization, or start an impersonation session as that organization's admin.</Text>
                  <FieldRow label="Current org context" value={orgId ? String(orgId) : 'None'} mono />
                  <Selector
                    label="Select organization"
                    placeholder="Select organization"
                    value={adminOrgId ? String(adminOrgId) : undefined}
                    options={adminOrgs.map((org) => ({ label: org.name ? `${org.name} (${org.orgId})` : `Org ${org.orgId}`, value: String(org.orgId) }))}
                    onChange={(value) => setAdminOrgId(Number(value))}
                  />
                  <NumberInput label="Or type an org ID" value={adminOrgId} min={1} onChange={setAdminOrgId} isOptional />
                  <Stack direction="horizontal" gap={2} wrap="wrap">
                    <Button
                      label="Set org context"
                      variant="secondary"
                      onClick={() => requireOrg((id) => confirm({
                        title: 'Switch organization context?',
                        description: `Set the view to org ${id}. Unsaved changes may be lost.`,
                        actionLabel: 'Switch',
                        run: () => { setManualOrgId(id); notify.success(`Context set to org ${id}`); },
                      }))}
                    />
                    <Button
                      label="Impersonate org admin"
                      variant="primary"
                      onClick={() => requireOrg((id) => confirm({
                        title: 'Start impersonation session?',
                        description: `You will act as org ${id} until you exit impersonation.`,
                        actionLabel: 'Impersonate',
                        run: async () => { await impersonate(id, 'ORG_ADMIN'); notify.success(`Impersonating org ${id}`); },
                      }))}
                    />
                  </Stack>
                </Stack>
              </Panel>

              <Panel title="Global display settings">
                <Stack gap={3}>
                  <Text color="secondary">Changes apply to all organizations. Must be valid JSON.</Text>
                  <TextArea label="Global UI configuration JSON" value={adminUiConfigText} onChange={setAdminUiConfigText} isDisabled={!adminUiConfigEditable} />
                  <Stack direction="horizontal" gap={2}>
                    <Button label={adminUiConfigEditable ? 'Lock' : 'Unlock editing'} variant="secondary" onClick={() => setAdminUiConfigEditable((v) => !v)} />
                    <Button label="Save" variant="primary" isLoading={adminSavingUiConfig} isDisabled={!adminUiConfigEditable} onClick={() => askSaveJson('ui')} />
                  </Stack>
                </Stack>
              </Panel>
            </Stack>

            <Panel title="System config" actions={<StatusBadge label="Requires restart" variant="warning" />}>
              <Stack gap={3}>
                <Text color="secondary">Only safe fields are exposed here. Changes are written to <Text as="span" type="code">config.json</Text> and take effect after a backend restart.</Text>
                <TextArea label="System configuration JSON" value={adminSystemConfigText} onChange={setAdminSystemConfigText} isDisabled={!adminSystemConfigEditable} />
                <Stack direction="horizontal" gap={2}>
                  <Button label={adminSystemConfigEditable ? 'Lock' : 'Unlock editing'} variant="secondary" onClick={() => setAdminSystemConfigEditable((v) => !v)} />
                  <Button label="Save" variant="primary" isLoading={adminSavingSystemConfig} isDisabled={!adminSystemConfigEditable} onClick={() => askSaveJson('system')} />
                </Stack>
              </Stack>
            </Panel>
          </Grid>
        </Stack>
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
          <Text color="secondary">Review what changes before applying.</Text>
          <Stack gap={3}>
            {diff?.changes.map((change) => (
              <Stack key={change.key} gap={1}>
                <Text weight="semibold">{change.key}</Text>
                <Text type="supporting" color="secondary">Before</Text>
                <pre style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><Text type="code" as="span">{JSON.stringify(change.before, null, 2) ?? 'not set'}</Text></pre>
                <Text type="supporting" color="secondary">After</Text>
                <pre style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><Text type="code" as="span">{JSON.stringify(change.after, null, 2) ?? 'removed'}</Text></pre>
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
