import { useEffect, useState } from 'react';
import { Modal } from '@/components/common/LegacyAntdControls';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cancelBulkRecoveryJob, getBulkRecoveryJob, previewBulkRecovery, startBulkRecovery } from '../../../services/api';

const isActive = (status?: string) => status === 'QUEUED' || status === 'RUNNING';

export function BulkRecoveryPanel({ orgId, logIds, isReadOnly = false }: { orgId: number; logIds: string[]; isReadOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const preview = useMutation({
    mutationFn: () => previewBulkRecovery({ orgId, logIds, status: 'FAILED', reason: 'Console bulk recovery request' }),
    onSuccess: () => setOpen(true),
  });
  const start = useMutation({
    mutationFn: () => startBulkRecovery({ orgId, logIds, status: 'FAILED', reason: 'Console bulk recovery request', ratePerSecond: 5 }),
    onSuccess: (result) => setJobId(result.data.jobId),
  });
  const cancel = useMutation({
    mutationFn: () => cancelBulkRecoveryJob(String(jobId)),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['bulk-recovery-job', jobId] }); },
  });
  const jobQuery = useQuery({
    queryKey: ['bulk-recovery-job', jobId],
    queryFn: () => getBulkRecoveryJob(String(jobId)),
    enabled: Boolean(jobId),
    refetchInterval: (query) => isActive(query.state.data?.data.status) ? 1500 : false,
  });
  const job = jobQuery.data?.data;

  useEffect(() => {
    if (!open) { setJobId(null); preview.reset(); start.reset(); cancel.reset(); }
  }, [open]);

  if (isReadOnly || logIds.length === 0) return null;

  return (
    <>
      <Button label="Preview recovery" variant="secondary" isLoading={preview.isPending} isDisabled={logIds.length > 10000} onClick={() => preview.mutate()} />
      <Modal
        title="Recover selected failed deliveries"
        open={open}
        onCancel={() => setOpen(false)}
        footer={!job ? [
          <Button key="close" label="Close" variant="secondary" onClick={() => setOpen(false)} />,
          <Button key="start" label={`Start recovery · ${preview.data?.data.candidates ?? 0} deliveries`} variant="primary" isLoading={start.isPending} isDisabled={!preview.data?.data.candidates} onClick={() => start.mutate()} />,
        ] : [
          <Button key="cancel" label="Cancel remaining work" variant="destructive" isDisabled={!isActive(job.status) || cancel.isPending} isLoading={cancel.isPending} onClick={() => cancel.mutate()} />,
          <Button key="close" label="Close" variant="secondary" onClick={() => setOpen(false)} />,
        ]}
      >
        <Stack as="section" gap={2} aria-label="Bulk recovery progress">
          {!job && <Text as="p" type="supporting">Dry run found {preview.data?.data.candidates ?? 0} selected delivery rows with status FAILED. The job will replay at up to 5 deliveries per second after you start it.</Text>}
          {job && (
            <Card padding={2} variant="muted">
              <Stack gap={1}>
                <Text as="p" type="label" weight="semibold">{job.status} · {job.done} of {job.total} complete</Text>
                <Text as="p" type="supporting">Failed: {job.failed} · skipped: {job.skipped}</Text>
              </Stack>
            </Card>
          )}
          {preview.isError && <Text as="p" color="secondary">Could not preview these deliveries. Check permissions and try again.</Text>}
          {start.isError && <Text as="p" color="secondary">Could not create the recovery job.</Text>}
          {jobQuery.isError && <Text as="p" color="secondary">Progress could not be refreshed. The durable job remains available for retry.</Text>}
        </Stack>
      </Modal>
    </>
  );
}
