import type { ObjectReference } from '../../utils/object-links';
import type { AlertCenterLog } from '../../mocks/types';
import { formatDateTime, formatNumber } from '../../utils/format';

/** Every alert type the gateway raises, by a name a person understands. */
export const ALERT_TYPE_NAMES: Record<string, string> = {
  DELIVERY_FAILURE_REPORT: 'Failure report email',
  INTEGRATION_DELIVERY_FAILING: 'Integration keeps failing',
  INTEGRATION_DELIVERY_RECOVERED: 'Integration works again',
  STAGE_DEAD_LETTER: 'Integration step keeps failing',
  SCHEDULED_JOB_FAILED: 'Scheduled job failed',
  SCHEDULED_JOB_RECOVERED: 'Scheduled job works again',
  SCHEDULED_JOB_MISSED: 'Scheduled job missed a run',
  DLQ_BACKLOG: 'Dead letters are piling up',
  DLQ_BACKLOG_CLEARED: 'Dead letters are back to normal',
  EVENTS_UNFINISHED: 'Events were not finished',
  EVENTS_UNFINISHED_RESOLVED: 'All events are finished again',
  EVENT_SOURCE_DOWN: 'Event source stopped working',
  EVENT_SOURCE_RECOVERED: 'Event source works again',
  EVENT_SOURCE_STALLED: 'Event source is stuck',
  EVENT_SOURCE_STALLED_RESOLVED: 'Event source is moving again',
  EVENT_SOURCE_LAGGING: 'Event source is behind',
  EVENT_SOURCE_LAGGING_RESOLVED: 'Event source caught up',
  EVENT_SOURCE_CONCURRENCY: 'Event source does not run at its set speed',
  EVENT_SOURCE_CONCURRENCY_RESOLVED: 'Event source runs at its set speed again',
  BACKUP_FAILED: 'Backup failed',
  BACKUP_RECOVERED: 'Backups work again',
  WORKER_DOWN: 'Background worker stopped',
  WORKER_RECOVERED: 'Background worker works again',
};

const sentence = (value: string) => {
  const words = value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const alertTypeName = (type?: string | null): string => (type ? ALERT_TYPE_NAMES[type] ?? sentence(type) : 'Alert');

const WORKER_NAMES: Record<string, string> = {
  deliveryWorker: 'Sends deliveries',
  schedulerWorker: 'Sends delayed deliveries',
  pendingDeliveriesWorker: 'Picks up waiting deliveries',
  scheduledJobWorker: 'Runs scheduled jobs',
  dlqWorker: 'Retries dead letters',
};

export interface AlertFact {
  label: string;
  value: string;
  link?: ObjectReference | { path: string };
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);

/** What the alert's payload says, as labelled facts with a link to the thing it is about. */
export function alertFacts(log: Pick<AlertCenterLog, 'type' | 'payload'>): AlertFact[] {
  const payload: Record<string, unknown> = log.payload && typeof log.payload === 'object' ? log.payload : {};
  const facts: AlertFact[] = [];
  const integrationId = text(payload.integrationId);
  const jobId = text(payload.jobId);
  const deliveryId = text(payload.deliveryId);
  const worker = text(payload.worker);

  if (integrationId) facts.push({ label: 'Integration', value: text(payload.integrationName) || 'Open the integration', link: { type: 'integration', id: integrationId } });
  if (jobId) facts.push({ label: 'Scheduled job', value: text(payload.jobName) || 'Open the job', link: { type: 'job', id: jobId } });
  if (deliveryId) facts.push({ label: 'Delivery', value: 'Open the delivery', link: { type: 'delivery', id: deliveryId, mode: 'full' } });
  if (text(payload.missedAt)) facts.push({ label: 'First missed run', value: formatDateTime(String(payload.missedAt)) });
  if (typeof payload.missedCount === 'number' && payload.missedCount > 1) {
    facts.push({ label: 'Runs missed', value: formatNumber(payload.missedCount) });
    if (text(payload.lastMissedAt)) facts.push({ label: 'Last missed run', value: formatDateTime(String(payload.lastMissedAt)) });
  }
  if (worker) facts.push({ label: 'Worker', value: WORKER_NAMES[worker] ?? sentence(worker) });
  if (log.type.startsWith('DLQ_BACKLOG')) {
    if (typeof payload.count === 'number') facts.push({ label: 'Waiting', value: formatNumber(payload.count) });
    facts.push({ label: 'Where to look', value: 'Open dead letters', link: { path: '/dlq' } });
  }
  if (log.type.startsWith('EVENTS_UNFINISHED')) facts.push({ label: 'Where to look', value: 'Open event audit', link: { path: '/events' } });
  return facts;
}

/**
 * The word for an alert's state. For an email the state is about sending it; for everything else
 * FAILED means the problem itself, not a message that did not go out.
 */
export function alertStatusWord(log: Pick<AlertCenterLog, 'status' | 'channel'>): { label: string; status: string } {
  const status = String(log.status || '').toUpperCase();
  if (status === 'SENT') return { label: 'Sent', status: 'SUCCESS' };
  if (status === 'FAILED') return { label: log.channel === 'EMAIL' ? 'Not sent' : 'Problem', status: 'FAILED' };
  if (status === 'SKIPPED') return { label: 'Skipped', status: 'SKIPPED' };
  if (status === 'RESOLVED') return { label: 'Resolved', status: 'SUCCESS' };
  return { label: log.status ? sentence(status) : 'Unknown', status };
}
