import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';
import { Switch } from '@astryxdesign/core/Switch';
import { useToast } from '@astryxdesign/core/Toast';
import { usePermissions } from '../../../hooks/usePermissions';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { deleteScheduledJob, executeScheduledJob, updateScheduledJob } from '../../../services/api';
import { nextRun, type JobSchedule } from './schedule';

export interface Job {
  _id: string;
  name: string;
  isActive: boolean;
  type?: string;
  direction: string;
  schedule?: JobSchedule;
  updatedAt?: string;
  lastExecution?: { status: string; startedAt: string };
}

interface Props {
  job: Job;
  orgId: string | null;
}

/** What failed, then the server's reason when it gave one. */
const failure = (what: string, error: unknown) => {
  const reason = error instanceof Error ? error.message.trim() : '';
  return reason ? `${what}: ${reason}` : `${what}. Try again.`;
};
const ACTION_FAILED = {
  run: 'The job was not started',
  preview: 'The preview was not started',
  delete: 'The job was not deleted',
};

export function JobState({ active }: { active: boolean }) {
  return (
    <StatusBadge
      status={active ? 'ACTIVE' : 'INACTIVE'}
      label={active ? 'Active' : 'Off'}
      variant={active ? 'success' : 'neutral'}
      size="small"
    />
  );
}

export function JobSwitch({ job, orgId, disabled }: Props & { disabled: boolean }) {
  const [confirm, setConfirm] = useState(false);
  const client = useQueryClient();
  const toast = useToast();
  const change = useMutation({
    mutationFn: () => updateScheduledJob(job._id, { isActive: !job.isActive }, orgId),
    onSuccess: async (updated) => {
      const next = !job.isActive && nextRun({ ...job, ...updated });
      toast({ body: `${job.name} turned ${job.isActive ? 'off' : 'on'}.${next ? ` Next run ${next}` : ''}` });
      await Promise.all([
        client.invalidateQueries({ queryKey: ['scheduled-job', job._id] }),
        client.invalidateQueries({ queryKey: ['scheduled-jobs'] }),
        client.invalidateQueries({ queryKey: ['integration-draft', 'scheduled', job._id] }),
      ]);
    },
    onError: (error) =>
      toast({ type: 'error', body: failure(`${job.name} was not turned ${job.isActive ? 'off' : 'on'}`, error) }),
    onSettled: () => setConfirm(false),
  });
  return (
    <>
      <Switch
        size="sm"
        label={`Turn ${job.isActive ? 'off' : 'on'} ${job.name}`}
        isLabelHidden
        value={job.isActive}
        isDisabled={disabled || change.isPending}
        onChange={() => (job.isActive ? setConfirm(true) : change.mutate())}
      />
      {confirm && (
        <AlertDialog
          isOpen
          title={`Turn off ${job.name}?`}
          description="It will not run until you turn it on again. Missed runs are not made up later."
          actionLabel="Turn off"
          onOpenChange={setConfirm}
          isActionLoading={change.isPending}
          onAction={() => change.mutate()}
        />
      )}
    </>
  );
}

export function JobActions({
  job,
  orgId,
  onEdit,
  onDeleted,
  previewHint,
  onSteps,
}: Props & {
  onEdit: () => void;
  onDeleted?: () => void;
  previewHint?: string;
  onSteps?: () => void;
}) {
  const [confirm, setConfirm] = useState<'run' | 'delete'>();
  const mayDelete = usePermissions().deleteScheduledJob();
  const client = useQueryClient();
  const toast = useToast();
  const action = useMutation({
    mutationFn: async (kind: 'run' | 'preview' | 'delete') =>
      kind === 'delete'
        ? deleteScheduledJob(job._id, orgId)
        : executeScheduledJob(
            job._id,
            orgId,
            kind === 'preview'
              ? {
                  dryRun: true,
                  reason: previewHint
                    ? 'Manual dry-run from scheduled job detail'
                    : 'Manual dry-run from scheduled jobs list',
                }
              : undefined
          ),
    onSuccess: (_, kind) => {
      toast({
        body:
          kind === 'delete'
            ? 'Job deleted'
            : kind === 'preview'
              ? 'Preview started. Nothing is sent and the job script does not run.'
              : 'Job started',
      });
      void client.invalidateQueries({ queryKey: ['scheduled-jobs'] });
      if (kind === 'delete') onDeleted?.();
      else void client.invalidateQueries({ queryKey: ['scheduled-job-logs', job._id] });
    },
    onError: (error, kind) => toast({ type: 'error', body: failure(ACTION_FAILED[kind], error) }),
    onSettled: () => setConfirm(undefined),
  });
  const disabled = !job.isActive || action.isPending;
  return (
    <>
      {previewHint && (
        <>
          <Button
            label="Preview run"
            tooltip={previewHint}
            variant="secondary"
            size="sm"
            isDisabled={disabled}
            onClick={() => action.mutate('preview')}
          />
          <Button label="Edit" variant="primary" size="sm" onClick={onEdit} />
        </>
      )}
      <DropdownMenu
        button={{ label: 'More', 'aria-label': `More actions for ${job.name}`, size: 'sm', variant: 'ghost' }}
      >
        {!previewHint && <DropdownMenuItem label="Edit" onClick={onEdit} />}
        <DropdownMenuItem label="Run now" isDisabled={disabled} onClick={() => setConfirm('run')} />
        {!previewHint && (
          <DropdownMenuItem label="Preview" isDisabled={disabled} onClick={() => action.mutate('preview')} />
        )}
        {onSteps && <DropdownMenuItem label="Steps" onClick={onSteps} />}
        {mayDelete && (
          <DropdownMenuItem
            label="Delete"
            variant="destructive"
            isDisabled={action.isPending}
            onClick={() => setConfirm('delete')}
          />
        )}
      </DropdownMenu>
      {confirm && (
        <AlertDialog
          isOpen
          title={confirm === 'run' ? `Run ${job.name} now?` : `Delete ${job.name}?`}
          description={
            confirm === 'run'
              ? 'This really runs the job and may send data or change records.'
              : 'It will stop running, and its settings are removed. This cannot be undone.'
          }
          actionLabel={confirm === 'run' ? 'Run now' : 'Delete'}
          isActionLoading={action.isPending}
          onOpenChange={() => setConfirm(undefined)}
          onAction={() => action.mutate(confirm)}
        />
      )}
    </>
  );
}
