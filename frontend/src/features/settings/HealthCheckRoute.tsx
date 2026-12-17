/**
 * Health check
 * /settings/health-check
 *
 * Super admins run the post-restart check from the console: are the workers running, do the event sources
 * move, can every stored credential be read, does a test delivery go through. Results are kept, so they
 * are still here after the restart they were meant to check.
 */

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banner } from '@astryxdesign/core/Banner';
import { Text } from '@astryxdesign/core/Text';
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { App, Card, Table } from '@/components/common/LegacyAntdControls';
import { PageHeader } from '../../components/common';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { useAuth } from '../../app/auth-context';
import { getHealthCheckRuns, runHealthCheck, type HealthCheckLine, type HealthCheckRun } from '../../services/api';

const LABELS: Record<string, string> = {
  workers: 'Background workers are running',
  sources: 'Event sources are connected',
  checkpoints: 'Event sources keep moving',
  credentials: 'Stored credentials can be read',
  unfinished: 'No event was left unfinished',
  delivery: 'A test delivery goes through',
};

const resultBadge = (ok: boolean) =>
  ok ? <StatusBadge label="Passed" variant="success" size="small" showIcon={false} /> : <StatusBadge label="Failed" variant="error" size="small" showIcon={false} />;

export const HealthCheckRoute = () => {
  const { user } = useAuth();
  const { message: messageApi } = App.useApp();
  const queryClient = useQueryClient();
  const [running, setRunning] = useState(false);
  const [justRan, setJustRan] = useState<HealthCheckRun | null>(null);
  const [stillRunning, setStillRunning] = useState(false);
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['health-check'],
    queryFn: getHealthCheckRuns,
    enabled: isSuperAdmin,
    staleTime: 10_000,
  });

  const header = (
    <PageHeader
      title="Health check"
      description="Check that the gateway really works after a restart, an update or resuming sending."
      breadcrumb={[{ label: 'Settings', path: '/settings' }, { label: 'Health check' }]}
      compact
    />
  );

  if (!isSuperAdmin) {
    return (
      <PageTemplate as="main" header={header}>
        <StatePanel glyph="searching" tone="neutral" title="Access restricted" description="Only a platform administrator can run the health check." />
      </PageTemplate>
    );
  }

  if (isError && !data) {
    return (
      <PageTemplate as="main" header={header}>
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Could not load the health check"
          description="Nothing was changed."
          actions={<AstryxButton label="Retry" variant="secondary" isLoading={isFetching} onClick={() => void refetch()} />}
        />
      </PageTemplate>
    );
  }

  const handleRun = async () => {
    setRunning(true);
    setStillRunning(false);
    try {
      const result = await runHealthCheck();
      if (result.run) setJustRan(result.run);
      else setStillRunning(true);
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'Could not run the check');
    } finally {
      setRunning(false);
      await queryClient.invalidateQueries({ queryKey: ['health-check'] });
    }
  };

  const runs = data?.runs ?? [];
  const latest = justRan ?? runs[0] ?? null;
  const failed = latest ? latest.checks.filter((check) => !check.ok).length : 0;
  const busy = running || Boolean(data?.running);

  return (
    <PageTemplate as="main" header={header}>
      {stillRunning && <Banner status="info" title="The check is still running" description="Press Refresh in a moment to see the result." />}
      {latest && !busy && (
        <Banner
          status={latest.status === 'passed' ? 'success' : 'error'}
          title={latest.status === 'passed' ? 'All checks passed' : `${failed} ${failed === 1 ? 'check' : 'checks'} failed`}
          description={latest.paused ? 'Sending is paused, so the checks that need sending were skipped.' : undefined}
        />
      )}

      <Card title="Run the check" loading={isLoading} className="console-margin-top-3">
        <Text>Takes about 20 seconds. It sends one test event to the gateway&apos;s own test destination, never to a partner.</Text>
        <AstryxButton label="Run the check" variant="primary" isLoading={running} isDisabled={busy} onClick={() => void handleRun()} />
        <AstryxButton label="Refresh" variant="ghost" isLoading={isFetching} onClick={() => void refetch()} />
      </Card>

      {latest && (
        <Card title={`Result of ${new Date(latest.startedAt).toLocaleString()}`} className="console-margin-top-3">
          <Table<HealthCheckLine>
            size="small"
            rowKey="name"
            pagination={false}
            dataSource={latest.checks}
            columns={[
              { title: 'Check', render: (_: unknown, line) => <Text>{LABELS[line.name] ?? line.name}</Text> },
              { title: 'Result', render: (_: unknown, line) => resultBadge(line.ok) },
              { title: 'Detail', render: (_: unknown, line) => <Text>{line.detail}</Text> },
            ]}
          />
        </Card>
      )}

      <Card title="Earlier checks" className="console-margin-top-3">
        <Table<HealthCheckRun>
          size="small"
          rowKey="_id"
          pagination={false}
          dataSource={runs}
          locale={{ emptyText: 'No checks yet' }}
          columns={[
            { title: 'Started', dataIndex: 'startedAt', render: (value: string) => new Date(value).toLocaleString() },
            { title: 'Result', render: (_: unknown, run) => resultBadge(run.status === 'passed') },
            { title: 'Asked by', dataIndex: 'by', render: (value?: string) => value || 'Unknown' },
          ]}
        />
      </Card>
    </PageTemplate>
  );
};
