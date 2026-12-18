import { PageTemplate } from '../../components/common/PageTemplate';
import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useAuth } from '../../app/auth-context';
import { useGatewayHealth } from '../system-status/useGatewayHealth';
import type { ComponentAction, ComponentsAvailability } from '../../services/api';
import { downloadComponentBackup, getComponentsAvailability, runComponentAction } from '../../services/api';
import { confirmAction } from '../../utils/confirm-action';

type Backup = { name: string; sizeBytes: number; modifiedAt: string };
type AgentService = { Service?: string; State?: string; Health?: string };
type ActionResult = Record<string, unknown>;

const manual: Record<ComponentAction, string> = {
  status: 'cd /opt/icp && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml ps',
  'clickhouse.enable': 'cd /opt/icp && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d clickhouse',
  'clickhouse.disable': 'cd /opt/icp && sed -i.bak "s/^LOGS_STORE=.*/LOGS_STORE=mongo/" .env && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml stop clickhouse && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --no-deps backend',
  'clickhouse.rebuild': 'cd /opt/icp && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec backend node scripts/clickhouse-backfill.js --rate 500 && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec backend node scripts/clickhouse-verify.js --sample 50',
  'backups.on': 'cd /opt/icp && sed -i "s/^DEMO_BACKUPS_ENABLED=.*/DEMO_BACKUPS_ENABLED=true/" .env && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --force-recreate ops-agent',
  'backups.off': 'cd /opt/icp && sed -i "s/^DEMO_BACKUPS_ENABLED=.*/DEMO_BACKUPS_ENABLED=false/" .env && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --force-recreate ops-agent',
  'backups.run': 'sudo /opt/icp/deploy/demo/backup.sh',
  'backups.list': 'ls -lh /opt/icp/backups',
  'update.check': 'cd /opt/icp && git fetch origin && git log --oneline HEAD..origin/$(sed -n "s/^DEMO_GIT_REF=//p" .env)',
  'update.apply': 'sudo /opt/icp/deploy/demo/update.sh',
  'restart.backend': 'cd /opt/icp && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml restart backend',
  'restart.stage-runner': 'cd /opt/icp && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml restart stage-runner',
  'restart.clickhouse': 'cd /opt/icp && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml restart clickhouse',
  'restart.mongodb': 'cd /opt/icp && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml restart mongodb',
  'reset-demo-data': 'sudo /opt/icp/deploy/demo/reset-demo.sh --yes',
  'fix.stage-runner-memory': 'cd /opt/icp && printf "DEMO_STAGE_MEMORY_MB=256\\n" >> .env && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --no-deps stage-runner backend',
};

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : 'The operation failed.';
  return `${message} Check the suggested command or run sudo /opt/icp/deploy/demo/doctor.sh.`;
}

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function ComponentsRoute() {
  const { user } = useAuth();
  const { data: health } = useGatewayHealth(user?.role);
  const [availability, setAvailability] = useState<ComponentsAvailability | null>(null);
  const [services, setServices] = useState<AgentService[]>([]);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [update, setUpdate] = useState<ActionResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [showManual, setShowManual] = useState(false);

  const refresh = useCallback(async () => {
    const next = await getComponentsAvailability();
    setAvailability(next);
    if (!next.enabled) return;
    const [statusResult, backupResult] = await Promise.all([
      runComponentAction<{ services: AgentService[]; backupsEnabled?: boolean; clickhouseEnabled?: boolean }>('status'),
      runComponentAction<{ backups: Backup[] }>('backups.list'),
    ]);
    setAvailability({ ...next, backupsEnabled: statusResult.result.backupsEnabled ?? next.backupsEnabled, clickhouseEnabled: statusResult.result.clickhouseEnabled ?? next.clickhouseEnabled });
    setServices(statusResult.result.services || []);
    setBackups(backupResult.result.backups || []);
  }, []);

  useEffect(() => {
    if (user?.role !== 'SUPER_ADMIN') return;
    void refresh().catch((caught) => setError(errorText(caught)));
  }, [refresh, user?.role]);

  if (user?.role !== 'SUPER_ADMIN') {
    return (
      <PageTemplate title="Components" breadcrumb={[{ label: 'Administration' }]}>
        <Text>Components are available to super admins only.</Text>
      </PageTemplate>
    );
  }
  const check = health?.checks || {};
  const clickhouse = check.clickhouse?.status || (availability?.clickhouseEnabled ? 'unknown' : 'disabled');
  const lag = Number(check.logCopyLag?.seconds ?? health?.logShipper?.lagSeconds);
  const clickhouseLabel = clickhouse === 'disabled' ? 'Disabled' : clickhouse === 'warning' || clickhouse === 'critical' ? 'Degraded · MongoDB is serving log reads' : clickhouse === 'healthy' ? 'Enabled and connected' : 'Status unavailable';

  const perform = async (action: ComponentAction, title: string, risk: string, params?: Record<string, string>) => {
    if (!availability?.enabled) { setNotice(`Actions are turned off on this install. Manual command: ${manual[action]}`); return; }
    if (action === 'reset-demo-data') {
      if (!(await confirmAction({ title, content: risk, okText: 'Reset', isDanger: true, requireText: 'RESET' }))) return;
    } else if (!(await confirmAction({ title, content: risk }))) return;
    setBusy(action); setNotice(''); setError('');
    try {
      const result = await runComponentAction<ActionResult>(action, action === 'reset-demo-data' ? 'RESET' : undefined, params);
      const output = typeof result.result.output === 'string' ? result.result.output : `${action} completed.`;
      setNotice(output.trim().slice(-1200));
      if (action === 'update.check') setUpdate(result.result);
      await refresh().catch(() => undefined);
    } catch (caught) { setError(errorText(caught)); }
    finally { setBusy(null); }
  };

  const download = async (backup: Backup) => {
    if (!(await confirmAction({ title: `Download backup ${backup.name}?`, content: 'It contains a MongoDB database archive. Store it securely.', okText: 'Download' }))) return;
    setBusy('backups.download'); setError('');
    try {
      const blob = await downloadComponentBackup(backup.name);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = url; link.download = backup.name; link.click(); URL.revokeObjectURL(url);
      setNotice(`Downloaded ${backup.name}.`);
    } catch (caught) { setError(errorText(caught)); }
    finally { setBusy(null); }
  };

  const stateBadge = (status: string) => <Badge label={status} variant={status === 'healthy' || status === 'running' ? 'success' : status === 'warning' || status === 'degraded' ? 'warning' : status === 'critical' ? 'error' : 'neutral'} />;
  const actionButton = (action: ComponentAction, label: string, risk: string, variant: 'primary' | 'secondary' | 'destructive' = 'secondary') => <Stack gap={1} hAlign="start"><Button label={label} variant={variant} isLoading={busy === action} onClick={() => void perform(action, label, risk)} />{availability && !availability.enabled && showManual && <Text type="supporting">Manual command: {manual[action]}</Text>}</Stack>;
  const statusFor = (service: string) => {
    const found = services.find((item) => item.Service === service);
    return found?.Health || found?.State || (service === 'clickhouse' && clickhouse === 'disabled' ? 'disabled' : 'unknown');
  };
  const serviceLabel = (service: string) => service === 'stage-runner' ? 'Step runner' : service === 'mongodb' ? 'MongoDB' : service === 'clickhouse' ? 'ClickHouse' : 'Backend';

  return (
    <PageTemplate title="Components" description="Check services, backups, updates, and recovery actions for this install." breadcrumb={[{ label: 'Administration' }]}>
    <Stack gap={4} className="components-route">
      {availability && !availability.enabled && <Card padding={3} variant="default"><Stack direction="horizontal" wrap="wrap" hAlign="between" vAlign="center" gap={2}><Text>Actions are turned off on this install. Each action has a command you can run on the server instead.</Text><Button label={showManual ? 'Hide the manual commands' : 'Show the manual commands'} variant="ghost" onClick={() => setShowManual((value) => !value)} /></Stack></Card>}
      {notice && <Text role="status" aria-live="polite">{notice}</Text>}
      {error && <Text role="alert">{error}</Text>}

      <Card padding={4} variant="default"><Stack gap={3}>
        <Stack direction="horizontal" wrap="wrap" hAlign="between" vAlign="center"><Heading level={2}>ClickHouse</Heading>{stateBadge(clickhouse === 'healthy' ? 'healthy' : clickhouse === 'warning' ? 'degraded' : clickhouse)}</Stack>
        <Text>MongoDB remains the system of record. ClickHouse is a searchable copy; deliveries continue if it is unavailable.</Text>
        <Text type="supporting">{clickhouseLabel}{Number.isFinite(lag) ? ` · log copy lag ${Math.max(0, Math.round(lag / 60))} min` : ''}</Text>
        <Stack direction="horizontal" wrap="wrap" gap={2}>
          {availability?.clickhouseEnabled ? actionButton('clickhouse.disable', 'Disable ClickHouse', 'Switch log reads to MongoDB and stop ClickHouse. The MongoDB source data stays in place.') : actionButton('clickhouse.enable', 'Enable ClickHouse', 'Start ClickHouse, copy and verify the existing logs, then switch reads. It needs about 1 GB extra RAM; if a step fails, reads stay on MongoDB.')}
          {actionButton('clickhouse.rebuild', 'Rebuild log copy', 'Backfill the log copy, verify counts and samples, then switch log reads to ClickHouse.')}
        </Stack>
      </Stack></Card>

      <Card padding={4} variant="default"><Stack gap={3}>
        <Stack direction="horizontal" wrap="wrap" hAlign="between" vAlign="center"><Heading level={2}>Backups</Heading>{stateBadge(availability?.backupsEnabled ? 'enabled' : 'disabled')}</Stack>
        <Text>Nightly MongoDB archives are stored under /opt/icp/backups and kept for seven days.</Text>
        <Stack direction="horizontal" wrap="wrap" gap={2}>
          {availability?.backupsEnabled ? actionButton('backups.off', 'Turn backups off', 'Disable the scheduled backup job. You can still create a one-time backup.') : actionButton('backups.on', 'Turn backups on', 'Enable the nightly backup job. Backups use local disk space.')}
          {actionButton('backups.run', 'Back up now', 'Create and verify a compressed MongoDB archive. This uses CPU and disk space.')}
          {actionButton('backups.list', 'Refresh backup list', 'Read the available backup names and sizes.')}
        </Stack>
        {backups.length ? <ul aria-label="Recent backups">{backups.map((backup) => <li key={backup.name}><Text>{backup.name} · {formatBytes(backup.sizeBytes)} · {new Date(backup.modifiedAt).toLocaleString()}</Text><Button label={`Download ${backup.name}`} variant="ghost" isLoading={busy === 'backups.download'} onClick={() => void download(backup)} /></li>)}</ul> : <Text>No recent backups are listed.</Text>}
        {!availability?.enabled && showManual && <Text type="supporting">Manual download: ls -lh /opt/icp/backups && sudo cp /opt/icp/backups/&lt;backup-file&gt; .</Text>}
      </Stack></Card>

      <Card padding={4} variant="default"><Stack gap={3}>
        <Stack direction="horizontal" wrap="wrap" hAlign="between" vAlign="center"><Heading level={2}>Updates</Heading>{stateBadge(update?.updateAvailable ? 'update available' : 'not checked')}</Stack>
        <Text>Check the configured update channel, review the commit list, then apply it with the health check and rollback path.</Text>
        <Stack direction="horizontal" wrap="wrap" gap={2}>
          {actionButton('update.check', 'Check for updates', 'Compare the installed commit with the configured update channel. This reads the remote Git ref.')}
          {actionButton('update.apply', 'Apply update', 'Fetch the configured update, rebuild services, and roll back if the health check fails.', 'primary')}
        </Stack>
        {update && <Text type="supporting">Installed {String(update.installed || '')} · available {String(update.latest || '')}{update.changes ? `\n${String(update.changes)}` : ''}</Text>}
      </Stack></Card>

      <Card padding={4} variant="default"><Stack gap={3}>
        <Heading level={2}>Services</Heading>
        {(['backend', 'stage-runner', 'clickhouse', 'mongodb'] as const).map((service) => <Stack key={service} direction="horizontal" wrap="wrap" hAlign="between" vAlign="center" gap={2}><Text>{serviceLabel(service)}</Text>{stateBadge(statusFor(service))}{actionButton(`restart.${service}` as ComponentAction, `Restart ${serviceLabel(service)}`, service === 'mongodb' ? 'Restart MongoDB. Deliveries and API requests may pause while the database recovers.' : `Restart ${serviceLabel(service)}. In-flight work may pause briefly.`)}</Stack>)}
        {check.stageRunner?.status === 'critical' && actionButton('fix.stage-runner-memory', 'Fix runner memory', 'Raise the step memory cap to 256 MiB, give the step runner up to 1.5 GiB of RAM, then restart the runner and backend.', 'primary')}
        <Text>Reset confirmation requires typing RESET. Active super-admin accounts stay; trial organizations and their data are removed.</Text>
        <Button label="Reset demo data" variant="destructive" isLoading={busy === 'reset-demo-data'} onClick={() => void perform('reset-demo-data', 'Reset demo data', 'Remove organizations and trial data. Active super-admin accounts remain. This cannot be undone.')} />
      </Stack></Card>
    </Stack>
    </PageTemplate>
  );
}
