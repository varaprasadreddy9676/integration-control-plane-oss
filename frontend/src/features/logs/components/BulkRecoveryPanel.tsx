import { useEffect, useRef, useState } from 'react';
import { Modal } from '@/components/common/controls';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cancelBulkRecoveryJob, getBulkRecoveryJob, previewBulkRecovery, startBulkRecovery, type RecoveryJob } from '../../../services/api';
import { readSafeConvenience, removeSafeConvenience, writeSafeConvenience } from '../../../utils/workspace-storage';

const PER_SECOND = 5;
const isActive = (status?: string) => status === 'QUEUED' || status === 'RUNNING';
const STATUS_TEXT: Record<RecoveryJob['status'], string> = {
  QUEUED: 'Waiting to start',
  RUNNING: 'Sending',
  COMPLETED: 'Finished',
  CANCELLED: 'Stopped',
};
const reasonOf = (error: unknown) => (error instanceof Error && error.message ? error.message : 'The gateway did not answer.');
const deliveries = (count: number) => `${count} ${count === 1 ? 'delivery' : 'deliveries'}`;

/**
 * Sends the selected failed deliveries again in the background, a few per second. It stays mounted while the
 * list changes, so a running job can always be opened again. `request` holds the ids to ask about; null when
 * nobody asked. Progress follows the console's live updates (the console never polls), with a button for when
 * those are off.
 */
export function BulkRecoveryPanel({ orgId, userId, request, onClose, onFinished }: {
  orgId: number;
  userId?: string;
  request: string[] | null;
  onClose: () => void;
  onFinished: () => void;
}) {
  const storageKey = `bulk-recovery-job.${userId}.${orgId}`;
  const [jobId, setJobId] = useState<string | null>(() => (userId && readSafeConvenience<string>(storageKey)) || null);
  const [showJob, setShowJob] = useState(false);
  const queryClient = useQueryClient();
  const preview = useMutation({
    mutationFn: (logIds: string[]) => previewBulkRecovery({ orgId, logIds, status: 'FAILED', reason: 'Console bulk recovery request' }),
  });
  const start = useMutation({
    mutationFn: (logIds: string[]) => startBulkRecovery({ orgId, logIds, status: 'FAILED', reason: 'Console bulk recovery request', ratePerSecond: PER_SECOND }),
    onSuccess: (result) => {
      setJobId(result.data.jobId);
      setShowJob(true);
      if (userId) writeSafeConvenience(storageKey, result.data.jobId);
      onClose();
    },
  });
  const cancel = useMutation({
    mutationFn: () => cancelBulkRecoveryJob(String(jobId)),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['bulk-recovery-job', jobId] }); },
  });
  const jobQuery = useQuery({
    queryKey: ['bulk-recovery-job', jobId],
    queryFn: () => getBulkRecoveryJob(String(jobId)),
    enabled: Boolean(jobId),
  });
  const job = jobQuery.data?.data;
  const running = !job || isActive(job.status);

  useEffect(() => {
    if (!request) return;
    start.reset();
    preview.mutate(request);
  }, [request]);

  // The list shows the new results as soon as the job ends.
  const wasActive = useRef(false);
  useEffect(() => {
    if (!job) return;
    if (wasActive.current && !isActive(job.status)) onFinished();
    wasActive.current = isActive(job.status);
  }, [job?.status]);

  const forget = () => {
    setShowJob(false);
    setJobId(null);
    cancel.reset();
    wasActive.current = false;
    if (userId) removeSafeConvenience(storageKey);
  };

  const found = preview.data?.data.candidates ?? 0;
  const progress = job && `${STATUS_TEXT[job.status] ?? 'In progress'}: ${job.done} of ${deliveries(job.total)} handled`;

  return (
    <>
      {jobId && !showJob && (
        <Banner
          status={running ? 'info' : 'success'}
          title="Background retry"
          description={progress || (jobQuery.isError ? `Could not load the progress. ${reasonOf(jobQuery.error)}` : 'Loading the progress')}
          endContent={
            <Stack direction="horizontal" gap={1}>
              <Button label="Show progress" size="sm" variant="secondary" onClick={() => setShowJob(true)} />
              {(jobQuery.isError || !running) && <Button label="Dismiss" size="sm" variant="ghost" onClick={forget} />}
            </Stack>
          }
        />
      )}
      <Modal
        title="Retry in the background?"
        open={request !== null}
        onCancel={onClose}
        footer={[
          <Button key="close" label="Cancel" variant="secondary" isDisabled={start.isPending} onClick={onClose} />,
          preview.isError
            ? <Button key="again" label="Try again" variant="primary" onClick={() => request && preview.mutate(request)} />
            : <Button key="start" label={`Send ${deliveries(found)}`} variant="primary" isLoading={start.isPending}
                isDisabled={!found || preview.isPending || Boolean(jobId && running)} onClick={() => request && start.mutate(request)} />,
        ]}
      >
        <Stack as="section" gap={2} aria-label="Background retry">
          {preview.isPending && <Text as="p" role="status">Checking which deliveries can be sent again…</Text>}
          {preview.isSuccess && (
            <Text as="p">
              {found
                ? `${found} of ${request?.length ?? 0} selected will be sent again. These are real messages to the partner. They go out at up to ${PER_SECOND} per second, and you can stop the rest at any time.`
                : 'None of the selected deliveries can be sent this way. Only deliveries with the status Failed can.'}
            </Text>
          )}
          {jobId && running && <Text as="p">Another background retry is still running. Wait until it ends before starting a new one.</Text>}
          {preview.isError && <Banner status="error" title="Could not check these deliveries" description={`Nothing was sent. ${reasonOf(preview.error)}`} />}
          {start.isError && <Banner status="error" title="Could not confirm that the retry started" description={`${reasonOf(start.error)} Reload the list and check before trying again.`} />}
        </Stack>
      </Modal>
      <Modal
        title="Background retry"
        open={showJob && Boolean(jobId)}
        onCancel={() => setShowJob(false)}
        footer={[
          ...(running ? [
            <Button key="stop" label="Stop the rest" variant="destructive" isDisabled={!job || cancel.isPending} isLoading={cancel.isPending} onClick={() => cancel.mutate()} />,
            <Button key="refresh" label="Update progress" variant="secondary" isLoading={jobQuery.isFetching} onClick={() => void jobQuery.refetch()} />,
          ] : []),
          <Button key="close" label="Close" variant="secondary" onClick={() => (running ? setShowJob(false) : forget())} />,
        ]}
      >
        <Stack as="section" gap={2} aria-label="Background retry progress">
          {job && (
            <Card padding={2} variant="muted">
              <Stack gap={1}>
                <Text as="p" type="label" weight="semibold" role="status">{progress}</Text>
                <Text as="p" type="supporting">
                  {`${job.done - job.failed - job.skipped} accepted, ${job.failed} failed, ${job.skipped} left alone because they were already sent again`}
                </Text>
              </Stack>
            </Card>
          )}
          {!job && !jobQuery.isError && <Text as="p" role="status">Loading the progress…</Text>}
          {running && <Text as="p" type="supporting">You can close this window. The retry goes on, and its progress stays above the list.</Text>}
          {cancel.isError && <Banner status="error" title="Could not stop the retry" description={`It may still be sending. ${reasonOf(cancel.error)}`} />}
          {jobQuery.isError && <Banner status="error" title="Could not load the progress" description={`The retry itself is not affected. ${reasonOf(jobQuery.error)}`} />}
        </Stack>
      </Modal>
    </>
  );
}
