import { useMemo } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Divider } from '@astryxdesign/core/Divider';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Link } from 'react-router-dom';
import type { EventAuditRecord } from '../../../mocks/types';
import { formatDateTime, formatDateTimeWithSeconds } from '../../../utils/format';
import { useObjectLink } from '../../../utils/object-links';
import { getAuthUser } from '../../../utils/auth-storage';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { bodiesHiddenFor } from '../../../utils/permissions';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { deliverySummary, eventStatusLabel, skipReasonText } from '../eventWording';

interface EventAuditDrawerProps {
  event: EventAuditRecord | null;
  open: boolean;
  onClose: () => void;
}

export const formatDuration = (ms: number) => {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3600000) return `${Math.round(ms / 60000)}m`;
  return `${Math.round(ms / 3600000)}h`;
};

/** Timeline entries oldest first, each with the time since the one before it. */
export function timelineSteps(timeline: EventAuditRecord['timeline']) {
  return [...(timeline || [])]
    .sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime())
    .map((entry, index, all) => {
      const prev = all[index - 1];
      const deltaMs = prev ? new Date(entry.ts).getTime() - new Date(prev.ts).getTime() : null;
      return { ...entry, deltaMs };
    });
}

const stageTone = (stage: string) =>
  stage === 'FAILED' || stage === 'STUCK' ? 'error' : stage === 'DELIVERED' ? 'success' : stage === 'SKIPPED' || stage === 'DUPLICATE_SKIPPED' ? 'warning' : 'neutral';

export const EventAuditDrawer = ({ event, open, onClose }: EventAuditDrawerProps) => {
  const objectLink = useObjectLink();
  const steps = useMemo(() => timelineSteps(event?.timeline), [event?.timeline]);

  if (!event) return null;

  const delivery = event.deliveryStatus || {};
  const processedAt = event.processedAt || event.processingCompletedAt;

  const handleCopy = (value?: string) => {
    if (!value) return;
    void copyTextToClipboard(value);
  };

  const formatJson = (value: unknown) => {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  };

  const hasFullPayload = event.payload !== undefined && event.payload !== null;
  const hasSummaryPayload = Boolean(event.payloadSummary && Object.keys(event.payloadSummary).length > 0);
  const payloadValue = hasFullPayload ? event.payload : hasSummaryPayload ? event.payloadSummary : null;
  const payloadText = payloadValue !== null && payloadValue !== undefined ? formatJson(payloadValue) : '';
  const status: string = event.status || 'RECEIVED';
  const statusVariant = status === 'DELIVERED' ? 'SUCCESS' : status === 'SKIPPED' || status === 'DUPLICATE_SKIPPED' ? 'SKIPPED' : status === 'FAILED' || status === 'STUCK' ? 'FAILED' : 'PENDING';

  const field = (name: string, value: React.ReactNode) => (
    <Stack gap={1}>
      <Text type="supporting" color="secondary">{name}</Text>
      {typeof value === 'string' ? <Text>{value}</Text> : value}
    </Stack>
  );

  return (
    <Drawer label="Event details" isOpen={open} onOpenChange={(next) => { if (!next) onClose(); }} width={760}>
      <Stack gap={4} padding={4}>
        <Stack direction="horizontal" gap={2} align="center" justify="between" wrap="wrap">
          <Text type="large">Event details</Text>
          <Button label="Copy event ID" variant="secondary" size="sm" onClick={() => handleCopy(event.eventId)} />
        </Stack>

        <Card padding={3}>
          <Stack gap={3}>
            <Stack direction="horizontal" gap={4} wrap="wrap">
              {field('Event ID', <Text type="code">{event.eventId}</Text>)}
              {field('Status', <StatusBadge label={eventStatusLabel(status)} status={statusVariant} />)}
              {field('Event type', event.eventType || '—')}
              {field('Source', `${event.source || '—'}${event.sourceId ? ` (${event.sourceId})` : ''}`)}
            </Stack>
            <Divider />
            <Stack direction="horizontal" gap={4} wrap="wrap">
              {field('Received', event.receivedAt ? formatDateTime(event.receivedAt) : '—')}
              {field('Processed', processedAt ? formatDateTime(processedAt) : '—')}
              {field('Processing time', typeof event.processingTimeMs === 'number' ? `${event.processingTimeMs} ms` : '—')}
              {field(
                'Delivery',
                <Stack gap={1}>
                  <Text>{deliverySummary(event)}</Text>
                  {delivery.deliveryLogIds?.map((logId, index, all) => (
                    <Link key={logId} to={objectLink({ type: 'delivery', id: logId, mode: 'full' })} target="_blank" rel="noreferrer">
                      {all.length > 1 ? `Open delivery ${index + 1}` : 'Open the delivery'}
                    </Link>
                  ))}
                </Stack>
              )}
            </Stack>

            {(event.skipCategory || event.skipReason || event.errorMessage) && (
              <Stack gap={1}>
                <Text type="supporting" color="secondary">Why not delivered</Text>
                <Text weight="semibold">{skipReasonText(event)}</Text>
                {event.skipCategory && (event.skipReason || event.errorMessage) && (
                  <Text type="supporting" color="secondary">{event.skipReason || event.errorMessage}</Text>
                )}
                {event.errorStack && (
                  <Collapsible defaultIsOpen={false} trigger={<Text type="supporting" color="secondary">View error stack trace</Text>}>
                    <pre className="event-audit-error-stack">{event.errorStack}</pre>
                  </Collapsible>
                )}
              </Stack>
            )}
          </Stack>
        </Card>

        <Stack gap={2}>
          <Text type="large">Timeline</Text>
          {steps.length > 0 ? (
            <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--spacing-2)' }}>
              {steps.map((entry, index) => (
                <li key={`${entry.stage}-${entry.ts}-${index}`} data-testid="event-audit-timeline-item">
                  <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
                    <StatusBadge status={entry.stage} label={eventStatusLabel(entry.stage)} variant={stageTone(entry.stage)} size="small" />
                    <Text type="supporting" color="secondary">{formatDateTimeWithSeconds(entry.ts)}</Text>
                    {entry.deltaMs !== null && entry.deltaMs >= 0 && <Text type="supporting" color="secondary">{`+${formatDuration(entry.deltaMs)}`}</Text>}
                  </Stack>
                  {entry.details && <Text type="supporting" maxLines={2} hasTruncateTooltip>{entry.details}</Text>}
                </li>
              ))}
            </ol>
          ) : (
            <Text color="secondary">No timeline data available.</Text>
          )}
        </Stack>

        <Stack gap={2}>
          <Stack direction="horizontal" gap={2} align="center" justify="between">
            <Text type="large">Payload</Text>
            <Button label="Copy payload" variant="secondary" size="sm" isDisabled={!payloadText} onClick={() => handleCopy(payloadText)} />
          </Stack>
          <Card padding={3}>
            {payloadText ? (
              <Stack gap={2}>
                {!hasFullPayload && hasSummaryPayload && <Text type="supporting" color="secondary">Full payload not stored. Showing summary only.</Text>}
                <pre className="clamped-code-block console-type-caption event-audit-payload-code">{payloadText}</pre>
              </Stack>
            ) : (
              <Text color="secondary">{bodiesHiddenFor(getAuthUser()) ? 'Your role cannot see what events contain.' : 'No payload captured for this event.'}</Text>
            )}
          </Card>
        </Stack>
      </Stack>
    </Drawer>
  );
};
