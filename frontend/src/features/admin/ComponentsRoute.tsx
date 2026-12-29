/**
 * Services
 * /admin/components
 *
 * Super admins see the services this gateway runs on and restart a single one. Updates and restarting
 * the gateway live on /settings/updates, backups on /settings/backups.
 */

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useAuth } from '../../app/auth-context';
import { LoadingState } from '../../components/common/ConsoleStates';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { TitledCard } from '../../components/common/TitledCard';
import { useNotify } from '../../hooks/useNotify';
import type { ComponentAction, ComponentsAvailability } from '../../services/api';
import { downloadComponentBackup, getComponentsAvailability, runComponentAction } from '../../services/api';
import { confirmAction } from '../../utils/confirm-action';
import { formatDateTime } from '../../utils/format';
import { useGatewayHealth } from '../system-status/useGatewayHealth';

type Backup = { name: string; sizeBytes: number; modifiedAt: string };
type AgentService = { Service?: string; State?: string; Health?: string };
type ServiceKey = 'backend' | 'stage-runner' | 'clickhouse' | 'mongodb';

interface ActionSpec {
  /** The button's name, and what it is called next to its command. */
  label: string;
  /** What the person confirms. */
  effect: string;
  /** Said only after the server reports that it finished. */
  done: string;
  /** The same work by hand, run in the gateway's folder on the server. */
  command: string;
  variant?: 'primary' | 'secondary' | 'destructive';
}

const COMPOSE = 'docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml';
const SERVICE_LABEL: Record<ServiceKey, string> = { backend: 'Backend', 'stage-runner': 'Script runner', clickhouse: 'ClickHouse', mongodb: 'MongoDB' };

const restartSpec = (service: ServiceKey, effect: string): ActionSpec => ({
  label: `Restart ${SERVICE_LABEL[service]}`, effect, done: `${SERVICE_LABEL[service]} was restarted.`, command: `${COMPOSE} restart ${service}`,
});

const ACTIONS = {
  'clickhouse.enable': {
    label: 'Turn on ClickHouse',
    effect: 'This starts ClickHouse, copies the existing logs into it, checks the copy and then reads logs from it. It needs about 1 GB more memory. If a step fails, logs are still read from MongoDB.',
    done: 'ClickHouse is on.',
    command: `${COMPOSE} up -d clickhouse`,
  },
  'clickhouse.disable': {
    label: 'Turn off ClickHouse',
    effect: 'Logs are read from MongoDB again and ClickHouse stops. Searching old logs can be slower. No logs are lost.',
    done: 'ClickHouse is off. Logs are read from MongoDB.',
    command: `sed -i.bak "s/^LOGS_STORE=.*/LOGS_STORE=mongo/" .env && ${COMPOSE} stop clickhouse && ${COMPOSE} up -d --no-deps backend`,
  },
  'clickhouse.rebuild': {
    label: 'Copy the logs again',
    effect: 'This copies all logs from MongoDB to ClickHouse again, checks the copy and then reads logs from ClickHouse. It can take a while and uses extra processing power.',
    done: 'The logs were copied to ClickHouse again and checked.',
    command: `${COMPOSE} exec backend node scripts/clickhouse-backfill.js --rate 500 && ${COMPOSE} exec backend node scripts/clickhouse-verify.js --sample 50`,
  },
  'backups.on': {
    label: 'Turn on nightly database copies',
    effect: 'A copy of the database is made on this server every night and kept for seven days. It uses disk space.',
    done: 'Nightly database copies are on.',
    command: `sed -i "s/^DEMO_BACKUPS_ENABLED=.*/DEMO_BACKUPS_ENABLED=true/" .env && ${COMPOSE} up -d --force-recreate ops-agent`,
  },
  'backups.off': {
    label: 'Turn off nightly database copies',
    effect: 'No new copies are made at night. The backups on the Backups page are not affected.',
    done: 'Nightly database copies are off.',
    command: `sed -i "s/^DEMO_BACKUPS_ENABLED=.*/DEMO_BACKUPS_ENABLED=false/" .env && ${COMPOSE} up -d --force-recreate ops-agent`,
  },
  'backups.run': {
    label: 'Make a copy now',
    effect: 'This makes and checks a copy of the database on this server. It uses processing power and disk space while it runs.',
    done: 'The database copy was made and checked.',
    command: 'sudo ./deploy/demo/backup.sh',
  },
  'restart.backend': restartSpec('backend', 'The console and deliveries stop for a short while. Work that was running continues afterwards.'),
  'restart.stage-runner': restartSpec('stage-runner', 'Integration scripts wait until it is back.'),
  'restart.clickhouse': restartSpec('clickhouse', 'Log searches may be slower or incomplete until it is back. Deliveries continue.'),
  'restart.mongodb': restartSpec('mongodb', 'The whole gateway waits for the database: the console and deliveries stop until it is back.'),
  'fix.stage-runner-memory': {
    label: 'Give scripts more memory',
    effect: 'The memory limit of one script becomes 256 MB, and the script runner may use up to 1.5 GB. The script runner and the backend restart.',
    done: 'Scripts have more memory. The script runner and backend were restarted.',
    command: `printf "DEMO_STAGE_MEMORY_MB=256\\n" >> .env && ${COMPOSE} up -d --no-deps stage-runner backend`,
    variant: 'primary',
  },
  'reset-demo-data': {
    label: 'Reset demo data',
    effect: 'All organizations and their data are removed from this server. Active platform administrators keep their accounts. This cannot be undone.',
    done: 'The demo data was reset.',
    command: 'sudo ./deploy/demo/reset-demo.sh --yes',
    variant: 'destructive',
  },
} satisfies Partial<Record<ComponentAction, ActionSpec>>;
type Action = keyof typeof ACTIONS;

const SERVICE_STATE: Record<string, { label: string; variant: 'success' | 'warning' | 'error' | 'neutral' }> = {
  healthy: { label: 'Running', variant: 'success' },
  running: { label: 'Running', variant: 'success' },
  starting: { label: 'Starting', variant: 'warning' },
  restarting: { label: 'Restarting', variant: 'warning' },
  unhealthy: { label: 'Has a problem', variant: 'error' },
  exited: { label: 'Stopped', variant: 'error' },
  dead: { label: 'Stopped', variant: 'error' },
};

/** These restart the backend, which answers this page: the connection can drop before the result arrives. */
const RESTARTS_BACKEND: Action[] = ['clickhouse.enable', 'clickhouse.disable', 'clickhouse.rebuild', 'restart.backend', 'fix.stage-runner-memory'];
const resultLost = (action: Action, error: unknown) =>
  error instanceof Error && (error.name === 'TimeoutError' || (error.name === 'NetworkError' && RESTARTS_BACKEND.includes(action)));

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The server did not answer.');

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** An action's command, shown on request where the console may not run it. */
function ManualCommand({ action }: { action: Action }) {
  const [shown, setShown] = useState(false);
  const { label, command } = ACTIONS[action];
  return (
    <Stack gap={2}>
      <Stack direction="horizontal" wrap="wrap" gap={2} align="center" justify="between">
        <Text>{label}</Text>
        <Button label={shown ? 'Hide command' : 'Show command'} aria-label={`${shown ? 'Hide' : 'Show'} command: ${label}`} variant="secondary" size="sm" onClick={() => setShown((value) => !value)} />
      </Stack>
      {shown && <CodeBlock code={command} language="bash" hasCopyButton isWrapped width="100%" />}
    </Stack>
  );
}

export function ComponentsRoute() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const notify = useNotify();
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const { data: health } = useGatewayHealth(user?.role);
  const [availability, setAvailability] = useState<ComponentsAvailability | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [services, setServices] = useState<AgentService[] | null>(null);
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ title: string; description: string; status?: 'info' | 'error' } | null>(null);

  const refresh = useCallback(async () => {
    setLoadFailed(false);
    try {
      const next = await getComponentsAvailability();
      setAvailability((previous) => previous ?? next);
      if (!next.enabled) { setAvailability(next); return; }
      // Each is shown on its own: a failed list of copies must not hide the services.
      const [status, copies] = await Promise.allSettled([
        runComponentAction<{ services: AgentService[]; backupsEnabled?: boolean; clickhouseEnabled?: boolean }>('status'),
        runComponentAction<{ backups: Backup[] }>('backups.list'),
      ]);
      const found = status.status === 'fulfilled' ? status.value.result : null;
      setAvailability({ ...next, backupsEnabled: found?.backupsEnabled ?? next.backupsEnabled, clickhouseEnabled: found?.clickhouseEnabled ?? next.clickhouseEnabled });
      setServices(found ? found.services || [] : null);
      setBackups(copies.status === 'fulfilled' ? copies.value.result.backups || [] : null);
      if (!found) setFailure({ title: 'Could not read the state of the services', description: 'The states below are not known. Nothing was changed.' });
    } catch { setLoadFailed(true); }
  }, []);

  useEffect(() => {
    if (isSuperAdmin) void refresh();
  }, [refresh, isSuperAdmin]);

  const header = { title: 'Services', description: 'See the services this gateway runs on and restart a single one.' };

  if (!isSuperAdmin) {
    return (
      <PageTemplate {...header}>
        <StatePanel glyph="searching" tone="neutral" title="Access restricted" description="Only a platform administrator can manage services." />
      </PageTemplate>
    );
  }
  if (loadFailed && !availability) {
    return (
      <PageTemplate {...header}>
        <StatePanel glyph="disrupted" tone="critical" title="Could not load the services" description="Nothing was changed." actions={<Button label="Try again" variant="secondary" onClick={() => void refresh()} />} />
      </PageTemplate>
    );
  }
  if (!availability) return <PageTemplate {...header}><LoadingState /></PageTemplate>;

  const canAct = availability.enabled;
  const check = health?.checks || {};
  const clickhouse: string = check.clickhouse?.status || (availability.clickhouseEnabled ? 'unknown' : 'disabled');
  const lagSeconds = Number(check.logCopyLag?.seconds ?? health?.logShipper?.lagSeconds);
  const clickhouseText = clickhouse === 'disabled' ? 'It is off. Logs are read from MongoDB.'
    : clickhouse === 'healthy' ? 'It is on and connected.'
      : clickhouse === 'warning' || clickhouse === 'critical' ? 'It has a problem, so logs are read from MongoDB for now. Restart ClickHouse below; if that does not help, copy the logs again.'
        : 'Its state is not known right now.';
  const clickhouseBadge = clickhouse === 'healthy' ? <StatusBadge label="On" variant="success" />
    : clickhouse === 'disabled' ? <StatusBadge label="Off" variant="neutral" />
      : clickhouse === 'warning' || clickhouse === 'critical' ? <StatusBadge label="Has a problem" variant="warning" />
        : <StatusBadge label="Not known" variant="neutral" />;

  const perform = async (action: Action) => {
    const { label, effect, done, variant }: ActionSpec = ACTIONS[action];
    const isReset = action === 'reset-demo-data';
    if (!(await confirmAction({ title: `${label}?`, content: effect, okText: isReset ? 'Reset' : label, isDanger: variant === 'destructive', requireText: isReset ? 'RESET' : undefined }))) return;
    setBusy(action);
    setFailure(null);
    try {
      await runComponentAction(action, isReset ? 'RESET' : undefined);
      notify.success(done);
      await refresh();
    } catch (error) {
      if (resultLost(action, error)) {
        setFailure({ status: 'info', title: `The result of “${label}” is not known yet`, description: 'The server may still be working on it, or restarting. Press Refresh in a few minutes to see the current state.' });
      } else setFailure({ title: `“${label}” did not finish`, description: `${errorText(error)} Check the state below before you try again.` });
    } finally { setBusy(null); }
  };

  const download = async (backup: Backup) => {
    if (!(await confirmAction({ title: `Download ${backup.name}?`, content: 'The file holds the whole database, including patient data in deliveries. Store it securely.', okText: 'Download' }))) return;
    setBusy(backup.name);
    setFailure(null);
    try {
      const url = URL.createObjectURL(await downloadComponentBackup(backup.name));
      const link = document.createElement('a');
      link.href = url;
      link.download = backup.name;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) { setFailure({ title: `Could not download ${backup.name}`, description: errorText(error) }); }
    finally { setBusy(null); }
  };

  const actions = (...names: Action[]) => (canAct ? (
    <Stack direction="horizontal" wrap="wrap" gap={2}>
      {names.map((name) => {
        const spec: ActionSpec = ACTIONS[name];
        return <Button key={name} label={spec.label} variant={spec.variant ?? 'secondary'} isLoading={busy === name} isDisabled={busy !== null && busy !== name} onClick={() => void perform(name)} />;
      })}
    </Stack>
  ) : (
    <Collapsible defaultIsOpen={false} trigger={<Text weight="semibold">For server administrators</Text>}>
      <Stack gap={3} paddingBlockStart={3}>
        <Text type="supporting" color="secondary">Run these in the folder where the gateway is installed. They are written for the Docker Compose files in deploy/demo; other installs need their own file names.</Text>
        {names.map((name) => <ManualCommand key={name} action={name} />)}
      </Stack>
    </Collapsible>
  ));

  const stateOf = (service: ServiceKey) => {
    const found = services?.find((item) => item.Service === service);
    if (!found && service === 'clickhouse' && clickhouse === 'disabled') return <StatusBadge label="Off" variant="neutral" />;
    const state = SERVICE_STATE[(found?.Health || found?.State || '').toLowerCase()] ?? { label: 'Not known', variant: 'neutral' as const };
    return <StatusBadge label={state.label} variant={state.variant} />;
  };
  const restarts: Action[] = ['restart.backend', 'restart.stage-runner', 'restart.clickhouse', 'restart.mongodb'];
  const scriptsNeedMemory = check.stageRunner?.status === 'critical';

  return (
    <PageTemplate {...header}>
      <Stack gap={4} className="components-route">
        {!canAct && <Banner status="info" title="This console cannot restart services on this server" description="Someone with access to the server can do it. Each part below has the commands." />}
        {failure && <Banner status={failure.status ?? 'error'} title={failure.title} description={failure.description} endContent={<Button label="Refresh" variant="secondary" size="sm" onClick={() => { setFailure(null); void refresh(); }} />} />}

        <TitledCard title="Services">
          {canAct ? (Object.keys(SERVICE_LABEL) as ServiceKey[]).map((service) => (
            <Stack key={service} direction="horizontal" wrap="wrap" justify="between" align="center" gap={2}>
              <Stack direction="horizontal" gap={2} align="center"><Text>{SERVICE_LABEL[service]}</Text>{stateOf(service)}</Stack>
              {actions(`restart.${service}`)}
            </Stack>
          )) : (
            <>
              <Text>The gateway runs on four services: the backend, the script runner, MongoDB and, if it is on, ClickHouse. Their state is on the System status page.</Text>
              <div><Button label="Open System status" variant="secondary" onClick={() => navigate('/admin/system-status')} /></div>
              {actions(...restarts)}
            </>
          )}
          {scriptsNeedMemory && (
            <>
              <Text>The script runner has a problem. Integration scripts may fail. If restarting it does not help, give scripts more memory.</Text>
              {actions('fix.stage-runner-memory')}
            </>
          )}
        </TitledCard>

        <TitledCard title="ClickHouse" actions={clickhouseBadge}>
          <Text>ClickHouse holds a second copy of the logs that is faster to search. MongoDB keeps the originals, and deliveries continue without ClickHouse.</Text>
          <Text>{clickhouseText}{clickhouse !== 'disabled' && lagSeconds >= 60 ? ` The copy is ${Math.round(lagSeconds / 60)} min behind.` : ''}</Text>
          {actions(availability.clickhouseEnabled ? 'clickhouse.disable' : 'clickhouse.enable', 'clickhouse.rebuild')}
        </TitledCard>

        <TitledCard title="Updates and restart">
          <Text>Installing a new version and restarting the gateway have their own page.</Text>
          <div><Button label="Open Updates and restart" variant="secondary" onClick={() => navigate('/settings/updates')} /></div>
        </TitledCard>

        <TitledCard title="Backups">
          <Text>Backups have their own page. That is the main place to set them up, check them and restore.</Text>
          <div><Button label="Go to Backups" variant="secondary" onClick={() => navigate('/settings/backups')} /></div>
          {canAct && (
            <Collapsible defaultIsOpen={false} trigger={<Text weight="semibold">Extra database copies on this server</Text>}>
              <Stack gap={3} paddingBlockStart={3}>
                <Text>{`Besides the backups on the Backups page, this server can keep its own nightly copies of the database for seven days. They are ${availability.backupsEnabled ? 'on' : 'off'}.`}</Text>
                {actions(availability.backupsEnabled ? 'backups.off' : 'backups.on', 'backups.run')}
                {backups === null ? <Text role="alert">Could not read the list of copies. Refresh the page to try again.</Text>
                  : backups.length === 0 ? <Text>There are no copies yet.</Text>
                    : (
                      <ul aria-label="Database copies on this server">
                        {backups.map((backup) => (
                          <li key={backup.name}>
                            <Text>{backup.name} · {formatBytes(backup.sizeBytes)} · {formatDateTime(backup.modifiedAt)}</Text>
                            <Button label={`Download ${backup.name}`} variant="ghost" isLoading={busy === backup.name} onClick={() => void download(backup)} />
                          </li>
                        ))}
                      </ul>
                    )}
              </Stack>
            </Collapsible>
          )}
        </TitledCard>

        <TitledCard title="Demo server">
          <Collapsible defaultIsOpen={false} trigger={<Text weight="semibold">Reset the demo data</Text>}>
            <Stack gap={3} paddingBlockStart={3}>
              <Text>Only for a demo server. It removes all organizations and their data. Active platform administrators keep their accounts.</Text>
              {actions('reset-demo-data')}
            </Stack>
          </Collapsible>
        </TitledCard>
      </Stack>
    </PageTemplate>
  );
}
