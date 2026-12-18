import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Heading } from '@astryxdesign/core/Heading';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { LoadingState } from '../../components/common/ConsoleStates';
import { StatusBadge } from '../../components/common/StatusBadge';
import * as api from '../../services/api';
import { describeOperation, isActive, KIND_LABEL, type OperationRecord } from './activityState';

export const ACTIVITY_QUERY_KEY = ['operations'];

/** The background activity query. Refreshed by realtime changes, on focus and on open; never on a timer. */
export function useActivity(enabled = true) {
  return useQuery({ queryKey: ACTIVITY_QUERY_KEY, queryFn: api.listOperations, enabled, staleTime: 15_000 });
}

function whenText(op: OperationRecord) {
  const at = op.finishedAt || op.startedAt || op.createdAt;
  const date = at ? new Date(at) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '';
}

function OperationRow({ op }: { op: OperationRecord }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const view = describeOperation(op);
  const cancel = useMutation({
    mutationFn: () => api.cancelOperation(op.id),
    onSettled: () => {
      setConfirming(false);
      void queryClient.invalidateQueries({ queryKey: ACTIVITY_QUERY_KEY });
    },
  });
  const isDownload = Boolean(op.resultLink && op.resultLink.startsWith('/api/'));

  return (
    <Stack gap={1} data-operation-id={op.id}>
      <Stack direction="horizontal" gap={2} align="center">
        <Text type="label">{op.scope.label || KIND_LABEL[op.kind]}</Text>
        <StatusBadge label={view.label} variant={view.tone} />
      </Stack>
      <Text type="supporting" color="secondary">
        {KIND_LABEL[op.kind]}
        {whenText(op) ? ` · ${whenText(op)}` : ''}
      </Text>
      {view.progress && <Text type="supporting">{view.progress}</Text>}
      {op.message && <Text type="supporting">{op.message}</Text>}
      {op.state === 'outcome_unknown' && <Text type="supporting" color="secondary">Check the result before running it again.</Text>}
      <Text type="supporting" color="secondary">Operation {op.id}</Text>
      <Stack direction="horizontal" gap={2}>
        {view.showLink && op.resultLink && (isDownload
          ? <a href={op.resultLink}>Open result</a>
          : <Link to={op.resultLink}>Open result</Link>)}
        {op.cancellable && isActive(op.state) && !confirming && (
          <Button label="Cancel" variant="secondary" size="sm" onClick={() => setConfirming(true)} />
        )}
      </Stack>
      {confirming && (
        <Stack gap={1}>
          <Text type="supporting">Cancelling stops what has not been done yet. Work already done is not undone.</Text>
          <Stack direction="horizontal" gap={2}>
            <Button label="Yes, cancel" variant="destructive" size="sm" isLoading={cancel.isPending} onClick={() => cancel.mutate()} />
            <Button label="Keep running" variant="secondary" size="sm" onClick={() => setConfirming(false)} />
          </Stack>
        </Stack>
      )}
      {cancel.isError && <Banner status="error" title="Could not cancel" description="It may have finished. Check its state." />}
    </Stack>
  );
}

function Section({ title, items }: { title: string; items: OperationRecord[] }) {
  if (!items.length) return null;
  return (
    <Stack gap={3}>
      <Heading level={3}>{title}</Heading>
      {items.map((op) => <OperationRow key={op.id} op={op} />)}
    </Stack>
  );
}

export function ActivityCentre({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { data, isError, isPending, refetch } = useActivity(open);
  const running = data?.running ?? [];
  const recent = data?.recent ?? [];
  return (
    <Drawer isOpen={open} onOpenChange={onOpenChange} label="Background activity" width={440} padding={4}>
      <Stack gap={4}>
        <Heading level={2}>Background activity</Heading>
        {isPending && <LoadingState />}
        {isError && (
          <Banner
            status="error"
            title="Could not load background activity"
            description="What is running is unaffected. Try again."
            endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refetch()} />}
          />
        )}
        {data && !running.length && !recent.length && <Text>Nothing is running and nothing has finished recently.</Text>}
        <Section title="Running" items={running} />
        <Section title="Finished recently" items={recent} />
      </Stack>
    </Drawer>
  );
}
