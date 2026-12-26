import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { DLQEntry } from '../../../services/api';
import { cssVar } from '../../../design-system/utils';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { useIsMobile } from '../../../hooks/use-mobile';
import { formatDateTime } from '../../../utils/format';
import { useObjectLink } from '../../../utils/object-links';
import { deadLetterState, problemOf } from './deadLetterState';

/** One label column for every list in the drawer, so their values line up. */
const DETAIL_LABELS = { position: 'start', width: 'var(--console-label-min-width)' } as const;
const NARROW_DETAIL_LABELS = { position: 'top' } as const;
const CODE_BLOCK = { background: cssVar.table.codeBg, color: cssVar.text.primary, padding: 'var(--spacing-2)', borderRadius: 'var(--radius-control)', fontSize: 'var(--console-type-caption)', overflow: 'auto' } as const;
const STRATEGY: Record<string, string> = { exponential: 'Longer each time', linear: 'A little longer each time', fixed: 'Every 10 minutes' };
const DIRECTION: Record<string, string> = { OUTBOUND: 'Outbound', INBOUND: 'Inbound', SCHEDULED: 'Scheduled' };

interface DeadLetterDetailsProps {
  entry: DLQEntry;
  mayRetry: boolean;
  mayStop: boolean;
  onRetry: () => void;
  onStop: () => void;
  onCopy: (value: string, what: string) => void;
  onViewTrace: () => void;
}

/** Everything about one dead letter: what happened and what to do first, ids and raw errors last. */
export const DeadLetterDetails = ({ entry, mayRetry, mayStop, onRetry, onStop, onCopy, onViewTrace }: DeadLetterDetailsProps) => {
  const labels = useIsMobile() ? NARROW_DETAIL_LABELS : DETAIL_LABELS;
  const objectLink = useObjectLink();
  const state = deadLetterState(entry);
  const isOpen = entry.status === 'pending' || entry.status === 'retrying';

  const field = (name: string, value: ReactNode) => (
    <MetadataListItem label={name}>{typeof value === 'string' ? <Text>{value}</Text> : value}</MetadataListItem>
  );
  const idField = (name: string, value: string, extra?: ReactNode) =>
    field(
      name,
      <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
        <Text type="code">{value}</Text>
        <Button label="Copy" variant="ghost" size="sm" aria-label={`Copy ${name}`} onClick={() => onCopy(value, name)} />
        {extra}
      </Stack>
    );

  return (
    <Stack gap={4} padding={4}>
      <Text type="large">Dead letter details</Text>
      <Banner
        status={entry.status === 'resolved' ? 'success' : state.variant === 'error' ? 'error' : 'info'}
        title={problemOf(entry).text}
        description={[state.next, state.advice].filter(Boolean).map((part) => part.replace(/\.?$/, '.')).join(' ')}
      />
      {(mayRetry || mayStop) && (state.canRetry || isOpen) && (
        <Stack direction="horizontal" gap={2}>
          {mayRetry && <Button label="Retry" variant="primary" isDisabled={!state.canRetry} onClick={onRetry} />}
          {mayStop && isOpen && <Button label="Stop trying" variant="secondary" onClick={onStop} />}
        </Stack>
      )}
      <MetadataList label={labels}>
        {field('Integration', <Link to={objectLink({ type: 'integration', id: String(entry.integrationConfigId), direction: entry.direction })}>{entry.integrationName || 'Open the integration'}</Link>)}
        {entry.executionLogId ? field('Delivery', <Link to={objectLink({ type: 'delivery', id: entry.executionLogId, mode: 'full' })}>Open the delivery</Link>) : null}
        {field('Status', <StatusBadge label={state.label} variant={state.variant} size="small" />)}
        {field('Failed at', formatDateTime(entry.failedAt))}
        {field('Tries used', `${entry.retryCount} of ${entry.maxRetries}`)}
        {entry.status === 'pending' && entry.nextRetryAt ? field('Next try', formatDateTime(entry.nextRetryAt)) : null}
        {entry.resolvedAt ? field('Closed at', formatDateTime(entry.resolvedAt)) : null}
        {entry.resolvedBy ? field('Closed by', entry.resolvedBy === 'system' ? 'The gateway' : entry.resolvedBy) : null}
        {entry.resolutionNotes ? field('Note', entry.resolutionNotes) : null}
        {field('Direction', DIRECTION[entry.direction] ?? entry.direction)}
        {entry.retryStrategy ? field('Time between tries', STRATEGY[entry.retryStrategy] ?? entry.retryStrategy) : null}
      </MetadataList>

      <Card padding={3}>
        <Stack gap={2}>
          <Text weight="semibold">Technical details</Text>
          <MetadataList label={labels}>
            {field('Error message', entry.error.message)}
            {entry.error.statusCode ? field('HTTP status', <Text type="code">{String(entry.error.statusCode)}</Text>) : null}
            {field('Error category', <Text type="code">{entry.error.category}</Text>)}
            {field('Error code', <Text type="code">{entry.error.code}</Text>)}
            {entry.resolutionMethod ? field('Closing reason', <Text type="code">{entry.resolutionMethod}</Text>) : null}
            {idField('Dead letter ID', entry.dlqId)}
            {entry.traceId ? idField('Trace ID', entry.traceId, <Button label="View trace" variant="secondary" size="sm" onClick={onViewTrace} />) : null}
          </MetadataList>
          {entry.error.stack && (
            <Stack gap={1}>
              <Text type="supporting" color="secondary">Stack trace</Text>
              <pre className="clamped-code-block" style={{ ...CODE_BLOCK, maxHeight: 200 }}>{entry.error.stack}</pre>
            </Stack>
          )}
        </Stack>
      </Card>

      <Card padding={3}>
        <Stack gap={2}>
          <Text weight="semibold">Message that was not delivered</Text>
          {entry.payload === undefined
            ? <Text color="secondary">Your role cannot see what messages contain.</Text>
            : <pre className="clamped-code-block" style={{ ...CODE_BLOCK, maxHeight: 400 }}>{JSON.stringify(entry.payload, null, 2)}</pre>}
        </Stack>
      </Card>
    </Stack>
  );
};
