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
import { Card } from '@astryxdesign/core/Card';
import { Stack } from '@astryxdesign/core/Stack';
import { RowTable } from '../../components/common/RowTable';
import { useNotify } from '../../hooks/useNotify';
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
  const notify = useNotify();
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

  const header = {
    title: 'Health check',
    description: 'Check that the gateway really works after a restart, an update or resuming sending.',
    breadcrumb: [{ label: 'Settings', path: '/settings' }, { label: 'Health check' }],
    compact: true,
  };

  if (!isSuperAdmin) {
    return (
      <PageTemplate as="main" {...header}>
        <StatePanel glyph="searching" tone="neutral" title="Access restricted" description="Only a platform administrator can run the health check." />
      </PageTemplate>
    );
  }

  if (isError && !data) {
    return (
      <PageTemplate as="main" {...header}>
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
      notify.error(error instanceof Error ? error.message : 'Could not run the check');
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
    <PageTemplate as="main" {...header}>
      {stillRunning && <Banner status="info" title="The check is still running" description="Press Refresh in a moment to see the result." />}
      {latest && !busy && (
        <Banner
          status={latest.status === 'passed' ? 'success' : 'error'}
          title={latest.status === 'passed' ? 'All checks passed' : `${failed} ${failed === 1 ? 'check' : 'checks'} failed`}
          description={latest.paused ? 'Sending is paused, so the checks that need sending were skipped.' : undefined}
        />
      )}

      <Stack gap={4}>
        <Card padding={4}>
          <Stack gap={3}>
            <Text weight="semibold">Run the check</Text>
            <Text>Takes about 20 seconds. It sends one test event to the gateway&apos;s own test destination, never to a partner.</Text>
            <Stack direction="horizontal" gap={2}>
              <AstryxButton label="Run the check" variant="primary" isLoading={running} isDisabled={busy} onClick={() => void handleRun()} />
              <AstryxButton label="Refresh" variant="ghost" isLoading={isFetching} onClick={() => void refetch()} />
            </Stack>
            {isLoading && <Text color="secondary">Loading earlier results</Text>}
          </Stack>
        </Card>

        {latest && (
          <Card padding={4}>
            <Stack gap={3}>
              <Text weight="semibold">{`Result of ${new Date(latest.startedAt).toLocaleString()}`}</Text>
              <RowTable<HealthCheckLine>
                label="Latest health check result"
                rows={latest.checks}
                rowKey={(line) => line.name}
                columns={[
                  { key: 'check', header: 'Check', render: (line) => <Text>{LABELS[line.name] ?? line.name}</Text> },
                  { key: 'result', header: 'Result', width: '7rem', render: (line) => resultBadge(line.ok) },
                  { key: 'detail', header: 'Detail', render: (line) => <Text>{line.detail}</Text> },
                ]}
              />
            </Stack>
          </Card>
        )}

        <Card padding={4}>
          <Stack gap={3}>
            <Text weight="semibold">Earlier checks</Text>
            <RowTable<HealthCheckRun>
              label="Earlier health checks"
              rows={runs}
              rowKey={(run) => run._id}
              emptyText="No checks yet"
              columns={[
                { key: 'started', header: 'Started', render: (run) => <Text>{new Date(run.startedAt).toLocaleString()}</Text> },
                { key: 'result', header: 'Result', width: '7rem', render: (run) => resultBadge(run.status === 'passed') },
                { key: 'by', header: 'Asked by', render: (run) => <Text>{run.by || 'Unknown'}</Text> },
              ]}
            />
          </Stack>
        </Card>
      </Stack>
    </PageTemplate>
  );
};
