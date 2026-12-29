import type { DeliveryLog } from '../../../mocks/types';
import type { TrackedOperationReceipt } from '../../../components/common/OperationReceipt';

export function stopsReplay(receipt?: TrackedOperationReceipt) {
  return receipt?.state === 'running' || receipt?.state === 'outcome_unknown' || receipt?.result?.partner === 'accepted';
}

/**
 * True only when the server said it sent nothing: it refused the request, or sending is paused. A timeout, a lost
 * connection or a server error leaves the outcome open, so those never count.
 */
export function wasNotSent(error: unknown) {
  const { statusCode, code } = (error ?? {}) as { statusCode?: number; code?: string };
  if (code === 'SENDING_PAUSED') return true;
  return typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500 && statusCode !== 408 && statusCode !== 499;
}

export function replayCandidate(log: DeliveryLog) {
  return ['FAILED', 'ABANDONED'].includes(log.status) && log.partnerOutcome !== 'accepted' && !log.redaction?.applied;
}

export function matchesStatus(log: DeliveryLog, status?: string) {
  if (!status) return true;
  if (status === 'FAILED') return ['FAILED', 'ABANDONED'].includes(log.status);
  if (status === 'PENDING_OR_RETRYING') return ['PENDING', 'QUEUED', 'RETRYING'].includes(log.status);
  return status === log.status;
}
