/**
 * Updates
 * /settings/updates
 *
 * Super admins see which version is running, whether a newer one is available, and can install it.
 * The server does the work through its host updater (see docs/guides/UPDATES.md); it checks the new
 * version is healthy and goes back to the old one by itself if it is not.
 */

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banner } from '@astryxdesign/core/Banner';
import { Text } from '@astryxdesign/core/Text';
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { RowTable } from '../../components/common/RowTable';
import { TitledCard } from '../../components/common/TitledCard';
import { useNotify } from '../../hooks/useNotify';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { useAuth } from '../../app/auth-context';
import { subscribeRealtimeEvents } from '../../services/realtime-events';
import {
  applyUpdate,
  checkForUpdates,
  getUpdateLog,
  getUpdates,
  restartGateway,
  type UpdateStep,
  type UpdateVersion,
} from '../../services/api';

const STEP_LABELS: Record<UpdateStep['name'], string> = {
  fetch: 'Download the new version',
  backup: 'Keep a copy to go back to',
  files: 'Install the new files',
  build: 'Build and restart',
  restart: 'Restart the gateway',
  health: 'Check it is healthy',
};
const UPDATE_STEPS: UpdateStep['name'][] = ['fetch', 'backup', 'files', 'build', 'health'];
const RESTART_STEPS: UpdateStep['name'][] = ['restart', 'health'];

const short = (sha?: string | null) => (sha ? sha.slice(0, 8) : 'unknown');

function describe(version?: UpdateVersion | null): string {
  if (!version?.sha) return 'Not known yet';
  const date = version.date ? ` (${new Date(version.date).toLocaleDateString()})` : '';
  return `${short(version.sha)}${version.subject ? `: ${version.subject}` : ''}${date}`;
}

function stepBadge(status: UpdateStep['status'] | undefined) {
  if (status === 'done') return <StatusBadge label="Done" variant="success" size="small" showIcon={false} />;
  if (status === 'running') return <StatusBadge label="Working" variant="info" size="small" showIcon={false} />;
  if (status === 'failed') return <StatusBadge label="Failed" variant="error" size="small" showIcon={false} />;
  return <StatusBadge label="Waiting" variant="neutral" size="small" showIcon={false} />;
}

export const UpdatesRoute = () => {
  const { user } = useAuth();
  const notify = useNotify();
  const [confirm, setConfirm] = useState<'update' | 'restart' | null>(null);
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [logLines, setLogLines] = useState<string[] | null>(null);
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';

  // No polling (project rule): the screen refreshes on Refresh, after your own actions, and when the console
  // reconnects after the gateway restarted during an update.
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['updates'],
    queryFn: getUpdates,
    enabled: isSuperAdmin,
    staleTime: 10_000,
  });

  useEffect(() => {
    const unsubscribe = subscribeRealtimeEvents((event) => {
      if (event.connected) void queryClient.invalidateQueries({ queryKey: ['updates'] });
    });
    return () => {
      unsubscribe();
    };
  }, [queryClient]);

  const header = {
    title: 'Updates',
    description: 'Install a newer version of the gateway, or restart it, from here.',
    breadcrumb: [{ label: 'Settings', path: '/settings' }, { label: 'Updates' }],
    compact: true,
  };

  if (!isSuperAdmin) {
    return (
      <PageTemplate as="main" {...header}>
        <StatePanel glyph="searching" tone="neutral" title="Access restricted" description="Only a platform administrator can update the gateway." />
      </PageTemplate>
    );
  }

  if (isError && !data) {
    return (
      <PageTemplate as="main" {...header}>
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Could not load update information"
          description="Nothing was changed."
          actions={<AstryxButton label="Retry" variant="secondary" isLoading={isFetching} onClick={() => void refetch()} />}
        />
      </PageTemplate>
    );
  }

  if (data && !data.installed) {
    return (
      <PageTemplate as="main" {...header}>
        <StatePanel
          glyph="searching"
          tone="neutral"
          title="Updates are not set up on this server"
          description="The host updater is not installed. Follow docs/guides/UPDATES.md once, then this screen shows new versions."
        />
      </PageTemplate>
    );
  }

  const ask = async (work: () => Promise<unknown>, started: string) => {
    setAsking(true);
    try {
      await work();
      notify.success(started);
      await queryClient.invalidateQueries({ queryKey: ['updates'] });
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'That did not work');
    } finally {
      setAsking(false);
    }
  };

  const handleCheck = () => ask(() => checkForUpdates(), 'Looking for a new version…');
  const handleUpdate = () => ask(() => applyUpdate(data?.latest?.sha ?? ''), 'Update started. The gateway restarts in a moment.');
  const handleRestart = () => ask(() => restartGateway(), 'Restart started. The gateway is back in about a minute.');
  const handleLog = async () => {
    try {
      setLogLines((await getUpdateLog()).lines);
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Could not load the log');
    }
  };

  const behind = data?.behind ?? null;
  const upToDate = behind === 0;
  const working = Boolean(data?.busy);
  const steps = new Map((data?.steps ?? []).map((step) => [step.name, step.status]));
  const unreachable = isError && Boolean(data);

  return (
    <PageTemplate as="main" {...header}>
      {data?.stalled && (
        <Banner
          status="error"
          title="The updater stopped reporting"
          description="An update may have been interrupted. Look at the server before trying again."
        />
      )}
      {unreachable && (
        <Banner status="info" title="Could not reach the gateway" description="It may be restarting for the update. Press Refresh in a moment." />
      )}
      {working && !unreachable && (
        <Banner
          status="info"
          title={data?.state === 'restarting' ? 'A restart is running' : 'An update is running'}
          description="The gateway is unavailable for a short while. Press Refresh to see how far it got."
        />
      )}
      {!working && data?.state === 'succeeded' && (
        <Banner status="success" title={data.action === 'restart' ? 'Restarted' : 'Update installed'} description={data.message ?? undefined} />
      )}
      {!working && data?.state === 'rolled_back' && (
        <Banner
          status="warning"
          title="The update failed, so the previous version is running again"
          description={data.error ?? undefined}
        />
      )}
      {!working && data?.state === 'failed' && (
        <Banner status="error" title={data.message ?? 'The update failed'} description={data.error ?? undefined} />
      )}
      {data?.checkError && !working && (
        <Banner status="warning" title="Could not look for updates" description={data.checkError} />
      )}

      <Stack gap={4}>
        <TitledCard title="Version">
          {isLoading && <Text color="secondary">Loading version information</Text>}
          <Text>Running now: {describe(data?.current)}</Text>
          <Text>Latest: {describe(data?.latest)}</Text>
          <Stack direction="horizontal" gap={2} wrap="wrap" align="center">
            {upToDate && <StatusBadge label="Up to date" variant="success" size="small" showIcon={false} />}
            {behind !== null && behind > 0 && (
              <StatusBadge label={`${behind} new ${behind === 1 ? 'change' : 'changes'}`} variant="info" size="small" showIcon={false} />
            )}
          </Stack>
          {data?.checkedAt && <Text>Last checked: {new Date(data.checkedAt).toLocaleString()}</Text>}
          <Stack direction="horizontal" gap={2} wrap="wrap">
            <AstryxButton label="Check for updates" variant="secondary" isLoading={asking || data?.state === 'checking'} isDisabled={working} onClick={() => void handleCheck()} />
            <AstryxButton label="Refresh" variant="ghost" isLoading={isFetching} onClick={() => void refetch()} />
            {!upToDate && data?.latest?.sha && (
              <AstryxButton label="Update now" variant="primary" isDisabled={working || asking} onClick={() => setConfirm('update')} />
            )}
          </Stack>
        </TitledCard>

        <TitledCard title="Restart">
          <Text>Restarts the gateway without changing anything. It is back in about a minute.</Text>
          <div>
            <AstryxButton label="Restart the gateway" variant="secondary" isDisabled={working || asking} onClick={() => setConfirm('restart')} />
          </div>
        </TitledCard>

        {data?.state === 'applying' || data?.state === 'restarting' || (data?.steps?.length ?? 0) > 0 ? (
          <TitledCard title="Progress">
            <RowTable<{ name: UpdateStep['name'] }>
              label="Update progress"
              rowKey={(row) => row.name}
              rows={(data?.action === 'restart' ? RESTART_STEPS : UPDATE_STEPS).map((name) => ({ name }))}
              columns={[
                { key: 'step', header: 'Step', render: (row) => <Text>{STEP_LABELS[row.name]}</Text> },
                { key: 'result', header: 'Result', width: '8rem', render: (row) => stepBadge(steps.get(row.name)) },
              ]}
            />
            {working && data?.message && <Text>{data.message}</Text>}
          </TitledCard>
        ) : null}

        {data?.commits && data.commits.length > 0 && (
          <TitledCard title="What is new">
            {data.commits.map((commit) => (
              <Text key={commit.sha}>{commit.subject}</Text>
            ))}
          </TitledCard>
        )}

        <TitledCard title="Details">
          <div>
            <AstryxButton label="Show the update log" variant="secondary" onClick={() => void handleLog()} />
          </div>
          {logLines && (logLines.length ? logLines.map((line, index) => <Text key={`${index}-${line}`}>{line}</Text>) : <Text>Nothing logged yet.</Text>)}
        </TitledCard>
      </Stack>

      <ConfirmDialog
        isOpen={confirm === 'update'}
        onClose={() => setConfirm(null)}
        title="Install the new version now?"
        description="The gateway restarts for about a minute. If the new version is not healthy, it goes back to the current one by itself."
        actionLabel="Update now"
        onConfirm={() => { setConfirm(null); void handleUpdate(); }}
      />
      <ConfirmDialog
        isOpen={confirm === 'restart'}
        onClose={() => setConfirm(null)}
        title="Restart the gateway now?"
        description="It stops for about a minute and picks up where it left off. Nothing is lost."
        actionLabel="Restart"
        onConfirm={() => { setConfirm(null); void handleRestart(); }}
      />
    </PageTemplate>
  );
};
