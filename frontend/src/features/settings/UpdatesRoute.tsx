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
import { App, Card, Popconfirm, Table } from '@/components/common/LegacyAntdControls';
import { PageHeader } from '../../components/common';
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
  const { message: messageApi } = App.useApp();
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

  const header = (
    <PageHeader
      title="Updates"
      description="Install a newer version of the gateway, or restart it, from here."
      breadcrumb={[{ label: 'Settings', path: '/settings' }, { label: 'Updates' }]}
      compact
    />
  );

  if (!isSuperAdmin) {
    return (
      <PageTemplate as="main" header={header}>
        <StatePanel glyph="searching" tone="neutral" title="Access restricted" description="Only a platform administrator can update the gateway." />
      </PageTemplate>
    );
  }

  if (isError && !data) {
    return (
      <PageTemplate as="main" header={header}>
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
      <PageTemplate as="main" header={header}>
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
      messageApi.success(started);
      await queryClient.invalidateQueries({ queryKey: ['updates'] });
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'That did not work');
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
      messageApi.error(error instanceof Error ? error.message : 'Could not load the log');
    }
  };

  const behind = data?.behind ?? null;
  const upToDate = behind === 0;
  const working = Boolean(data?.busy);
  const steps = new Map((data?.steps ?? []).map((step) => [step.name, step.status]));
  const unreachable = isError && Boolean(data);

  return (
    <PageTemplate as="main" header={header}>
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

      <Card title="Version" loading={isLoading} className="console-margin-top-3">
        <Text>Running now: {describe(data?.current)}</Text>
        <Text>Latest: {describe(data?.latest)}</Text>
        {upToDate && <StatusBadge label="Up to date" variant="success" size="small" showIcon={false} />}
        {behind !== null && behind > 0 && (
          <StatusBadge label={`${behind} new ${behind === 1 ? 'change' : 'changes'}`} variant="info" size="small" showIcon={false} />
        )}
        {data?.checkedAt && <Text>Last checked: {new Date(data.checkedAt).toLocaleString()}</Text>}
        <AstryxButton label="Check for updates" variant="secondary" isLoading={asking || data?.state === 'checking'} isDisabled={working} onClick={() => void handleCheck()} />
        <AstryxButton label="Refresh" variant="ghost" isLoading={isFetching} onClick={() => void refetch()} />
        {!upToDate && data?.latest?.sha && (
          <Popconfirm
            title="Install the new version now?"
            description="The gateway restarts for about a minute. If the new version is not healthy, it goes back to the current one by itself."
            okText="Update now"
            onConfirm={() => void handleUpdate()}
          >
            <AstryxButton label="Update now" variant="primary" isDisabled={working || asking} />
          </Popconfirm>
        )}
      </Card>

      <Card title="Restart" className="console-margin-top-3">
        <Text>Restarts the gateway without changing anything. It is back in about a minute.</Text>
        <Popconfirm
          title="Restart the gateway now?"
          description="It stops for about a minute and picks up where it left off. Nothing is lost."
          okText="Restart"
          onConfirm={() => void handleRestart()}
        >
          <AstryxButton label="Restart the gateway" variant="secondary" isDisabled={working || asking} />
        </Popconfirm>
      </Card>

      {data?.state === 'applying' || data?.state === 'restarting' || (data?.steps?.length ?? 0) > 0 ? (
        <Card title="Progress" className="console-margin-top-3">
          <Table<{ name: UpdateStep['name'] }>
            size="small"
            rowKey="name"
            pagination={false}
            dataSource={(data?.action === 'restart' ? RESTART_STEPS : UPDATE_STEPS).map((name) => ({ name }))}
            columns={[
              { title: 'Step', render: (_: unknown, row) => <Text>{STEP_LABELS[row.name]}</Text> },
              { title: 'Result', render: (_: unknown, row) => stepBadge(steps.get(row.name)) },
            ]}
          />
          {working && data?.message && <Text>{data.message}</Text>}
        </Card>
      ) : null}

      {data?.commits && data.commits.length > 0 && (
        <Card title="What is new" className="console-margin-top-3">
          {data.commits.map((commit) => (
            <Text key={commit.sha}>{commit.subject}</Text>
          ))}
        </Card>
      )}

      <Card title="Details" className="console-margin-top-3">
        <AstryxButton label="Show the update log" variant="secondary" onClick={() => void handleLog()} />
        {logLines && (logLines.length ? logLines.map((line, index) => <Text key={`${index}-${line}`}>{line}</Text>) : <Text>Nothing logged yet.</Text>)}
      </Card>
    </PageTemplate>
  );
};
